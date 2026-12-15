import {
  completeCategories,
  isFixedSystemCategory,
  type CategoryDefinition,
} from '../modules/classification/index';
import { parseDataText, type AppData } from './recordCodec';
import {
  DAY_MS,
  computeCycle,
  closeForNextSleep,
  reconcileGlobalUnknown,
  sanitizeCycle,
  validUnknownIntervals,
  uniqueCycleId,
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
  activities?: AppData['activities'];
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
    ...(parsed.activities ? { activities: parsed.activities } : {}),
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

// A previous partial fill may already have left :not-resumed on a closed piece.
// Android requires distinct IDs across segments and unknowns in the same cycle.
function detachedTailId(c: Cycle) {
  return (
    c.unknownIntervals?.find((u) => u.endAtMs === null)?.id ??
    uniqueCycleId(`${c.id}:not-resumed`, [
      ...(c.session?.segments ?? []),
      ...(c.unknownIntervals ?? []),
    ])
  );
}

/** 先在隔离对象中完成校验和冲突处理，调用方安全写盘后才发布。 */
export function buildRestoredData(
  current: AppData,
  backup: RestoreBackup,
  mode: RestoreMode,
  resolutions: CategoryResolutions = {},
  protectedCycleId?: string,
  sameId: 'local' | 'backup' = 'backup',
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
    if (
      cycle.id === protectedCycleId ||
      (mode === 'merge' && sameId === 'local' && map.has(cycle.id))
    )
      continue;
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
            cycle.session?.status === 'ended'
              ? Math.max(
                  cycle.wakeAtMs,
                  ...(cycle.unknownIntervals ?? []).map((u) => u.endAtMs ?? u.startAtMs),
                )
              : (backup.capturedAtMs ?? cycle.wakeAtMs),
            cycle.reviewBoundary?.limitAtMs ?? cycle.wakeAtMs + DAY_MS,
          ),
        ),
      );
      map.set(cycle.id, {
        ...cycle,
        ...(backup.partial ? { flags: [...new Set([...cycle.flags, 'history_only'])] } : {}),
        lifecycle: 'needs-review',
        unknownIntervals: [
          ...(cycle.unknownIntervals ?? []).filter((u) => u.endAtMs !== null),
          {
            id: detachedTailId(cycle),
            cycleId: cycle.id,
            startAtMs: limit,
            endAtMs: null,
            reason: backup.timerState?.clockAnomaly
              ? 'clock-uncertain'
              : (cycle.unknownIntervals?.find((u) => u.endAtMs === null)?.reason ??
                'migration-gap'),
          },
        ],
      });
    } else map.set(cycle.id, cycle);
  }
  const cycles = [...map.values()].sort((a, b) => b.wakeAtMs - a.wakeAtMs);
  const activities = [
    ...new Map(
      [...(backup.activities ?? []), ...(mode === 'merge' ? (current.activities ?? []) : [])].map(
        (s) => [s.id, s],
      ),
    ).values(),
  ].sort((a, b) => a.startAtMs - b.startAtMs);
  if (
    activities.some(
      (s, i) =>
        (i > 0 && activities[i - 1].endAtMs > s.startAtMs) ||
        cycles.some((c) => c.sleepAtMs < s.endAtMs && (c.closedAtMs ?? Infinity) > s.startAtMs),
    )
  )
    throw Error('独立活动与恢复记录重叠，请先核对时间');
  return reconcileGlobalUnknown({
    ...current,
    ...(activities.length || current.activities ? { activities } : {}),
    settings: {
      ...current.settings,
      categories: completeCategories(categories, [
        ...cycles.flatMap((c) => c.session?.segments ?? []),
        ...activities,
      ]),
    },
    cycles,
    ...(backup.unknownIntervals
      ? {
          unknownIntervals:
            mode === 'overwrite'
              ? backup.unknownIntervals
              : [
                  ...new Map(
                    // A local gap may already have been split by a correction. Replacing
                    // its retained first piece would recreate all the other pieces.
                    (sameId === 'local'
                      ? [...backup.unknownIntervals, ...(current.unknownIntervals ?? [])]
                      : [...(current.unknownIntervals ?? []), ...backup.unknownIntervals]
                    ).map((u) => [u.id, u]),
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
  });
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
  /** Explicit decisions tied to the original facts shown to the user. */
  factAdjustments?: MigrationCycleAdjustment[];
}
export type MigrationSegmentAdjustment =
  | { id: string; action: 'keep' | 'checkpoint' }
  | { id: string; action: 'correct'; startAtMs: number; endAtMs: number; note: string };
export interface MigrationCycleAdjustment {
  original: Cycle;
  sleepAtMs?: number;
  wakeAtMs?: number;
  /** Required for retaining a formerly active local cycle as history. */
  closedAtMs?: number;
  segments: MigrationSegmentAdjustment[];
  unknownIntervals?: { id: string; startAtMs: number; endAtMs: number }[];
}

/** Same conflict pool for preview and editor, including history omitted by overwrite. */
export function migrationConflictFacts(
  current: AppData,
  live: LiveState | null,
  backup: RestoreBackup,
  cycleId: string,
  asOfMs: number,
): { source: Cycle; conflicts: Cycle[] } | undefined {
  const source = backup.cycles.find((c) => c.id === cycleId && c.closedAtMs === null);
  if (!source) return undefined;
  const freshest = live && live.status !== 'idle' ? applyLiveState(current, live, asOfMs) : current;
  return {
    source,
    conflicts: [
      ...freshest.cycles,
      ...backup.cycles.filter((c) => !freshest.cycles.some((local) => local.id === c.id)),
    ].filter(
      (c) =>
        c.id !== cycleId && c.sleepAtMs < asOfMs && (c.closedAtMs ?? asOfMs) > source.sleepAtMs,
    ),
  };
}

function sameMigrationFacts(a: Cycle, b: Cycle): boolean {
  return JSON.stringify({ ...a, updatedAtMs: 0 }) === JSON.stringify({ ...b, updatedAtMs: 0 });
}

/** Fill only the edited cycle's unattributed spans with unknown, never with guessed awake time. */
function withMigrationUnknown(c: Cycle, horizon: number): Cycle {
  const spans = [
    ...(c.session?.segments ?? []).map((s) => ({
      startAtMs: s.startAtMs,
      endAtMs: s.endAtMs || horizon,
    })),
    ...(c.unknownIntervals ?? []).map((u) => ({
      startAtMs: u.startAtMs,
      endAtMs: u.endAtMs ?? horizon,
    })),
  ].sort((a, b) => a.startAtMs - b.startAtMs);
  const unknown = [...(c.unknownIntervals ?? [])];
  let cursor = c.wakeAtMs;
  for (const span of [...spans, { startAtMs: horizon, endAtMs: horizon }]) {
    if (span.startAtMs < cursor || span.endAtMs > horizon || span.endAtMs < span.startAtMs)
      throw new Error('修正后的段、睡眠或待确认时间相交或越界');
    if (span.startAtMs > cursor)
      unknown.push({
        id: `${c.id}:migration-edit:${cursor}`,
        cycleId: c.id,
        startAtMs: cursor,
        endAtMs: span.startAtMs,
        reason: 'migration-gap',
      });
    cursor = span.endAtMs;
  }
  return { ...c, unknownIntervals: unknown.sort((a, b) => a.startAtMs - b.startAtMs) };
}

function adjustMigrationCycle(
  c: Cycle,
  edit: MigrationCycleAdjustment,
  asOfMs: number,
  incoming: boolean,
  horizon: number,
): Cycle {
  if (!sameMigrationFacts(c, edit.original)) throw new Error('冲突原事实已变化，请重新核对');
  const sleepAtMs = edit.sleepAtMs ?? c.sleepAtMs;
  const wakeAtMs = edit.wakeAtMs ?? c.wakeAtMs;
  const closedAtMs = incoming ? null : (edit.closedAtMs ?? c.closedAtMs);
  if (
    [sleepAtMs, wakeAtMs, closedAtMs ?? horizon].some(
      (v) => !Number.isSafeInteger(v) || v <= 0 || v > asOfMs,
    ) ||
    sleepAtMs >= wakeAtMs ||
    wakeAtMs > (closedAtMs ?? horizon) ||
    (!incoming && closedAtMs === null) ||
    (incoming && edit.closedAtMs !== undefined)
  )
    throw new Error('修正后的主睡眠或周期结束时间不合法');
  const segments: Segment[] = [];
  const old = c.session?.segments ?? [];
  if (
    edit.segments.length !== old.length ||
    new Set(edit.segments.map((s) => s.id)).size !== old.length
  )
    throw new Error('请逐段明确保留、修正或移至检查点');
  for (const s of old) {
    const decision = edit.segments.find((d) => d.id === s.id);
    if (!decision || !['keep', 'correct', 'checkpoint'].includes(decision.action))
      throw new Error('请逐段明确保留、修正或移至检查点');
    if (decision.action === 'checkpoint') continue;
    const updated =
      decision.action === 'correct'
        ? { ...s, startAtMs: decision.startAtMs, endAtMs: decision.endAtMs, note: decision.note }
        : { ...s };
    if (
      !Number.isSafeInteger(updated.startAtMs) ||
      !Number.isSafeInteger(updated.endAtMs) ||
      updated.startAtMs < wakeAtMs ||
      updated.startAtMs > (closedAtMs ?? horizon) ||
      (updated.endAtMs === 0
        ? !incoming || s.endAtMs !== 0 || decision.action !== 'keep'
        : updated.endAtMs <= updated.startAtMs || updated.endAtMs > (closedAtMs ?? horizon)) ||
      typeof updated.note !== 'string'
    )
      throw new Error('修正后的段时间不合法；本机开放段须明确结束时间');
    segments.push(updated);
  }
  const originalUnknown = c.unknownIntervals ?? [];
  const unknown = originalUnknown.map((u) => {
    const corrected = edit.unknownIntervals?.find((v) => v.id === u.id);
    const endAtMs = corrected?.endAtMs ?? u.endAtMs;
    return { ...u, startAtMs: corrected?.startAtMs ?? u.startAtMs, endAtMs };
  });
  if (
    (edit.unknownIntervals ?? []).some((u) => !originalUnknown.some((v) => v.id === u.id)) ||
    !validUnknownIntervals(unknown) ||
    unknown.some((u) => u.startAtMs < wakeAtMs || (!incoming && u.endAtMs === null))
  )
    throw new Error('待确认时间修正不合法；本机开放待确认范围须明确结束');
  const boundary = c.reviewBoundary;
  if (
    boundary?.confirmations.some(
      (v) => v.startAtMs < wakeAtMs || v.endAtMs > (closedAtMs ?? horizon),
    )
  )
    throw new Error('修正时间与已确认边界冲突');
  const changedWake = wakeAtMs !== c.wakeAtMs;
  if (incoming && boundary && changedWake && boundary.limitAtMs <= wakeAtMs)
    throw new Error('新起床时间已超出原安全边界，请先核对周期');
  const result: Cycle = {
    ...c,
    sleepAtMs,
    wakeAtMs,
    ...computeCycle({ sleepAtMs, wakeAtMs }),
    closedAtMs,
    ...(!incoming ? { lifecycle: 'closed' as const } : {}),
    ...(boundary && changedWake
      ? {
          reviewBoundary: {
            ...boundary,
            limitAtMs: Math.min(
              boundary.limitAtMs,
              Math.max(
                wakeAtMs + DAY_MS,
                ...boundary.confirmations.map((v) => v.resumeAtMs + DAY_MS / 2),
              ),
            ),
          },
        }
      : {}),
    unknownIntervals: unknown,
    session: c.session
      ? {
          ...c.session,
          status: segments.some((s) => s.endAtMs === 0) ? 'running' : 'ended',
          startedAtMs: Math.max(c.session.startedAtMs, wakeAtMs),
          segments: segments
            .sort((a, b) => a.startAtMs - b.startAtMs)
            .map((s, i) => ({ ...s, seq: i + 1 })),
        }
      : null,
    updatedAtMs: asOfMs,
  };
  const adjusted = withMigrationUnknown(result, closedAtMs ?? horizon);
  return incoming ? adjusted : sanitizeCycle(adjusted);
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
  const candidate = buildRestoredData(
    freshest,
    backup,
    intent.historyMode,
    resolutions,
    active,
    'local',
  );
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
          id: detachedTailId(local),
          cycleId: local.id,
          startAtMs: boundary,
          endAtMs: null,
          reason:
            local.unknownIntervals?.find((u) => u.endAtMs === null)?.reason ?? 'migration-gap',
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
  if (
    active &&
    choice?.localConflict !== 'backup' &&
    !choice?.factAdjustments?.some((a) => a.original.id === active && active !== choice.cycleId)
  )
    throw new Error('本机还有未结束周期，请明确确认使用备份事实替换或逐段修正');
  if (intent.currentMode === 'no-resume') return plan;
  if (!choice) throw new Error('请选择并确认备份周期');
  const originalSource = backup.cycles.find(
    (c) => c.id === choice.cycleId && c.closedAtMs === null,
  );
  if (
    !originalSource?.session ||
    (backup.complete && backup.timerState?.cycleId !== originalSource.id)
  )
    throw new Error('备份没有可接续的周期');
  let source = { ...originalSource, session: originalSource.session };
  const matching = current.cycles.find((c) => c.id === source.id);
  if (
    matching &&
    choice.localConflict !== 'backup' &&
    !(
      matching.lifecycle === 'needs-review' &&
      matching.unknownIntervals?.some(
        (u) => u.endAtMs === null && u.id === `${source.id}:not-resumed`,
      ) &&
      JSON.stringify(matching.session) === JSON.stringify(source.session)
    )
  )
    throw new Error('本机有同 ID 周期，不能拼接不同设备记录');
  const sourceEdited = choice.factAdjustments?.find((a) => a.original.id === choice.cycleId);
  const facts = migrationConflictFacts(current, live, backup, choice.cycleId, asOfMs)!;
  const permitted = new Map([facts.source, ...facts.conflicts].map((c) => [c.id, c]));
  const adjustments = new Map<string, Cycle>();
  if (choice.factAdjustments?.length) {
    if (
      active &&
      active !== source.id &&
      facts.conflicts.some((c) => c.id === active) &&
      !choice.factAdjustments.some((a) => a.original.id === active) &&
      !choice.discardConflictingCycleIds?.includes(active)
    )
      throw new Error('请明确选择本机相交周期的整周期处置或逐段修正');
    if (
      !facts.conflicts.length ||
      (matching &&
        sourceEdited &&
        choice.localConflict !== 'backup' &&
        !sameMigrationFacts(matching, source))
    )
      throw new Error('同 ID 周期不能拼接；逐段修正仅用于异 ID 相交周期');
    for (const edit of choice.factAdjustments) {
      const original = permitted.get(edit.original.id);
      if (
        !original ||
        adjustments.has(original.id) ||
        choice.discardConflictingCycleIds?.includes(original.id)
      )
        throw new Error('逐段修正对象不合法或重复选择');
      const incoming = original.id === source.id;
      const last = Math.max(
        original.wakeAtMs,
        ...(original.session?.segments ?? []).map((s) => s.endAtMs || s.startAtMs),
      );
      const trustedCapture =
        !backup.timerState?.clockAnomaly &&
        backup.capturedAtMs !== undefined &&
        backup.capturedAtMs >= last &&
        backup.capturedAtMs <= asOfMs
          ? backup.capturedAtMs
          : last;
      const observation = Math.max(
        last,
        Math.min(
          choice.knownThroughMs ?? trustedCapture,
          asOfMs,
          original.reviewBoundary?.limitAtMs ?? original.wakeAtMs + DAY_MS,
          ...(original.unknownIntervals ?? [])
            .filter((u) => u.endAtMs === null)
            .map((u) => u.startAtMs),
        ),
      );
      const adjusted = adjustMigrationCycle(
        original,
        edit,
        asOfMs,
        incoming,
        incoming ? observation : asOfMs,
      );
      adjustments.set(original.id, adjusted);
    }
    if (sourceEdited) {
      const adjusted = adjustments.get(source.id)!;
      source = { ...adjusted, session: adjusted.session! };
    }
  }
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
      ((c.closedAtMs ?? asOfMs) > source.sleepAtMs ||
        facts.conflicts.some((original) => original.id === c.id)),
  );
  if (
    otherConflicts.some(
      (c) => !choice.discardConflictingCycleIds?.includes(c.id) && !adjustments.has(c.id),
    )
  )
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
          !adjustments.has(c.id) &&
          !otherConflicts.some((other) => other.id === c.id),
      ),
      ...(retainedLocal && !adjustments.has(retainedLocal.id) ? [retainedLocal] : []),
      ...[...adjustments.values()].filter((c) => c.id !== source.id),
      source,
    ],
  };
  if (adjustments.size) {
    // Compare entire occupied cycle horizons, including inferred pauses and unknowns.
    // Do not allow a correction to overlap another retained record, even outside the original pool.
    const editedIds = new Set([...adjustments.keys(), source.id]);
    const cycleList = selectedHistory.cycles;
    for (let i = 0; i < cycleList.length; i++) {
      const a = cycleList[i];
      for (const b of cycleList.slice(i + 1)) {
        if (
          (editedIds.has(a.id) || editedIds.has(b.id)) &&
          a.sleepAtMs < (b.closedAtMs ?? asOfMs) &&
          b.sleepAtMs < (a.closedAtMs ?? asOfMs)
        )
          throw new Error(`修正后的周期仍有时间相交：${a.id}、${b.id}`);
      }
    }
  }
  const captured = backup.capturedAtMs;
  const lastFact = Math.max(
    source.wakeAtMs,
    originalSource.wakeAtMs,
    ...source.session.segments.map((s) => s.endAtMs || s.startAtMs),
    ...originalSource.session.segments.map((s) => s.endAtMs || s.startAtMs),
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
  const knownUntil =
    choice.knownThroughMs ??
    (clockUncertain || source.session.status === 'ended' ? lastFact : (captured ?? lastFact));
  const limit = source.reviewBoundary?.limitAtMs ?? source.wakeAtMs + DAY_MS;
  const gap = asOfMs - knownUntil;
  const quick = Boolean(
    backup.complete &&
    adjustments.size === 0 &&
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
  const capturedTail = source.session.segments.find(
    (s) => s.endAtMs === 0 && s.startAtMs === boundary,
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
      ...(capturedTail ? { ...capturedTail, startAtMs: asOfMs } : {}),
    });
  segments.forEach((s, index) => {
    s.seq = index + 1;
  });
  // After portable reconstruction, revalidate the edited source's actual final
  // timeline (including the new gap and the newly opened local segment).
  const finalUnknown = sourceEdited
    ? withMigrationUnknown(
        { ...source, session: { ...source.session, segments }, unknownIntervals: unknown },
        asOfMs,
      ).unknownIntervals!
    : unknown;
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
    unknownIntervals: finalUnknown,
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
