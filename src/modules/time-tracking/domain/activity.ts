import type { Cycle, Segment, UnconfirmedInterval } from './model';
import { effectiveFacts, numbered } from './reconstruction';
import { DAY_MS, formatDate } from './time';
import { matchesSnapshot, snapshotOf } from './splitSegments';
import type { TimeSpan } from './attribution';
import type { SegmentPatch } from './segments';
import { closeForNextSleep } from './cycles';

export type ActivityInput = TimeSpan & SegmentPatch;
export interface ActivityHistory {
  cycles: Cycle[];
  activities?: Segment[];
  unknownIntervals?: UnconfirmedInterval[];
}
const order = (a: { startAtMs: number }, b: { startAtMs: number }) => a.startAtMs - b.startAtMs;
const intersects = (a: TimeSpan, b: TimeSpan) => a.startAtMs < b.endAtMs && a.endAtMs > b.startAtMs;
const stamp = (ms: number) =>
  `${formatDate(ms)} ${new Date(ms).toTimeString().slice(0, 8)}${ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : ''}`;
export function overlapMessage(a: TimeSpan, b: TimeSpan, label: string) {
  return `与${label}重叠：${stamp(Math.max(a.startAtMs, b.startAtMs))} – ${stamp(Math.min(a.endAtMs, b.endAtMs))}。请调整时间。`;
}

/** Subtract only the entered time. Keep IDs on the first surviving piece, including an open remainder. */
export function subtractUnknown(
  ranges: UnconfirmedInterval[],
  span: TimeSpan,
): UnconfirmedInterval[] {
  return ranges.flatMap((u) => {
    const end = u.endAtMs ?? Infinity;
    if (end <= span.startAtMs || u.startAtMs >= span.endAtMs) return [u];
    const left = u.startAtMs < span.startAtMs;
    return [
      ...(left ? [{ ...u, endAtMs: span.startAtMs }] : []),
      ...(end > span.endAtMs
        ? [
            {
              ...u,
              id: !left
                ? u.id
                : u.cycleId === null
                  ? `${u.id}:split:${span.endAtMs}`
                  : crypto.randomUUID(),
              startAtMs: span.endAtMs,
            },
          ]
        : []),
    ];
  });
}
// Global gaps cover only time with no owner. A cycle owns main sleep and its
// waking window, including pauses already represented on the cycle itself.
export function reconcileGlobalUnknown<T extends ActivityHistory>(data: T): T {
  if (!data.unknownIntervals?.length) return data;
  let remaining = data.unknownIntervals;
  for (const c of data.cycles) {
    remaining = subtractUnknown(remaining, {
      startAtMs: c.sleepAtMs,
      endAtMs: c.closedAtMs ?? Infinity,
    });
    if (!remaining.length) break;
  }
  for (const activity of data.activities ?? []) {
    if (!remaining.length) break;
    remaining = subtractUnknown(remaining, activity);
  }
  return { ...data, unknownIntervals: remaining };
}

function release(ranges: UnconfirmedInterval[], s: Segment, cycleId: string | null) {
  const joined: UnconfirmedInterval[] = [];
  const extra: UnconfirmedInterval = {
    id: crypto.randomUUID(),
    cycleId,
    startAtMs: s.startAtMs,
    endAtMs: s.endAtMs,
    reason: 'missed-recording',
  };
  for (const u of [...ranges, extra].sort(order)) {
    const prev = joined.at(-1);
    if (
      prev &&
      prev.endAtMs === u.startAtMs &&
      (prev.reason === u.reason || u === extra || prev.id === extra.id)
    ) {
      joined[joined.length - 1] = {
        ...(prev.id === extra.id ? u : prev),
        startAtMs: prev.startAtMs,
        endAtMs: u.endAtMs,
      };
    } else joined.push(u);
  }
  return joined;
}

/** A detached imported stopwatch ends at its observed boundary, not at the viewer's clock. */
export function observedCycle(c: Cycle, now: number): Cycle {
  if (c.closedAtMs !== null) return c;
  const facts = effectiveFacts(c, now);
  // A detached stopwatch opened at capture has identity but no elapsed time.
  // Keep its metadata off the measured timeline until an explicit restart.
  const intent = c.session?.segments.find(
    (s) =>
      !s.endAtMs &&
      c.unknownIntervals?.some((u) => u.endAtMs === null && u.startAtMs === s.startAtMs),
  );
  const unknown = facts.unknown;
  const segments = facts.segments.filter((s) => s !== intent);
  if (c.session?.status === 'ended' && !unknown.some((u) => u.endAtMs === null)) {
    const last = Math.max(
      c.wakeAtMs,
      ...segments.map((s) => s.endAtMs || s.startAtMs),
      ...unknown.map((u) => u.endAtMs ?? now),
    );
    if (last <= now)
      unknown.push({
        id: `${c.id}:pause:${last}`,
        cycleId: c.id,
        startAtMs: last,
        endAtMs: null,
        reason: 'missed-recording',
      });
  }
  return {
    ...c,
    ...(intent ? { detachedIntent: intent } : {}),
    unknownIntervals: unknown,
    session: c.session
      ? { ...c.session, segments, status: segments.some((s) => !s.endAtMs) ? 'running' : 'ended' }
      : null,
  };
}

function replaceTimeline(
  c: Cycle,
  segments: Segment[],
  unknownIntervals: UnconfirmedInterval[],
  now: number,
): Cycle {
  const tail = unknownIntervals.find((u) => u.endAtMs === null);
  return {
    ...c,
    updatedAtMs: now,
    unknownIntervals,
    ...(tail && c.lifecycle === 'needs-review' && c.reviewBoundary
      ? { reviewBoundary: { ...c.reviewBoundary, blockedAtMs: tail.startAtMs } }
      : {}),
    session: {
      id: c.session?.id ?? `${c.id}:session`,
      startedAtMs: c.session?.startedAtMs ?? c.wakeAtMs,
      status: c.session?.status ?? 'ended',
      segments: numbered(segments.sort(order)),
    },
  };
}

export function changeActivity<T extends ActivityHistory>(
  data: T,
  input: ActivityInput | null,
  expected: Segment | undefined,
  now: number,
): T {
  let cycles = [...data.cycles],
    activities = [...(data.activities ?? [])],
    unknown = data.unknownIntervals ?? [];
  const replace = (next: Cycle) => {
    cycles = cycles.map((c) => (c.id === next.id ? next : c));
  };
  if (expected) {
    const owners = cycles.filter((c) => c.session?.segments.some((s) => s.id === expected.id));
    const owner = owners[0] && observedCycle(owners[0], now);
    const list = owner?.session?.segments ?? activities;
    const s = list.find((s) => s.id === expected.id);
    if (
      owners.length > 1 ||
      !s?.backfilled ||
      !s.endAtMs ||
      !matchesSnapshot(s, snapshotOf(expected))
    )
      throw Error('这段活动已变化，请重新打开');
    if (owner)
      replace(
        replaceTimeline(
          owner,
          list.filter((a) => a !== s),
          release(owner.unknownIntervals ?? [], s, owner.id),
          now,
        ),
      );
    else {
      activities = list.filter((a) => a !== s);
      unknown = release(unknown, s, null);
    }
  }
  if (input) {
    if (
      !Number.isSafeInteger(input.startAtMs) ||
      !Number.isSafeInteger(input.endAtMs) ||
      input.startAtMs <= 0 ||
      input.endAtMs <= input.startAtMs
    )
      throw Error('结束时间要晚于开始时间');
    if (input.endAtMs > now) throw Error('不能补记未来的活动');
    if (input.category === 'sleep' || typeof input.note !== 'string')
      throw Error('请用补录睡眠记录主睡眠或补觉');
    const s: Segment = {
      id: expected?.id ?? crypto.randomUUID(),
      seq: 1,
      source: 'app',
      origin: 'explicit',
      confirmation: 'confirmed',
      backfilled: true,
      ...(expected?.splitFromId ? { splitFromId: expected.splitFromId } : {}),
      ...input,
    };
    let owner: Cycle | undefined;
    for (const cycle of cycles) {
      if (cycle.sleepAtMs >= input.endAtMs || (cycle.closedAtMs ?? Infinity) <= input.startAtMs)
        continue;
      const sleep = { startAtMs: cycle.sleepAtMs, endAtMs: cycle.wakeAtMs };
      if (intersects(input, sleep)) throw Error(overlapMessage(input, sleep, '主睡眠'));
      if (
        owner ||
        cycle.wakeAtMs > input.startAtMs ||
        (cycle.closedAtMs ?? Infinity) < input.endAtMs
      )
        throw Error(`活动跨越作息边界 ${stamp(cycle.closedAtMs ?? cycle.wakeAtMs)}，请分段补记`);
      owner = observedCycle(cycle, now);
      for (const a of owner.session?.segments ?? []) {
        const span = { ...a, endAtMs: a.endAtMs || now };
        if (intersects(input, span))
          throw Error(overlapMessage(input, span, a.category === 'sleep' ? '补觉' : '已有活动'));
      }
      for (const fact of owner.reviewBoundary?.confirmations ?? [])
        if (intersects(input, fact)) throw Error(overlapMessage(input, fact, '已确认的清醒时间'));
    }
    for (const a of activities)
      if (intersects(input, a)) throw Error(overlapMessage(input, a, '已有活动'));
    if (owner)
      replace(
        replaceTimeline(
          owner,
          [...(owner.session?.segments ?? []), s],
          subtractUnknown(owner.unknownIntervals ?? [], s),
          now,
        ),
      );
    else activities = numbered([...activities, s].sort(order));
    unknown = subtractUnknown(unknown, s);
  }
  return {
    ...data,
    cycles,
    ...(data.activities || activities.length ? { activities } : {}),
    ...(data.unknownIntervals || unknown.length ? { unknownIntervals: unknown } : {}),
  };
}

/** Rehome standalone facts when a real main sleep establishes their owner. */
export function assignActivities<T extends ActivityHistory>(data: T, now: number): T {
  if (!data.activities?.length) return data;
  let result = { ...data, activities: [] as Segment[] };
  for (const s of data.activities) {
    if (
      !data.cycles.some((c) => c.sleepAtMs < s.endAtMs && (c.closedAtMs ?? Infinity) > s.startAtMs)
    ) {
      result.activities.push(s);
      continue;
    }
    result = changeActivity(
      result,
      { ...s, category: s.category ?? 'unclassified' },
      undefined,
      now,
    );
  }
  return result;
}

/** A later main sleep is a factual end for an older detached unknown tail.
 * Never trim an independent fact just because another cycle sorts later. */
export function boundDetached(cycles: Cycle[], now: number, activeId?: string) {
  const ordered = [...cycles].sort((a, b) => b.wakeAtMs - a.wakeAtMs);
  return ordered.map((c, i) => {
    if (!i || c.closedAtMs !== null || c.id === activeId || c.lifecycle !== 'needs-review')
      return c;
    const stop = ordered[i - 1].sleepAtMs;
    const observed = observedCycle(c, now);
    if (
      c.wakeAtMs >= stop ||
      observed.session?.segments.some((s) => !s.endAtMs || s.endAtMs > stop) ||
      c.reviewBoundary?.confirmations.some((f) => f.endAtMs > stop)
    )
      return c;
    return closeForNextSleep(observed, stop, now);
  });
}
export const LIMIT_REACHED = '已到安全记录上限';
export function resumeProblem(c: Cycle, now: number) {
  if (
    c.unknownIntervals?.some((u) => (u.endAtMs ?? u.startAtMs) > now) ||
    c.session?.segments.some((s) => (s.endAtMs || s.startAtMs) > now)
  )
    return '记录含未来时间，请核对系统时间';
  if (c.flags.includes('history_only')) return '局部资料仅用于历史，不能接续计时';
  if (
    c.closedAtMs !== null ||
    c.lifecycle === 'closed' ||
    c.wakeAtMs > now ||
    c.sleepAtMs >= c.wakeAtMs
  )
    return '没有可接续的起床记录';
  if (
    c.reviewBoundary?.blockedDuringNap ||
    c.detachedIntent?.category === 'sleep' ||
    c.session?.segments.some((s) => !s.endAtMs && s.category === 'sleep')
  )
    return '上次补觉的结束时间待确认';
  if (c.unknownIntervals?.some((u) => u.reason === 'clock-uncertain' && u.endAtMs === null))
    return '计时时钟异常，请先核对记录';
  const limit = c.reviewBoundary?.limitAtMs ?? c.wakeAtMs + DAY_MS;
  if (now >= limit) return LIMIT_REACHED;
  return null;
}
export function reviewCycle(c: Cycle, now: number): Cycle {
  if (resumeProblem(c, now) !== LIMIT_REACHED) throw Error('该周期无需确认安全边界');
  const observed = observedCycle(c, now);
  const tail = observed.unknownIntervals?.find((u) => u.endAtMs === null);
  if (!tail || observed.session?.status === 'running') throw Error('请核对最近睡眠和活动边界');
  return {
    ...observed,
    lifecycle: 'needs-review',
    reviewBoundary: {
      limitAtMs: c.reviewBoundary?.limitAtMs ?? c.wakeAtMs + DAY_MS,
      blockedAtMs: tail.startAtMs,
      confirmations: c.reviewBoundary?.confirmations ?? [],
    },
  };
}
export function resumeCycle(c: Cycle, now: number): Cycle {
  const problem = resumeProblem(c, now);
  if (problem) throw Error(problem);
  const observed = observedCycle(c, now);
  const tail = observed.detachedIntent;
  const segments = observed.session?.segments ?? [];
  if (segments.some((s) => !s.endAtMs || s.endAtMs > now))
    throw Error('上次计时没有可信的结束时间，请核对历史记录');
  const unknown = (observed.unknownIntervals ?? [])
    .map((u) => ({ ...u, endAtMs: u.endAtMs ?? now }))
    .filter((u) => u.endAtMs > u.startAtMs);
  const last = Math.max(
    c.wakeAtMs,
    ...segments.map((s) => s.endAtMs),
    ...unknown.map((u) => u.endAtMs),
  );
  if (last < now)
    unknown.push({
      id: crypto.randomUUID(),
      cycleId: c.id,
      startAtMs: last,
      endAtMs: now,
      reason: 'missed-recording',
    });
  return {
    ...c,
    lifecycle: 'active',
    updatedAtMs: now,
    unknownIntervals: unknown,
    reviewBoundary: {
      limitAtMs: c.reviewBoundary?.limitAtMs ?? c.wakeAtMs + DAY_MS,
      confirmations: c.reviewBoundary?.confirmations ?? [],
    },
    session: {
      id: crypto.randomUUID(),
      startedAtMs: now,
      status: 'running',
      segments: numbered([
        ...segments,
        {
          id: crypto.randomUUID(),
          seq: 0,
          endAtMs: 0,
          category: 'unclassified',
          note: '',
          source: 'app',
          origin: 'inferred',
          confirmation: 'inferred',
          ...tail,
          startAtMs: now,
        },
      ]),
    },
  };
}
