import {
  changeActivity,
  boundDetached,
  observedCycle,
  resumeCycle,
  reviewCycle,
  assignActivities,
  reconcileGlobalUnknown,
  overlapMessage,
  type ActivityInput,
  cycleIdFor,
  uniqueCycleId,
  editSegment,
  mergeAdjacentSegments,
  categoryOf,
  splitSegments,
  validateSleepInput,
  latestRecordedBoundary,
  formatDateTime,
  type SegmentPatch,
  type SplitInput,
  type Segment,
  type SleepInputError,
  planReconstruction,
  type SleepBackfillInput,
  type Cycle,
  cutForNextDay,
  repairWakeGap,
  computeCycle,
  DAY_MS,
  type NextDayConflict,
} from '../modules/time-tracking/index';
import {
  changeCategories,
  requireSelectableCategory,
  type CategoryAction,
} from '../modules/classification/index';
import { defaultData, parseDataText, type AppData } from './recordCodec';
import { commitRecovery, recoverPendingOperation } from './crossStoreRecovery';
import { applyLiveState, closeCycle as closeCycleData, updateCycle } from './records';
import {
  buildRestoredData,
  readRestoreBackup,
  type RestoreBackup,
  type RestoreMode,
  type CategoryResolutions,
  previewRestore as planRestore,
  type RestoreIntent,
  type ResumeChoice,
  type RestorePlan,
} from './restore';
import type {
  ApplicationDeps,
  LiveState,
  SegmentCategory,
  ScreenshotInput,
  RestoreFileInput,
  FeedbackKind,
  FeedbackPrefs,
} from './ports';
import { buildBackupJson, buildDayTxt, dayFileName } from './exportFormat';
import { buildPdfBlocks } from './pdfDoc';
import { buildPeriodExport, type DateRange, type PeriodExportKind } from './periodExport';

export interface NewSleepInput {
  wakeAtMs: number;
  sleepDurationMs: number;
  /** 手动选择的入睡时刻；提供时以它为准，并用它计算 sleepDurationMs。 */
  sleepAtMs?: number;
  score?: number | null;
  reportedTotalMs?: number | null;
  note?: string | null;
  screenshot?: ScreenshotInput | null;
}

export interface NextDayReview {
  revision: number;
  cycleId: string;
  sleepAtMs: number;
  wakeAtMs: number;
  conflicts: NextDayConflict[];
}

function sleepInputErrorMessage(error: SleepInputError): string {
  switch (error) {
    case 'future':
      return '起床时间不能是未来';
    case 'order':
      return '起床时间要晚于入睡时间';
    case 'too-long':
    case 'too-short':
      return '睡眠时长看起来不太对（应在 1~24 小时之间）';
    default:
      return '睡眠起止时间不合法';
  }
}
export interface AppSnapshot {
  data: AppData;
  live: LiveState | null;
  ready: boolean;
  error: string | null;
  loadFailed: boolean;
  recoveredFrom: string | null;
}
export type ExportKind = 'txt' | 'json' | 'pdf' | 'backup' | 'history';

/** 唯一业务状态与写入协调器；不依赖渲染或平台。 */
export function createApplication({
  store,
  timer,
  clock,
  files,
  device,
  feedback: feedbackPort,
}: ApplicationDeps) {
  const isNativePlatform = timer.isNativePlatform;
  let snapshot: AppSnapshot = {
    data: defaultData(),
    live: null,
    ready: false,
    error: null,
    loadFailed: false,
    recoveredFrom: null,
  };
  const listeners = new Set<() => void>();
  const getSnapshot = () => snapshot;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const publish = (patch: Partial<AppSnapshot>) => {
    if (
      Object.entries(patch).every(([key, value]) =>
        Object.is(snapshot[key as keyof AppSnapshot], value),
      )
    )
      return;
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  };
  const writeData = (data: AppData) => publish({ data });
  let editQueue: Promise<void> = Promise.resolve();
  let safeToWrite = false;
  let initialization: Promise<void> | undefined;
  const queueEdit = <T>(action: () => Promise<T>): Promise<T> => {
    const result = editQueue.then(action);
    editQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const requireWritable = () => {
    if (!safeToWrite) throw new Error('本地数据尚未安全读取，已暂停修改');
  };
  const requireReadyAndWritable = () => {
    if (!snapshot.ready) throw new Error('本地数据尚未安全读取，已暂停修改');
    requireWritable();
  };

  const refreshLive = (deadline?: Pick<LiveState, 'cycleId' | 'revision'>) =>
    queueEdit(async () => {
      if (!isNativePlatform) return null;
      // Recheck inside the queue: a notification or rollover may already have
      // superseded this window's scheduled read. Foreground reads stay unconditional.
      const live = snapshot.live;
      if (
        deadline &&
        (!live ||
          live.cycleId !== deadline.cycleId ||
          live.revision !== deadline.revision ||
          live.lifecycle === 'needs-review' ||
          live.maintenanceOperationId ||
          live.status === 'idle')
      )
        return live;
      try {
        const state = await timer.getState();
        publish({ live: state });
        if (state.maintenanceOperationId) {
          safeToWrite = false;
          publish({ error: '恢复尚未完成，请重新打开 App' });
        }
        if (state.status !== 'idle' && safeToWrite) {
          const next = applyLiveState(snapshot.data, state, clock.now());
          // The service event may arrive just after our own deadline read.
          // A revision alone is not proof that the previous mirror save worked.
          if (
            state.lifecycle === 'needs-review' &&
            state.revision !== undefined &&
            live?.revision === state.revision &&
            live.cycleId === state.cycleId &&
            !snapshot.error &&
            JSON.stringify(next) === JSON.stringify(snapshot.data)
          )
            return state;
          await store.save(next);
          writeData(next);
        }
        return state;
      } catch (e) {
        publish({ error: String(e) });
        return null;
      }
    });

  // Foreground reads can occur during load, but cannot mirror until the
  // normalized initial data has been saved successfully (v0.9.0 lifecycle).
  const initialize = (): Promise<void> =>
    (initialization ??= (async () => {
      try {
        await recoverPendingOperation(store, timer);
        const result = await store.load();
        writeData(result.data);
        if (result.recoveredFrom) publish({ recoveredFrom: result.recoveredFrom });
        await store.save(result.data);
        safeToWrite = true;
      } catch (e) {
        safeToWrite = false;
        publish({
          loadFailed: true,
          error: '本地记录读取或保存失败，已暂停修改以免覆盖数据：' + String(e),
        });
      }
      await refreshLive();
      publish({ ready: true });
    })());

  // An undone independent activity can straddle the new wake. Only its
  // bounded post-wake portion remains unknown in the new timer.
  function boundedWakeGaps(data: AppData, wakeAtMs: number) {
    return (data.unknownIntervals ?? []).flatMap((u) =>
      u.endAtMs !== null && u.endAtMs > wakeAtMs
        ? [{ ...u, startAtMs: Math.max(u.startAtMs, wakeAtMs), endAtMs: u.endAtMs }]
        : [],
    );
  }

  const startCycle = (input: NewSleepInput) =>
    queueEdit(async () => {
      requireWritable();
      if (!isNativePlatform) return;
      const manualSleepAtMs = input.sleepAtMs;
      const hasManualSleep = typeof manualSleepAtMs === 'number';
      const sleepAtMs = hasManualSleep ? manualSleepAtMs : input.wakeAtMs - input.sleepDurationMs;
      if (hasManualSleep) {
        const inputError = validateSleepInput({ sleepAtMs, wakeAtMs: input.wakeAtMs }, clock.now());
        if (inputError) throw new Error(sleepInputErrorMessage(inputError));
      }
      // 自动推算和手动选择都要守住同一条边界：新的入睡时刻不能落进已经记录的
      // 清醒区间，否则旧周期的开放尾段会被压成零长度并在下次清洗时丢失。
      const boundary = latestRecordedBoundary(snapshot.data.cycles, snapshot.live?.cycleId);
      if (Number.isFinite(sleepAtMs) && boundary !== null && sleepAtMs <= boundary) {
        throw new Error(
          `入睡时间不能早于或等于已有记录的最后时间（${formatDateTime(boundary)}），会和当前活动重叠。`,
        );
      }
      // Native startCycle can only open one uninterrupted segment. Use the
      // atomic replacement path for a first timer that already has gaps.
      if (boundedWakeGaps(snapshot.data, input.wakeAtMs).length) {
        await saveNextCycle(input, undefined, null);
        return;
      }
      const requestedId =
        (input as NewSleepInput & { cycleId?: string }).cycleId ?? cycleIdFor(input.wakeAtMs);
      const cycleId = uniqueCycleId(requestedId, snapshot.data.cycles);
      const state = await timer.startCycle({
        cycleId,
        sleepAtMs,
        wakeAtMs: input.wakeAtMs,
        ...(snapshot.live?.revision !== undefined
          ? { expectedRevision: snapshot.live.revision }
          : {}),
      });
      let screenshotPath: string | null = null;
      if (input.screenshot) {
        try {
          screenshotPath = await files.saveScreenshot(input.screenshot, cycleId);
        } catch (e) {
          publish({ error: '截图保存失败：' + String(e) });
        }
      }
      publish({ live: state });
      const next = applyLiveState(snapshot.data, state, clock.now());
      writeData({
        ...next,
        cycles: next.cycles.map((c) =>
          c.id === state.cycleId
            ? {
                ...c,
                screenshotPath: screenshotPath ?? c.screenshotPath,
                sleepMetrics: {
                  score: input.score ?? null,
                  reportedTotalMs: input.reportedTotalMs ?? null,
                  note: input.note ?? null,
                },
              }
            : c,
        ),
      });
      await store.save(snapshot.data);
    });

  /** One queued save from the original form. The exceptional review never grants
   * permission to change facts from a different revision or sleep interval. */
  const beginNextCycle = (
    input: NewSleepInput,
    approved?: NextDayReview,
    expectedCycleId?: string,
  ) => queueEdit(() => saveNextCycle(input, approved, expectedCycleId));

  async function saveNextCycle(
    input: NewSleepInput,
    approved?: NextDayReview,
    expectedCycleId?: string | null,
    refreshConflict = true,
  ): Promise<NextDayReview | void> {
    requireWritable();
    if (!isNativePlatform) return;
    const current = await timer.getState().catch(() => {
      throw new Error('无法读取当前计时状态，请稍后重试（未开始新周期）');
    });
    if (current.maintenanceOperationId) throw new Error('恢复尚未完成，请重新打开 App');
    const now = clock.now();
    const old = current.status === 'idle' ? undefined : current;
    if (expectedCycleId !== undefined && (old?.cycleId ?? null) !== expectedCycleId)
      throw new Error('当前作息周期已变化，请关闭表单后重新打开');
    const wakeAtMs = input.wakeAtMs;
    const sleepAtMs = input.sleepAtMs ?? wakeAtMs - input.sleepDurationMs;
    const times = { sleepAtMs, wakeAtMs };
    const invalid = validateSleepInput(times, now);
    if (invalid) throw new Error(sleepInputErrorMessage(invalid));
    if (wakeAtMs > now) throw new Error('起床时间不能是未来');
    if (
      old?.clockAnomaly &&
      old.effectiveAtMs !== undefined &&
      Math.abs((old.observedAtMs ?? now) - old.effectiveAtMs) > 5_000
    )
      throw new Error('当前设备时钟与计时记录不一致，请先校正系统时间');
    if (now >= wakeAtMs + DAY_MS) throw new Error('起床已超过 24 小时，请在历史中补录这次睡眠');
    const before = old ? applyLiveState(snapshot.data, old, now) : snapshot.data;
    const bounded = boundDetached(before.cycles, now, old?.cycleId);
    const latestCycle = bounded[0];
    // An ended local archive can still contain a stopwatch that ran through sleep.
    // It is not a new wake-up and must not become a second active timer.
    const detached =
      !old && latestCycle && (latestCycle.closedAtMs === null || latestCycle.closedAtMs > sleepAtMs)
        ? observedCycle(latestCycle, now)
        : undefined;
    const oldCycle = detached ?? before.cycles.find((c) => c.id === old?.cycleId);
    const standalone = (before.activities ?? []).filter((s) => s.endAtMs > sleepAtMs);
    const overlap = standalone.find((s) => s.startAtMs < wakeAtMs);
    if (overlap)
      throw Error(overlapMessage({ startAtMs: sleepAtMs, endAtMs: wakeAtMs }, overlap, '补记活动'));
    if (
      (oldCycle && sleepAtMs < oldCycle.wakeAtMs) ||
      bounded.some(
        (c) =>
          c.id !== oldCycle?.id &&
          ((latestRecordedBoundary([c]) ?? 0) > sleepAtMs ||
            (c.closedAtMs === null && c.lifecycle === 'needs-review')),
      )
    )
      throw new Error('这段睡眠与其他周期记录重叠，请核对入睡和起床时间');
    const cycleId = uniqueCycleId(cycleIdFor(wakeAtMs), before.cycles);
    const metrics = {
      score: input.score ?? null,
      reportedTotalMs: input.reportedTotalMs ?? null,
      note: input.note ?? null,
    };
    const saveScreenshot = () =>
      input.screenshot ? files.saveScreenshot(input.screenshot, cycleId) : Promise.resolve(null);
    const withMetrics = (data: AppData, screenshotPath: string | null) => ({
      ...data,
      cycles: data.cycles.map((c) =>
        c.id === cycleId ? { ...c, screenshotPath, sleepMetrics: metrics } : c,
      ),
    });
    const boundary = latestRecordedBoundary(before.cycles, old?.cycleId);
    const globalOverlap = before.unknownIntervals?.some(
      (u) => u.startAtMs <= now && (u.endAtMs ?? Infinity) > sleepAtMs,
    );
    if ((old && !oldCycle) || current.revision === undefined)
      throw new Error('无法安全接续当前计时，请重新打开 App');
    const ordinary =
      !globalOverlap &&
      !detached &&
      !standalone.length &&
      old?.lifecycle !== 'needs-review' &&
      (boundary === null || sleepAtMs > boundary) &&
      !old?.segments.some((s) => !s.endAtMs && categoryOf(s) === 'sleep');
    // An uninterrupted stopwatch is evidence only until bedtime. In the clean
    // case, use the ordinary archive logic and start a fresh tail at wake-up.
    const cut = ordinary || !oldCycle ? null : cutForNextDay(oldCycle, cycleId, times, now);
    // An explicitly stopped timer cannot prove wakefulness up to bedtime.
    const pausedBeforeSleep =
      oldCycle && old?.status === 'ended' && old.lifecycle === 'active'
        ? observedCycle(oldCycle, now)
            .unknownIntervals?.map((u) => ({
              ...u,
              endAtMs: Math.min(sleepAtMs, u.endAtMs ?? sleepAtMs),
            }))
            .filter((u) => u.startAtMs < u.endAtMs)
        : undefined;
    const review = {
      ...times,
      cycleId: oldCycle?.id ?? cycleId,
      revision: current.revision,
      conflicts: cut?.conflicts ?? [],
    };
    if (
      review.conflicts.length &&
      (!approved ||
        approved.revision !== review.revision ||
        approved.cycleId !== review.cycleId ||
        approved.sleepAtMs !== sleepAtMs ||
        approved.wakeAtMs !== wakeAtMs ||
        JSON.stringify(approved.conflicts) !== JSON.stringify(review.conflicts))
    )
      return review;

    const segments = [...(cut?.segments ?? []), ...standalone].sort(
      (a, b) => a.startAtMs - b.startAtMs,
    );
    const unknown = cut?.unknown ?? [];
    for (const gap of boundedWakeGaps(before, wakeAtMs)) {
      if (gap.endAtMs > now) throw Error('待确认时间晚于当前时间，请先核对设备时间');
      unknown.push({ ...gap, cycleId });
    }
    const stopped = Boolean(detached) || (old?.status === 'ended' && old.lifecycle === 'active');
    if (standalone.length || (stopped && segments.length)) {
      let cursor = wakeAtMs;
      for (const fact of [...segments, ...unknown].sort((a, b) => a.startAtMs - b.startAtMs)) {
        if (fact.startAtMs < cursor) throw Error('醒后已有活动重叠，请核对时间');
        if (fact.startAtMs > cursor)
          unknown.push({
            id: crypto.randomUUID(),
            cycleId,
            startAtMs: cursor,
            endAtMs: fact.startAtMs,
            reason: 'missed-recording',
          });
        cursor = fact.endAtMs || now;
      }
      if (cursor < now)
        unknown.push({
          id: crypto.randomUUID(),
          cycleId,
          startAtMs: cursor,
          endAtMs: now,
          reason: 'missed-recording',
        });
    }
    unknown.sort((a, b) => a.startAtMs - b.startAtMs);
    const openAt = Math.max(
      wakeAtMs,
      ...segments.map((s) => s.endAtMs || s.startAtMs),
      ...unknown.map((u) => u.endAtMs ?? now),
    );
    if (!segments.some((s) => s.endAtMs === 0))
      segments.push({
        id: globalThis.crypto.randomUUID(),
        seq: 0,
        startAtMs: openAt,
        endAtMs: 0,
        category: 'unclassified',
        note: '',
        source: 'app',
        origin: 'inferred',
        confirmation: 'inferred',
      });
    const nativeCandidate: LiveState = {
      ...times,
      cycleId,
      targetAtMs: computeCycle(times).targetAtMs,
      status: 'running',
      lifecycle: 'active',
      sessionId: globalThis.crypto.randomUUID(),
      sessionStartedAtMs: ordinary ? now : wakeAtMs,
      notificationsEnabled: current.notificationsEnabled,
      clockAnomaly: false,
      reviewBoundary: { limitAtMs: wakeAtMs + DAY_MS, confirmations: cut?.confirmations ?? [] },
      unknownIntervals: unknown,
      segments: segments.map((s, i) => ({
        ...s,
        seq: i + 1,
        category: categoryOf(s),
        origin: s.origin ?? 'legacy',
        confirmation: s.confirmation ?? 'legacy',
      })),
    };
    // Use the same wake-gap normalization for both mirrors, not a second
    // inference when the new cycle is loaded from disk or Android restarts.
    nativeCandidate.segments = repairWakeGap(
      nativeCandidate.segments,
      wakeAtMs,
      cycleId,
      unknown,
    ).map((s) => ({
      ...s,
      origin: s.origin ?? 'system-gap',
      confirmation: s.confirmation ?? 'inferred',
    }));
    const screenshotPath = await saveScreenshot();
    const candidate = withMetrics(
      applyLiveState(
        {
          ...before,
          ...(standalone.length
            ? { activities: before.activities!.filter((s) => !standalone.includes(s)) }
            : {}),
          cycles: bounded.map((c) => {
            if (c.id !== oldCycle?.id) return c;
            const retained = cut?.closed ?? c;
            return pausedBeforeSleep
              ? { ...retained, unknownIntervals: pausedBeforeSleep }
              : retained;
          }),
        },
        nativeCandidate,
        now,
      ),
      screenshotPath,
    );
    try {
      await commitAtomicChange(
        before,
        candidate,
        nativeCandidate,
        current.revision,
        ordinary ? 'journal-only' : undefined,
      );
    } catch (e) {
      // A failed CAS with its journal safely removed can re-read once. A
      // changed independent fact must be shown again, never auto-approved.
      const actual = snapshot.live;
      if (
        !ordinary &&
        refreshConflict &&
        safeToWrite &&
        actual?.cycleId === current.cycleId &&
        actual.revision !== current.revision
      )
        return saveNextCycle(input, approved, expectedCycleId, false);
      throw e;
    }
  }
  const runNative = (operation: () => Promise<LiveState>) =>
    queueEdit(async () => {
      requireWritable();
      const state = await operation();
      publish({ live: state });
      const next = applyLiveState(snapshot.data, state, clock.now());
      // 原生已持久化，先反映实时状态；镜像保存失败仍明确报错。
      writeData(next);
      await store.save(next);
      return state;
    });
  const confirmAwake = (startAtMs: number, endAtMs: number, expectedRevision: number) =>
    runNative(() => {
      if (!timer.confirmAwake) throw new Error('当前设备不支持确认清醒');
      return timer.confirmAwake({ startAtMs, endAtMs, expectedRevision });
    });
  const lap = (note: string) => runNative(() => timer.lap({ note }));
  const setSegmentNote = (segmentId: string, note: string) =>
    runNative(() => timer.setNote({ segmentId, note }));
  const endSession = () => runNative(() => timer.endSession());
  const restartSession = () => runNative(() => timer.restartSession());

  const closeCycle = () =>
    queueEdit(async () => {
      requireWritable();
      const current = await timer.getState();
      if (!current.cycleId || current.status === 'idle') return;
      const final = await timer.endSession();
      const ended = applyLiveState(snapshot.data, final, clock.now());
      await store.save(ended); // 先落盘结束态，再清原生，不丢最后一段。
      writeData(ended);
      await timer.closeCycle();
      publish({ live: null });
      // If this save fails, native is already idle; the ended history survives,
      // but repeating close cannot add closedAt (baseline limitation).
      const at = clock.now();
      const closed = closeCycleData(snapshot.data, current.cycleId, at, at);
      if (current.status === 'ended' && current.lifecycle === 'active') {
        const cycle = snapshot.data.cycles.find((c) => c.id === current.cycleId)!;
        const intervals = observedCycle(cycle, at)
          .unknownIntervals?.map((u) => ({ ...u, endAtMs: u.endAtMs ?? at }))
          .filter((u) => u.endAtMs > u.startAtMs);
        closed.cycles = closed.cycles.map((c) =>
          c.id === cycle.id ? { ...c, unknownIntervals: intervals, lifecycle: 'closed' } : c,
        );
      }
      await store.save(closed);
      writeData(closed);
    });
  const updateSleepMetrics = (cycleId: string, patch: Parameters<typeof updateCycle>[2]) =>
    queueEdit(async () => {
      requireWritable();
      const next = updateCycle(snapshot.data, cycleId, patch, clock.now());
      await store.save(next);
      writeData(next);
    });
  const persistSettings = async (patch: Partial<AppData['settings']>) => {
    requireWritable();
    const data = snapshot.data;
    const next = { ...data, settings: { ...data.settings, ...patch } };
    await store.save(next);
    writeData(next);
  };
  const updateSettings = (patch: Partial<AppData['settings']>) =>
    queueEdit(() => persistSettings(patch));

  const clearAll = () =>
    queueEdit(async () => {
      requireWritable();
      if (isNativePlatform) await timer.closeCycle();
      publish({ live: null });
      const next = {
        ...snapshot.data,
        cycles: [],
        activities: [],
        unknownIntervals: [],
        dayResolutions: [],
      };
      await store.save(next);
      writeData(next);
    });

  // Pull the authoritative native snapshot before reference-sensitive commands.
  // The caller decides when to publish the refreshed data: historical edits
  // display the live mirror immediately; restore/catalog publish after save.
  const latestData = async () => {
    const current = isNativePlatform ? await timer.getState() : null;
    let latest = snapshot.data;
    if (current && current.status !== 'idle') {
      publish({ live: current });
      latest = applyLiveState(latest, current, clock.now());
    }
    return { current, latest };
  };
  const manageCategory = (action: CategoryAction) =>
    queueEdit(async () => {
      requireReadyAndWritable();
      const { latest } = await latestData();
      const references = new Set(
        [
          ...latest.cycles.flatMap((c) => c.session?.segments ?? []),
          ...(latest.activities ?? []),
        ].map(categoryOf),
      );
      const categories = changeCategories(latest.settings.categories, action, references);
      const next = { ...latest, settings: { ...latest.settings, categories } };
      await store.save(next);
      writeData(next);
    });
  const restore = (backup: RestoreBackup, mode: RestoreMode, resolutions: CategoryResolutions) =>
    queueEdit(async () => {
      if (!snapshot.ready) throw new Error('数据正在读取，请稍候');
      if (store.loadRecovery && (await store.loadRecovery()))
        throw new Error('恢复尚未完成，请重新打开 App');
      const { current, latest } = await latestData();
      if (current?.maintenanceOperationId) throw new Error('恢复维护中，已暂停修改');
      const next = buildRestoredData(
        latest,
        backup,
        mode,
        resolutions,
        current && current.status !== 'idle' ? current.cycleId : undefined,
        'local',
      );
      if (store.saveCheckpoint && safeToWrite)
        await store.saveCheckpoint(globalThis.crypto.randomUUID(), latest);
      await store.save(next);
      writeData(next);
      safeToWrite = true;
      publish({ loadFailed: false });
    });
  const previewRestore = (
    backup: RestoreBackup,
    intent: RestoreIntent,
    resolutions: CategoryResolutions,
    choice?: ResumeChoice,
  ) =>
    queueEdit(async () => {
      requireReadyAndWritable();
      const current = isNativePlatform ? await timer.getState() : null;
      return planRestore(snapshot.data, current, backup, intent, resolutions, clock.now(), choice);
    });
  const commitRestore = (plan: RestorePlan) =>
    queueEdit(async () => {
      requireReadyAndWritable();
      if (JSON.stringify(plan.before) !== JSON.stringify(snapshot.data))
        throw new Error('历史已变化，请重新预览');
      const current = isNativePlatform ? await timer.getState() : null;
      if (current?.revision !== plan.expectedRevision)
        throw new Error('计时记录已变化，请重新预览');
      if (!plan.nativeCandidate) {
        if (store.saveCheckpoint)
          await store.saveCheckpoint(
            globalThis.crypto.randomUUID(),
            plan.checkpoint ?? plan.before,
          );
        await store.save(plan.candidate);
        writeData(plan.candidate);
        return;
      }
      await commitAtomicChange(
        plan.checkpoint ?? plan.before,
        plan.candidate,
        plan.nativeCandidate,
        plan.expectedRevision!,
      );
    });

  async function commitAtomicChange(
    before: AppData,
    candidate: AppData,
    nativeCandidate: LiveState,
    expectedRevision: number,
    checkpoint?: 'journal-only',
  ) {
    // Reject invalid or non-roundtrippable history before acquiring the native maintenance gate.
    const checked = parseDataText(JSON.stringify(candidate), clock.now);
    if (!checked) throw Error('保存前发现时间或记录冲突，未改变计时，请核对历史');
    safeToWrite = false;
    try {
      const live = await commitRecovery(store, timer, {
        operationId: globalThis.crypto.randomUUID(),
        expectedRevision,
        before,
        candidate: checked,
        nativeCandidate,
        ...(checkpoint ? { checkpoint } : {}),
        phase: 'prepared',
      });
      publish({ live, data: checked, error: null });
      safeToWrite = true;
    } catch (e) {
      // A definitive pre-commit conflict leaves neither durable marker nor journal.
      try {
        const pending = await store.loadRecovery?.();
        const actual = await timer.getState();
        if (pending === null && !actual.maintenanceOperationId) {
          safeToWrite = true;
          publish({ live: actual });
        }
      } catch {
        /* uncertain state remains read-only */
      }
      publish({
        error:
          (safeToWrite ? '记录已变化，请重新核对：' : '恢复未完成，请重新打开 App：') + String(e),
      });
      if (!safeToWrite) throw new Error('保存尚未完成，请重新打开 App 继续恢复', { cause: e });
      throw e;
    }
  }
  function nativeCycle(c: Cycle, current: LiveState): LiveState {
    return {
      cycleId: c.id,
      sleepAtMs: c.sleepAtMs,
      wakeAtMs: c.wakeAtMs,
      targetAtMs: c.targetAtMs,
      status: c.session?.status ?? 'ended',
      sessionId: c.session?.id ?? `${c.id}:session`,
      sessionStartedAtMs: c.session?.startedAtMs ?? c.wakeAtMs,
      segments: c.session?.segments ?? [],
      lifecycle: c.lifecycle ?? 'needs-review',
      unknownIntervals: c.unknownIntervals ?? [],
      reviewBoundary: c.reviewBoundary,
      notificationsEnabled: current.notificationsEnabled,
      clockAnomaly: current.clockAnomaly,
    };
  }
  const saveActivity = (input: ActivityInput | null, expected?: Segment) =>
    queueEdit(async () => {
      requireReadyAndWritable();
      const { current, latest } = await latestData();
      if (current?.maintenanceOperationId) throw Error('保存尚未完成，请重新打开 App');
      const now =
        current?.clockAnomaly && current.effectiveAtMs !== undefined
          ? Math.min(clock.now(), current.effectiveAtMs)
          : clock.now();
      if (input) checkCategory(input.category, expected?.category);
      const next = changeActivity(
        { ...latest, cycles: boundDetached(latest.cycles, now, current?.cycleId) },
        input,
        expected,
        now,
      );
      const changed = next.cycles.find(
        (c) => c.id === current?.cycleId && !latest.cycles.includes(c),
      );
      if (changed && current && current.status !== 'idle') {
        if (current.revision === undefined) throw Error('无法确认计时状态，请重新打开 App');
        const native = nativeCycle(changed, current);
        if (native.lifecycle !== 'needs-review' && native.status === 'ended') {
          native.unknownIntervals = native.unknownIntervals
            ?.map((u) => ({ ...u, endAtMs: u.endAtMs ?? now }))
            .filter((u) => u.endAtMs > u.startAtMs);
        }
        await commitAtomicChange(
          latest,
          applyLiveState(next, { ...native, revision: current.revision }, now),
          native,
          current.revision,
          'journal-only',
        );
      } else {
        await store.save(next);
        writeData(next);
      }
    });
  const attachLocal = (cycleId: string, mode: 'review' | 'run') =>
    queueEdit(async () => {
      requireReadyAndWritable();
      const { current, latest } = await latestData();
      if (!current || current.maintenanceOperationId || current.revision === undefined)
        throw Error('无法确认计时状态，请重新打开 App');
      if (current.status === 'running') return;
      if (
        current.clockAnomaly &&
        current.effectiveAtMs !== undefined &&
        Math.abs((current.observedAtMs ?? clock.now()) - current.effectiveAtMs) > 5000
      )
        throw Error('设备时间异常，请先校正系统时间');
      const bounded = boundDetached(latest.cycles, clock.now(), current.cycleId);
      const c = bounded.find((c) => c.id === cycleId);
      if (
        !c ||
        (current.status !== 'idle' && current.cycleId !== c.id) ||
        bounded.some(
          (other) => other.id !== cycleId && (other.closedAtMs ?? Infinity) > c.sleepAtMs,
        )
      )
        throw Error('作息与其他周期重叠，请先在历史中核对睡眠');
      const now = clock.now();
      const resumed = mode === 'review' ? reviewCycle(c, now) : resumeCycle(c, now);
      const native = nativeCycle(resumed, current);
      const candidate = applyLiveState(
        { ...latest, cycles: bounded },
        { ...native, revision: current.revision },
        now,
      );
      await commitAtomicChange(latest, candidate, native, current.revision, 'journal-only');
    });
  const previewReconstruction = (inputs: SleepBackfillInput[]) =>
    queueEdit(async () => {
      requireReadyAndWritable();
      const current = isNativePlatform ? await timer.getState() : null;
      const asOfMs =
        current?.clockAnomaly && current.effectiveAtMs !== undefined
          ? current.effectiveAtMs
          : clock.now();
      const before = snapshot.data;
      const base = current ? applyLiveState(before, current, asOfMs) : before;
      const result = planReconstruction(base.cycles, inputs, asOfMs);
      const reconstructed = {
        ...base,
        cycles: [...result.cycles].sort((a, b) => b.wakeAtMs - a.wakeAtMs),
      };
      const candidate = result.conflicts.length
        ? reconstructed
        : reconcileGlobalUnknown(assignActivities(reconstructed, asOfMs));
      const oldActive = base.cycles.find((c) => c.id === current?.cycleId);
      const updatedActive = candidate.cycles.find((c) => c.id === current?.cycleId);
      let nativeCandidate: LiveState | undefined;
      const nativeOf = (c: Cycle) => nativeCycle(c, current!);
      if (current?.status === 'idle' && !result.conflicts.length) {
        const created = candidate.cycles.find(
          (c) =>
            c.closedAtMs === null &&
            c.source === 'backfill' &&
            !base.cycles.some((old) => old.id === c.id),
        );
        if (created) nativeCandidate = nativeOf(created);
      }
      if (
        !result.conflicts.length &&
        oldActive &&
        JSON.stringify(oldActive) !== JSON.stringify(updatedActive)
      ) {
        const replacement =
          candidate.cycles.find((c) => c.closedAtMs === null && c.wakeAtMs >= oldActive.wakeAtMs) ??
          updatedActive;
        if (replacement?.closedAtMs === null) nativeCandidate = nativeOf(replacement);
        else if (current)
          nativeCandidate = {
            ...current,
            cycleId: '',
            sleepAtMs: 0,
            wakeAtMs: 0,
            targetAtMs: 0,
            sessionId: '',
            sessionStartedAtMs: 0,
            reviewBoundary: undefined,
            status: 'idle',
            segments: [],
            unknownIntervals: [],
            lifecycle: 'active',
          };
      }
      return {
        before,
        checkpoint: base,
        candidate,
        expectedRevision: current?.revision,
        nativeCandidate,
        quickConfirmation: false,
        asOfMs,
        conflicts: result.conflicts,
        conflictDetails: result.conflictDetails,
        noteChoices: result.noteChoices,
      };
    });
  const commitReconstruction = async (plan: RestorePlan & { conflicts: string[] }) => {
    if (plan.conflicts.length) throw new Error('请先解决重建冲突');
    await commitRestore(plan);
  };
  const setDayResolution = (dateKey: string, disposition: 'deferred' | 'unknown' | null) =>
    queueEdit(async () => {
      requireReadyAndWritable();
      const dayResolutions = (snapshot.data.dayResolutions ?? []).filter(
        (r) => r.dateKey !== dateKey,
      );
      if (disposition) dayResolutions.push({ dateKey, disposition });
      const next = { ...snapshot.data, dayResolutions };
      await store.save(next);
      writeData(next);
    });
  const editCycleSegments = (
    cycleId: string | null,
    historical: (segments: Segment[]) => Segment[],
    native: () => Promise<LiveState>,
    expectedRevision?: number,
  ) =>
    queueEdit(async () => {
      requireReadyAndWritable();
      const { current, latest } = await latestData();
      writeData(latest);
      if (current?.maintenanceOperationId) throw Error('保存尚未完成，请重新打开 App');
      if (
        expectedRevision !== undefined &&
        (current?.cycleId !== cycleId || current?.revision !== expectedRevision)
      )
        throw Error('计时记录已变化，请重新打开这条记录');
      if (cycleId === null) {
        const activities = historical(latest.activities ?? []);
        if (activities.some((s) => s.category === 'sleep'))
          throw Error('请通过补录主睡眠或补觉记录睡眠');
        const next = { ...latest, activities };
        await store.save(next);
        writeData(next);
        return;
      }
      if (current?.cycleId === cycleId && current.lifecycle === 'needs-review') {
        if (current.revision === undefined) throw Error('无法确认计时状态，请重新打开 App');
        const cycle = latest.cycles.find((c) => c.id === cycleId)!;
        const candidate = {
          ...nativeCycle(cycle, current),
          segments: historical(current.segments),
        };
        await commitAtomicChange(
          latest,
          applyLiveState(latest, candidate, clock.now()),
          candidate,
          current.revision,
          'journal-only',
        );
        return;
      }
      if (current?.cycleId === cycleId && current.status !== 'idle') {
        const state = await native();
        if (state.cycleId !== cycleId) throw new Error('活动周期已变化，请重新打开这条记录');
        publish({ live: state });
        writeData(applyLiveState(snapshot.data, state, clock.now()));
        await store.save(snapshot.data);
      } else {
        const data = snapshot.data;
        const cycle = data.cycles.find((c) => c.id === cycleId);
        if (!cycle?.session) throw new Error('找不到这条周期记录');
        const segments = historical(cycle.session.segments);
        if (
          segments.some(
            (s) =>
              s.startAtMs < cycle.wakeAtMs ||
              (cycle.closedAtMs !== null && (s.endAtMs === 0 || s.endAtMs > cycle.closedAtMs)),
          )
        ) {
          throw new Error('记录超出周期边界，请先核对周期时间');
        }
        const next = updateCycle(
          data,
          cycleId,
          { session: { ...cycle.session, segments } },
          clock.now(),
        );
        await store.save(next); // 历史编辑失败时不发布半次修改。
        writeData(next);
      }
    });
  const checkCategory = (category: string, original?: string) =>
    requireSelectableCategory(category, original, snapshot.data.settings.categories);
  const updateSegment = (
    cycleId: string | null,
    segmentId: string,
    patch: SegmentPatch,
    expectedRevision?: number,
  ) =>
    editCycleSegments(
      cycleId,
      (segments) => {
        checkCategory(patch.category, categoryOf(segments.find((s) => s.id === segmentId) ?? {}));
        return editSegment(segments, segmentId, patch);
      },
      async () => {
        const state = await timer.getState();
        checkCategory(
          patch.category,
          categoryOf(state.segments.find((s) => s.id === segmentId) ?? {}),
        );
        return timer.setSegmentDetails({
          segmentId,
          ...patch,
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        });
      },
      expectedRevision,
    );
  const mergeSegments = (
    cycleId: string | null,
    firstId: string,
    secondId: string,
    category: SegmentCategory,
    expectedRevision?: number,
  ) =>
    editCycleSegments(
      cycleId,
      (segments) => {
        checkCategory(category);
        return mergeAdjacentSegments(segments, firstId, secondId, category);
      },
      () => {
        checkCategory(category);
        return timer.mergeSegments({
          firstId,
          secondId,
          category,
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        });
      },
      expectedRevision,
    );
  const splitSegment = (cycleId: string | null, segmentId: string, input: SplitInput) => {
    const validateParts = () =>
      input.parts.forEach((part) => checkCategory(part.category, input.expected.category));
    return editCycleSegments(
      cycleId,
      (segments) => {
        validateParts();
        return splitSegments(segments, segmentId, input, clock.now());
      },
      () => {
        validateParts();
        if (!cycleId) throw Error('独立活动没有原生计时');
        return timer.splitSegment({ cycleId, segmentId, ...input });
      },
    );
  };
  const changeNap = (start: boolean) =>
    queueEdit(async () => {
      requireReadyAndWritable();
      const state = await (start ? timer.startNap() : timer.endNap());
      publish({ live: state });
      writeData(applyLiveState(snapshot.data, state, clock.now()));
      await store.save(snapshot.data);
    });
  const startNap = () => changeNap(true);
  const endNap = () => changeNap(false);

  // Keep the native-first preference behavior, including failure semantics.
  // Even when loadFailed, the native preference may commit before the guarded
  // local setting rejects. This does not authorize overwriting record history.
  const setNotificationsEnabled = (enabled: boolean) =>
    queueEdit(async () => {
      if (isNativePlatform) await device.setNotificationsEnabled({ enabled });
      await persistSettings({ notificationsEnabled: enabled });
    });
  const getDeviceInfo = () => device.getDeviceInfo();
  const requestNotificationPermission = async () => {
    if (!isNativePlatform) throw new Error('通知权限需要在手机上设置');
    await device.requestNotificationPermission();
    await clock.delay(800);
    return device.checkNotificationPermission();
  };
  const openNotificationSettings = async () => {
    if (!isNativePlatform) throw new Error('系统设置只能在手机上打开');
    await device.openNotificationSettings();
  };
  const openAppSettings = async () => {
    if (!isNativePlatform) throw new Error('系统设置只能在手机上打开');
    await device.openAppSettings();
  };
  const exportRecords = async (
    kind: ExportKind,
    cycleId?: string,
    nowMs?: number,
  ): Promise<string> => {
    const exportClock = () => nowMs ?? clock.now();
    const { data } = snapshot;
    if (kind === 'history') {
      const at = exportClock();
      const payload = JSON.parse(
        buildBackupJson(data.cycles, data.settings, () => at, 'history', data),
      );
      await files.shareTextFile(
        `waketime-history-${new Date(at).toISOString().slice(0, 10)}.json`,
        JSON.stringify(
          {
            ...payload,
            exportScope: 'history',
            unknownIntervals: data.unknownIntervals ?? [],
            dayResolutions: data.dayResolutions ?? [],
          },
          null,
          2,
        ),
      );
      return '已生成历史资料，仅可合并，不可接续设备计时';
    }
    if (kind === 'backup') {
      const result = await queueEdit(async () => {
        if (!isNativePlatform)
          return {
            text: buildBackupJson(
              snapshot.data.cycles,
              snapshot.data.settings,
              exportClock,
              'history',
              snapshot.data,
            ),
            at: exportClock(),
            complete: false,
          };
        if (!timer.captureBackupState) throw new Error('无法读取原生快照；可选择仅导出历史资料');
        requireReadyAndWritable();
        const capture = await timer.captureBackupState();
        const at = capture.capturedAtMs;
        const state = capture.state;
        if (state.maintenanceOperationId) throw new Error('恢复维护中，无法生成完整备份');
        const isolated = applyLiveState(snapshot.data, state, at);
        const businessState = { ...state };
        delete businessState.maintenanceOperationId;
        delete businessState.completedOperationId;
        delete businessState.effectiveAtMs;
        delete businessState.observedAtMs;
        const payload = JSON.parse(
          buildBackupJson(isolated.cycles, isolated.settings, () => at, undefined, isolated),
        );
        return {
          at,
          complete: true,
          text: JSON.stringify(
            {
              ...payload,
              exportScope: 'full',
              capturedAtMs: at,
              timerState: businessState,
              unknownIntervals: isolated.unknownIntervals ?? [],
              dayResolutions: isolated.dayResolutions ?? [],
              statisticsVersion: 2,
            },
            null,
            2,
          ),
        };
      });
      await files.shareTextFile(
        `waketime-backup-${new Date(result.at).toISOString().slice(0, 10)}.json`,
        result.text,
      );
      return result.complete
        ? '已生成全量备份，选择保存位置或发给文件传输助手'
        : '已生成历史资料，仅可合并，不可接续设备计时';
    }
    const cycle = data.cycles.find((c) => c.id === cycleId);
    if (!cycle) throw new Error('请重新选择要导出的周期');
    if (kind === 'txt') {
      await files.shareTextFile(
        dayFileName(cycle.id, 'txt'),
        buildDayTxt(cycle, data.cycles, data.settings.categories, exportClock, 'all', data),
      );
      return `已生成 ${cycle.id} 的 TXT`;
    }
    if (kind === 'json') {
      await files.shareTextFile(
        dayFileName(cycle.id, 'json'),
        buildBackupJson([cycle], data.settings, exportClock, 'cycle', data),
      );
      return `已生成 ${cycle.id} 的 JSON`;
    }
    if (!isNativePlatform) throw new Error('PDF 只能在手机上生成（浏览器里没有原生渲染）');
    const res = await files.exportPdf({
      filename: dayFileName(cycle.id, 'pdf'),
      blocks: buildPdfBlocks(
        cycle,
        data.cycles,
        data.settings.categories,
        exportClock,
        'all',
        data,
      ),
      share: true,
    });
    return `已生成 PDF（${Math.round(res.size / 1024)} KB），正在打开分享面板…`;
  };
  const exportPeriod = async (
    kind: PeriodExportKind,
    range: DateRange,
    nowMs: number,
  ): Promise<string> => {
    const { data } = snapshot;
    const output = buildPeriodExport(kind, data.cycles, data.settings, range, nowMs, data);
    if ('text' in output) {
      await files.shareTextFile(output.filename, output.text);
      return `已生成周期 ${kind.toUpperCase()}`;
    }
    if (!isNativePlatform) throw new Error('PDF 只能在手机上生成（浏览器里没有原生渲染）');
    const res = await files.exportPdf({ ...output, share: true });
    return `已生成周期 PDF（${Math.round(res.size / 1024)} KB），正在打开分享面板…`;
  };
  const readRestoreFile = async (file: RestoreFileInput) =>
    readRestoreBackup(JSON.parse(await file.text()), () => clock.now(), file.name);
  const screenshotUrl = (path: string) => files.screenshotUrl(path);
  const feedback = (prefs: FeedbackPrefs, kind: FeedbackKind) => feedbackPort.play(prefs, kind);

  return {
    getSnapshot,
    subscribe,
    initialize,
    isNativePlatform,
    refreshLive,
    startCycle,
    beginNextCycle,
    saveActivity,
    resumeLocal: (cycleId: string) => attachLocal(cycleId, 'run'),
    reviewLocal: (cycleId: string) => attachLocal(cycleId, 'review'),
    lap,
    setSegmentNote,
    endSession,
    restartSession,
    closeCycle,
    updateSleepMetrics,
    updateSettings,
    clearAll,
    manageCategory,
    restore,
    previewRestore,
    commitRestore,
    confirmAwake,
    previewReconstruction,
    commitReconstruction,
    setDayResolution,
    updateSegment,
    mergeSegments,
    splitSegment,
    startNap,
    endNap,
    setNotificationsEnabled,
    getDeviceInfo,
    requestNotificationPermission,
    openNotificationSettings,
    openAppSettings,
    exportRecords,
    exportPeriod,
    readRestoreFile,
    screenshotUrl,
    feedback,
  };
}

export type Application = ReturnType<typeof createApplication>;
export type AppActions = Omit<Application, 'getSnapshot' | 'subscribe' | 'initialize'>;
export type AppApi = AppSnapshot & AppActions & { now: number };
