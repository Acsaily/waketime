import {
  completeCategories,
  isFixedSystemCategory,
  type CategoryDefinition,
} from '../modules/classification/index';
import { parseDataText, type AppData } from './recordCodec';
import {
  DAY_MS,
  closeForNextSleep,
  validUnknownIntervals,
  type Cycle,
  type Segment,
  type UnconfirmedInterval,
} from '../modules/time-tracking/index';
import type { LiveState } from './ports';
import { applyLiveState } from './records';
import { dayFileName } from './exportFormat';

export interface RestoreBackup {
  cycles: Cycle[];
  categories: CategoryDefinition[];
  partial?: true;
  capturedAtMs?: number;
  complete?: boolean;
  timerState?: LiveState;
  schemaVersion?: number;
  unknownIntervals?: AppData['unknownIntervals'];
  dayResolutions?: AppData['dayResolutions'];
}
export type RestoreMode = 'overwrite' | 'merge';
export type CategoryResolutions = Record<string, 'local' | 'backup'>;
export interface CategoryConflict {
  id: string;
  local: CategoryDefinition;
  backup: CategoryDefinition;
}

export function readRestoreBackup(
  input: unknown,
  now: () => number = Date.now,
  filename?: string,
): RestoreBackup {
  // 兼容旧的纯周期数组；有 schema 的文件必须严格按支持的版本校验。
  const raw = Array.isArray(input) ? { schemaVersion: 1, cycles: input } : input;
  const parsed = parseDataText(JSON.stringify(raw), now);
  if (!parsed) throw new Error('备份结构、分类目录或版本不兼容，没有改动任何数据');
  const hasScope =
    typeof raw === 'object' && raw !== null && ('exportRange' in raw || 'exportScope' in raw);
  const legacySingleCycle =
    parsed.cycles.length === 1 && filename === dayFileName(parsed.cycles[0].id, 'json');
  const metadata = raw as {
    schemaVersion?: number;
    exportedAtMs?: number;
    capturedAtMs?: number;
    exportScope?: string;
    exportRange?: unknown;
    timerState?: LiveState;
  };
  const modern = metadata.schemaVersion === 4;
  const full = modern && metadata.exportScope === 'full';
  const capture = full ? metadata.capturedAtMs : metadata.exportedAtMs;
  const capturedAtMs = Number.isSafeInteger(capture) && capture! > 0 ? capture : undefined;
  if (
    modern &&
    metadata.exportScope !== undefined &&
    !['full', 'history', 'cycle', 'range'].includes(metadata.exportScope)
  )
    throw new Error('未知备份用途');
  if (full) {
    const state = metadata.timerState;
    if (
      !capturedAtMs ||
      metadata.exportRange !== undefined ||
      !state ||
      !['idle', 'running', 'ended'].includes(state.status) ||
      !Array.isArray(state.segments) ||
      !['active', 'needs-review', 'closed'].includes(state.lifecycle ?? 'active') ||
      (state.status === 'running' && state.lifecycle === 'needs-review') ||
      (state.unknownIntervals !== undefined && !validUnknownIntervals(state.unknownIntervals)) ||
      state.segments.some(
        (s) =>
          !s ||
          'startMonoMs' in s ||
          'endMonoMs' in s ||
          s.startAtMs > capturedAtMs ||
          s.endAtMs > capturedAtMs,
      ) ||
      'bootId' in state ||
      'lastMonoMs' in state ||
      'sessionStartedMonoMs' in state ||
      Boolean(state.maintenanceOperationId) ||
      (state.revision !== undefined && !Number.isSafeInteger(state.revision)) ||
      state.segments.filter((s) => s.endAtMs === 0).length !==
        (state.status === 'running' ? 1 : 0) ||
      (state.unknownIntervals ?? []).some(
        (u) =>
          u.cycleId !== state.cycleId ||
          u.startAtMs > capturedAtMs ||
          (u.endAtMs !== null && u.endAtMs > capturedAtMs) ||
          state.segments.some(
            (s) =>
              s.startAtMs < (u.endAtMs ?? capturedAtMs) &&
              (s.endAtMs || capturedAtMs) > u.startAtMs,
          ),
      ) ||
      (state.status === 'idle' &&
        (state.cycleId !== '' || state.segments.length !== 0 || state.sessionId !== '')) ||
      (state.status !== 'idle' &&
        !parsed.cycles.some(
          (c) =>
            c.id === state.cycleId &&
            c.closedAtMs === null &&
            c.wakeAtMs === state.wakeAtMs &&
            c.sleepAtMs === state.sleepAtMs &&
            c.targetAtMs === state.targetAtMs &&
            c.session?.id === state.sessionId &&
            c.session.status === state.status &&
            c.session.startedAtMs === state.sessionStartedAtMs &&
            (c.lifecycle ?? 'active') === (state.lifecycle ?? 'active') &&
            JSON.stringify(c.unknownIntervals ?? []) ===
              JSON.stringify(state.unknownIntervals ?? []) &&
            JSON.stringify(c.reviewBoundary ?? null) ===
              JSON.stringify(state.reviewBoundary ?? null) &&
            JSON.stringify(c.session?.segments) === JSON.stringify(state.segments),
        ))
    )
      throw new Error('完整备份缺少一致的计时快照');
  }
  return {
    cycles: parsed.cycles,
    categories: parsed.settings.categories,
    schemaVersion: metadata.schemaVersion,
    ...(capturedAtMs ? { capturedAtMs } : {}),
    ...(full ? { complete: true, timerState: metadata.timerState } : {}),
    ...(parsed.unknownIntervals ? { unknownIntervals: parsed.unknownIntervals } : {}),
    ...(parsed.dayResolutions ? { dayResolutions: parsed.dayResolutions } : {}),
    ...(!full && (hasScope || legacySingleCycle) ? { partial: true } : {}),
  };
}

export function categoryConflicts(
  local: CategoryDefinition[],
  backup: CategoryDefinition[],
): CategoryConflict[] {
  return backup.flatMap((b) => {
    const a = local.find((c) => c.id === b.id);
    return a &&
      !isFixedSystemCategory(b.id) &&
      (a.name !== b.name ||
        a.archived !== b.archived ||
        (a.color ?? null) !== (b.color ?? null) ||
        (a.parentId ?? null) !== (b.parentId ?? null))
      ? [{ id: b.id, local: a, backup: b }]
      : [];
  });
}

/** 先在隔离对象中完成校验和冲突处理，调用方安全写盘后才发布。 */
export function buildRestoredData(
  current: AppData,
  backup: RestoreBackup,
  mode: RestoreMode,
  resolutions: CategoryResolutions = {},
  protectedCycleId?: string,
): AppData {
  if (mode === 'overwrite' && backup.partial) {
    throw new Error('局部导出的记录只能合并恢复；覆盖恢复请使用全量备份');
  }
  if (mode === 'overwrite' && !backup.cycles.length && current.cycles.length) {
    throw new Error('备份没有周期记录，只能合并分类，不能用它清空现有记录');
  }
  const conflicts = categoryConflicts(current.settings.categories, backup.categories);
  if (conflicts.some((c) => !['local', 'backup'].includes(resolutions[c.id]))) {
    throw new Error('请先确认每个冲突分类使用本机还是备份的名称与停用状态');
  }
  const categories = current.settings.categories.map((c) => ({ ...c }));
  for (const incoming of backup.categories) {
    const index = categories.findIndex((c) => c.id === incoming.id);
    if (index < 0) categories.push({ ...incoming });
    else if (!conflicts.some((c) => c.id === incoming.id) || resolutions[incoming.id] === 'backup')
      categories[index] = { ...incoming };
  }
  const map = new Map(
    (mode === 'merge'
      ? current.cycles
      : current.cycles.filter((c) => c.id === protectedCycleId)
    ).map((c) => [c.id, c]),
  );
  for (const cycle of backup.cycles) {
    if (cycle.id === protectedCycleId) continue;
    // Imported open history has no local runtime authority. Retain the original
    // boundary/notes and limit projections to observed backup time.
    if (
      cycle.closedAtMs === null &&
      (backup.partial || backup.complete || backup.schemaVersion !== undefined) &&
      (backup.partial || backup.complete || (backup.schemaVersion ?? 0) < 4)
    ) {
      const limit = Math.min(
        ...(cycle.unknownIntervals ?? []).filter((u) => u.endAtMs === null).map((u) => u.startAtMs),
        Math.max(
          cycle.wakeAtMs,
          ...(cycle.session?.segments ?? []).map((s) => s.endAtMs || s.startAtMs),
          Math.min(
            backup.capturedAtMs ?? cycle.wakeAtMs,
            cycle.reviewBoundary?.limitAtMs ?? cycle.wakeAtMs + DAY_MS,
          ),
        ),
      );
      map.set(cycle.id, {
        ...cycle,
        lifecycle: 'needs-review',
        unknownIntervals: [
          ...(cycle.unknownIntervals ?? []).filter((u) => u.endAtMs !== null),
          {
            id: `${cycle.id}:not-resumed`,
            cycleId: cycle.id,
            startAtMs: limit,
            endAtMs: null,
            reason: 'migration-gap',
          },
        ],
      });
    } else map.set(cycle.id, cycle);
  }
  const cycles = [...map.values()].sort((a, b) => b.wakeAtMs - a.wakeAtMs);
  return {
    ...current,
    settings: {
      ...current.settings,
      categories: completeCategories(
        categories,
        cycles.flatMap((c) => c.session?.segments ?? []),
      ),
    },
    cycles,
    ...(backup.unknownIntervals
      ? {
          unknownIntervals:
            mode === 'overwrite'
              ? backup.unknownIntervals
              : [
                  ...new Map(
                    [...(current.unknownIntervals ?? []), ...backup.unknownIntervals].map((u) => [
                      u.id,
                      u,
                    ]),
                  ).values(),
                ],
        }
      : {}),
    ...(backup.dayResolutions
      ? {
          dayResolutions:
            mode === 'overwrite'
              ? backup.dayResolutions
              : [
                  ...new Map(
                    [...(current.dayResolutions ?? []), ...backup.dayResolutions].map((d) => [
                      d.dateKey,
                      d,
                    ]),
                  ).values(),
                ],
        }
      : {}),
  };
}

export interface RestoreIntent {
  historyMode: RestoreMode;
  currentMode: 'keep-local' | 'no-resume' | 'resume-backup';
}
export interface ResumeChoice {
  cycleId: string;
  confirmGapAwake: boolean;
  /** Choose backup facts over conflicting local facts, retaining the local checkpoint. */
  localConflict?: 'backup';
  /** Explicitly confirmed end of recorded facts when capture time is unavailable. */
  knownThroughMs?: number;
  /** Resolve additional overlapping historic cycles explicitly in favor of incoming data. */
  discardConflictingCycleIds?: string[];
}
export interface RestorePlan {
  before: AppData;
  /** Includes freshest native facts, even if not mirrored before preview. */
  checkpoint?: AppData;
  candidate: AppData;
  expectedRevision?: number;
  nativeCandidate?: LiveState;
  quickConfirmation: boolean;
  asOfMs: number;
}

export function previewRestore(
  current: AppData,
  live: LiveState | null,
  backup: RestoreBackup,
  intent: RestoreIntent,
  resolutions: CategoryResolutions,
  asOfMs: number,
  choice?: ResumeChoice,
): RestorePlan {
  const active = live && live.status !== 'idle' ? live.cycleId : undefined;
  if (backup.partial && intent.currentMode !== 'keep-local')
    throw new Error('局部文件不可接续或替换本机周期');
  const before = current;
  const freshest = live && active ? applyLiveState(current, live, asOfMs) : current;
  const candidate = buildRestoredData(freshest, backup, intent.historyMode, resolutions, active);
  const plan: RestorePlan = {
    before,
    checkpoint: freshest,
    candidate,
    expectedRevision: live?.revision,
    quickConfirmation: false,
    asOfMs,
  };
  if (intent.currentMode === 'keep-local') return plan;
  if (!live || live.revision === undefined) throw new Error('无法读取原生计时版本');
  if (active && intent.currentMode === 'no-resume') {
    const local = freshest.cycles.find((c) => c.id === active)!;
    // Retain local factual history as a non-running candidate, without asserting sleep.
    const boundary = Math.min(
      asOfMs,
      local.reviewBoundary?.blockedAtMs ?? asOfMs,
      ...(local.unknownIntervals ?? []).filter((u) => u.endAtMs === null).map((u) => u.startAtMs),
    );
    const retained: Cycle = {
      ...local,
      lifecycle: 'needs-review',
      unknownIntervals: [
        ...(local.unknownIntervals ?? []).filter((u) => u.endAtMs !== null),
        {
          id: `${local.id}:not-resumed`,
          cycleId: local.id,
          startAtMs: boundary,
          endAtMs: null,
          reason: 'migration-gap',
        },
      ],
    };
    return {
      ...plan,
      candidate: {
        ...candidate,
        cycles: candidate.cycles.map((c) => (c.id === active ? retained : c)),
      },
      nativeCandidate: {
        ...live,
        cycleId: '',
        sleepAtMs: 0,
        wakeAtMs: 0,
        targetAtMs: 0,
        status: 'idle',
        sessionId: '',
        sessionStartedAtMs: 0,
        segments: [],
        unknownIntervals: [],
        reviewBoundary: undefined,
        lifecycle: 'active',
      },
    };
  }
  if (active && choice?.localConflict !== 'backup')
    throw new Error('本机还有未结束周期，请明确确认使用备份事实替换');
  if (intent.currentMode === 'no-resume') return plan;
  if (!choice) throw new Error('请选择并确认备份周期');
  const source = backup.cycles.find((c) => c.id === choice.cycleId && c.closedAtMs === null);
  if (!source?.session || (backup.complete && backup.timerState?.cycleId !== source.id))
    throw new Error('备份没有可接续的周期');
  const matching = current.cycles.find((c) => c.id === source.id);
  if (
    matching &&
    choice.localConflict !== 'backup' &&
    !(
      matching.lifecycle === 'needs-review' &&
      matching.unknownIntervals?.some((u) => u.id === `${source.id}:not-resumed`) &&
      JSON.stringify(matching.session) === JSON.stringify(source.session)
    )
  )
    throw new Error('本机有同 ID 周期，不能拼接不同设备记录');
  // A local active cycle overlaps the incoming cycle's observation horizon.
  // Explicit backup selection replaces the conflicting whole cycle, not its
  // segments; the immutable checkpoint preserves the original local facts.
  const localActive = freshest.cycles.find((c) => c.id === active);
  const retainedLocal =
    localActive &&
    localActive.id !== source.id &&
    localActive.wakeAtMs < source.sleepAtMs &&
    (localActive.closedAtMs ?? asOfMs) <= source.sleepAtMs &&
    (localActive.session?.segments ?? []).every((s) => (s.endAtMs || asOfMs) <= source.sleepAtMs)
      ? closeForNextSleep(localActive, source.sleepAtMs, asOfMs)
      : undefined;
  // Conflicting historic records may be present only in the local checkpoint
  // when overwrite is selected; require the same explicit decision either way.
  const overlapPool = [
    ...freshest.cycles,
    ...candidate.cycles.filter((c) => !freshest.cycles.some((local) => local.id === c.id)),
  ];
  const otherConflicts = overlapPool.filter(
    (c) =>
      c.id !== source.id &&
      c.id !== active &&
      c.sleepAtMs < asOfMs &&
      (c.closedAtMs ?? asOfMs) > source.sleepAtMs,
  );
  if (otherConflicts.some((c) => !choice.discardConflictingCycleIds?.includes(c.id)))
    throw new Error(
      `其他周期与备份时间相交，请先确认：${otherConflicts.map((c) => c.id).join('、')}`,
    );
  const selectedHistory = {
    ...candidate,
    cycles: [
      ...candidate.cycles.filter(
        (c) =>
          c.id !== source.id &&
          c.id !== active &&
          !otherConflicts.some((other) => other.id === c.id),
      ),
      ...(retainedLocal ? [retainedLocal] : []),
      source,
    ],
  };
  const captured = backup.capturedAtMs;
  const lastFact = Math.max(
    source.wakeAtMs,
    ...source.session.segments.map((s) => s.endAtMs || s.startAtMs),
  );
  if (lastFact > asOfMs) throw new Error('备份含未来事实，请校时后重试');
  const clockUncertain = Boolean(
    backup.timerState?.clockAnomaly ||
    (captured !== undefined && (captured > asOfMs || captured < lastFact)),
  );
  if (
    choice.knownThroughMs !== undefined &&
    (!Number.isSafeInteger(choice.knownThroughMs) ||
      choice.knownThroughMs < lastFact ||
      choice.knownThroughMs > asOfMs)
  )
    throw new Error('人工确认边界不合法');
  const knownUntil = choice.knownThroughMs ?? (clockUncertain ? lastFact : (captured ?? lastFact));
  const limit = source.reviewBoundary?.limitAtMs ?? source.wakeAtMs + DAY_MS;
  const gap = asOfMs - knownUntil;
  const quick = Boolean(
    backup.complete &&
    choice.knownThroughMs === undefined &&
    backup.timerState?.status === 'running' &&
    !clockUncertain &&
    backup.timerState.lifecycle !== 'needs-review' &&
    asOfMs < limit &&
    gap >= 0 &&
    gap <= 300_000 &&
    !source.session.segments.some((s) => s.endAtMs === 0 && s.category === 'sleep'),
  );
  if (choice.confirmGapAwake && !quick)
    throw new Error('此空档须保留待确认或完整补录，不能快捷确认');
  const needsReview =
    asOfMs >= limit ||
    clockUncertain ||
    source.lifecycle === 'needs-review' ||
    source.session.segments.some((s) => s.endAtMs === 0 && s.category === 'sleep');
  const unknown: UnconfirmedInterval[] = [...(source.unknownIntervals ?? [])]
    .map((u) => ({ ...u, endAtMs: u.endAtMs ?? knownUntil }))
    .filter((u) => u.endAtMs > u.startAtMs);
  const boundary = Math.max(
    lastFact,
    Math.min(
      knownUntil,
      limit,
      ...(source.unknownIntervals ?? []).filter((u) => u.endAtMs === null).map((u) => u.startAtMs),
    ),
  );
  const segments: Segment[] = source.session.segments
    .map((s) => (s.endAtMs ? { ...s } : { ...s, endAtMs: Math.max(s.startAtMs, boundary) }))
    .filter((s) => s.endAtMs > s.startAtMs);
  const migrationStart = Math.max(boundary, ...unknown.map((u) => u.endAtMs ?? boundary));
  if ((migrationStart < asOfMs || needsReview) && !choice.confirmGapAwake)
    unknown.push({
      id: `${source.id}:migration:${migrationStart}`,
      cycleId: source.id,
      startAtMs: migrationStart,
      endAtMs: needsReview ? null : asOfMs,
      reason: clockUncertain ? 'clock-uncertain' : 'migration-gap',
    });
  if (choice.confirmGapAwake && boundary < asOfMs)
    segments.push({
      id: `${source.id}:confirmed:${boundary}`,
      seq: segments.length + 1,
      startAtMs: boundary,
      endAtMs: asOfMs,
      note: '',
      category: 'unclassified',
      source: 'app',
      origin: 'explicit',
      confirmation: 'confirmed',
    });
  if (!needsReview)
    segments.push({
      id: `${source.id}:resume:${asOfMs}`,
      seq: segments.length + 1,
      startAtMs: asOfMs,
      endAtMs: 0,
      source: 'app',
      category: 'unclassified',
      note: '',
      origin: 'inferred',
      confirmation: 'inferred',
    });
  segments.forEach((s, index) => {
    s.seq = index + 1;
  });
  const nativeCandidate: LiveState = {
    cycleId: source.id,
    sleepAtMs: source.sleepAtMs,
    wakeAtMs: source.wakeAtMs,
    targetAtMs: source.targetAtMs,
    status: needsReview ? 'ended' : 'running',
    sessionId: source.session.id,
    sessionStartedAtMs: asOfMs,
    notificationsEnabled: live.notificationsEnabled,
    clockAnomaly: false,
    segments,
    lifecycle: needsReview ? 'needs-review' : 'active',
    unknownIntervals: unknown,
    reviewBoundary: {
      limitAtMs: limit,
      ...(needsReview
        ? {
            blockedAtMs: migrationStart,
            ...(source.reviewBoundary?.blockedDuringNap ||
            source.session.segments.some((s) => s.endAtMs === 0 && s.category === 'sleep')
              ? { blockedDuringNap: true }
              : {}),
          }
        : {}),
      confirmations: [
        ...(source.reviewBoundary?.confirmations ?? []),
        ...(choice.confirmGapAwake && boundary < asOfMs
          ? [{ startAtMs: boundary, endAtMs: asOfMs, resumeAtMs: asOfMs }]
          : []),
      ],
    },
  };
  return {
    ...plan,
    quickConfirmation: quick,
    nativeCandidate,
    candidate: applyLiveState(
      selectedHistory,
      { ...nativeCandidate, revision: live.revision },
      asOfMs,
    ),
  };
}
