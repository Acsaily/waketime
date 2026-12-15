import type { RecordStorePort, RecoveryOperation, TimerPort, LiveState } from './ports';

function capabilities(store: RecordStorePort, timer: TimerPort) {
  if (
    !store.prepareRecovery ||
    !store.loadRecovery ||
    !store.completeRecovery ||
    !timer.replaceStateIfUnchanged ||
    !timer.finishMaintenance
  ) {
    throw new Error('当前设备不支持安全接续');
  }
  return {
    prepare: store.prepareRecovery.bind(store),
    load: store.loadRecovery.bind(store),
    complete: store.completeRecovery.bind(store),
    replace: timer.replaceStateIfUnchanged.bind(timer),
    finish: timer.finishMaintenance.bind(timer),
  };
}

/** Complete only a matching persistent operation; never replay a candidate after finalize. */
export async function recoverPendingOperation(
  store: RecordStorePort,
  timer: TimerPort,
): Promise<void> {
  if (!store.loadRecovery || !timer.isNativePlatform) return;
  const op = await store.loadRecovery();
  const state = await timer.getState();
  if (!op) {
    if (state.maintenanceOperationId) throw new Error('原生恢复门禁存在但缺少检查点，请保留数据');
    return;
  }
  const api = capabilities(store, timer);
  if (state.completedOperationId === op.operationId && !state.maintenanceOperationId) {
    if (op.phase !== 'history-verified') throw new Error('恢复阶段不一致');
    await api.complete(op.operationId);
    return;
  }
  if (state.maintenanceOperationId === op.operationId) {
    await finishHistory(store, timer, op, state);
    return;
  }
  if (
    !state.maintenanceOperationId &&
    op.phase === 'prepared' &&
    state.revision !== undefined &&
    state.revision >= op.expectedRevision
  ) {
    await api.complete(op.operationId);
    return;
  }
  throw new Error('恢复状态无法确定，已暂停修改，请保留数据');
}

async function finishHistory(
  store: RecordStorePort,
  timer: TimerPort,
  op: RecoveryOperation,
  native: LiveState,
) {
  const api = capabilities(store, timer);
  const candidate = op.nativeCandidate;
  const segmentFacts = (state: LiveState) =>
    state.segments.map((s) => ({
      id: s.id,
      seq: s.seq,
      startAtMs: s.startAtMs,
      endAtMs: s.endAtMs,
      note: s.note,
      category: s.category ?? 'unclassified',
      source: s.source,
      backfilled: Boolean(s.backfilled),
      splitFromId: s.splitFromId ?? '',
      origin: s.origin ?? 'legacy',
      confirmation: s.confirmation ?? 'legacy',
    }));
  const unknownFacts = (state: LiveState) =>
    (state.unknownIntervals ?? []).map((u) => ({
      id: u.id,
      cycleId: u.cycleId,
      startAtMs: u.startAtMs,
      endAtMs: u.endAtMs,
      reason: u.reason,
    }));
  if (
    native.maintenanceOperationId !== op.operationId ||
    native.cycleId !== candidate.cycleId ||
    native.status !== candidate.status ||
    native.sleepAtMs !== candidate.sleepAtMs ||
    native.wakeAtMs !== candidate.wakeAtMs ||
    native.sessionId !== candidate.sessionId ||
    native.targetAtMs !== candidate.targetAtMs ||
    native.sessionStartedAtMs !== candidate.sessionStartedAtMs ||
    (native.lifecycle ?? 'active') !== (candidate.lifecycle ?? 'active') ||
    (candidate.reviewBoundary &&
      (native.reviewBoundary?.limitAtMs !== candidate.reviewBoundary.limitAtMs ||
        native.reviewBoundary?.blockedAtMs !== candidate.reviewBoundary.blockedAtMs ||
        Boolean(native.reviewBoundary?.blockedDuringNap) !==
          Boolean(candidate.reviewBoundary.blockedDuringNap) ||
        JSON.stringify(native.reviewBoundary?.confirmations) !==
          JSON.stringify(candidate.reviewBoundary.confirmations))) ||
    JSON.stringify(segmentFacts(native)) !== JSON.stringify(segmentFacts(candidate)) ||
    JSON.stringify(unknownFacts(native)) !== JSON.stringify(unknownFacts(candidate))
  ) {
    throw new Error('原生恢复候选不一致');
  }
  // Both persistent gate and operation identity must still agree before releasing the gate.
  await store.save(op.candidate);
  const verified = await store.load();
  const canonical = (value: unknown): string =>
    JSON.stringify(value, (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
        : v,
    );
  if (verified.recoveredFrom || canonical(verified.data) !== canonical(op.candidate))
    throw new Error('历史恢复业务回读不一致');
  if (native.status !== 'idle') {
    const cycle = verified.data.cycles.find((c) => c.id === native.cycleId);
    if (
      !cycle?.session ||
      cycle.sleepAtMs !== native.sleepAtMs ||
      cycle.wakeAtMs !== native.wakeAtMs ||
      cycle.targetAtMs !== native.targetAtMs ||
      cycle.closedAtMs !== null ||
      (cycle.lifecycle ?? 'active') !== (native.lifecycle ?? 'active') ||
      cycle.session.startedAtMs !== native.sessionStartedAtMs ||
      (cycle.reviewBoundary &&
        canonical(cycle.reviewBoundary) !== canonical(native.reviewBoundary)) ||
      cycle.session.id !== native.sessionId ||
      cycle.session.status !== native.status ||
      canonical(segmentFacts({ ...native, segments: cycle.session.segments })) !==
        canonical(segmentFacts(native)) ||
      canonical(cycle.unknownIntervals ?? []) !== canonical(native.unknownIntervals ?? [])
    )
      throw new Error('历史与原生恢复事实不一致');
  }
  await api.prepare({ ...op, phase: 'history-verified' });
  const current = await timer.getState();
  if (current.maintenanceOperationId !== op.operationId || current.revision !== native.revision)
    throw new Error('原生恢复状态已变化');
  const finished = await api.finish({ operationId: op.operationId });
  if (finished.maintenanceOperationId || finished.completedOperationId !== op.operationId)
    throw new Error('恢复完成标记不一致');
  await api.complete(op.operationId);
  return finished;
}

export async function commitRecovery(
  store: RecordStorePort,
  timer: TimerPort,
  op: RecoveryOperation,
) {
  const api = capabilities(store, timer);
  await api.prepare(op);
  let native: LiveState;
  try {
    native = await api.replace({
      expectedRevision: op.expectedRevision,
      candidate: op.nativeCandidate,
      operationId: op.operationId,
    });
  } catch (failure) {
    native = await timer.getState();
    if (native.maintenanceOperationId !== op.operationId) {
      if (
        !native.maintenanceOperationId &&
        native.completedOperationId !== op.operationId &&
        native.revision !== undefined &&
        native.revision >= op.expectedRevision
      )
        await api.complete(op.operationId);
      throw failure;
    }
  }
  return finishHistory(store, timer, op, native);
}
