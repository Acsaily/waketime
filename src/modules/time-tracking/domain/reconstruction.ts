import type { Cycle, Segment, SleepMetrics, UnconfirmedInterval } from './model';
import { categoryOf } from './segments';
import { normalizeAttribution, observedUnknown } from './attribution';
import { computeCycle, cycleIdFor, validateSleepInput, DAY_MS } from './time';
import { uniqueCycleId } from './cycleIds';

type RetainedPart = 'before' | 'after';

interface SegmentResolution {
  cycleId: string;
  segmentId: string;
  notePart?: RetainedPart;
}

export interface SleepBackfillInput {
  sleepAtMs: number;
  wakeAtMs: number;
  kind: 'main' | 'nap';
  metrics?: SleepMetrics;
  /** Legacy single-input acknowledgement; new callers should scope decisions to the cycle. */
  resolvedSegmentIds?: string[];
  segmentResolutions?: SegmentResolution[];
  /** Explicitly replace an old main sleep fully covered by the new main sleep. */
  resolvedMainCycleIds?: string[];
}

interface FactDetail {
  inputIndex: number;
  cycleId: string;
  segmentId?: string;
  startAtMs: number;
  endAtMs: number;
  note: string;
  category?: string;
  retainedParts: RetainedPart[];
  kind: 'segment' | 'main-sleep';
  resolvable: boolean;
}

export function effectiveFacts(cycle: Cycle, asOfMs: number) {
  const attribution = normalizeAttribution(cycle, cycle.unknownIntervals ?? [], asOfMs);
  // Keep each recorded unknown fact and reason. The union is only the
  // effective attribution projection; it is not a replacement for those IDs.
  const recorded = observedUnknown(cycle, cycle.unknownIntervals ?? [])
    .filter((u) => u.cycleId === cycle.id)
    .map((u) => ({
      ...u,
      startAtMs: Math.max(u.startAtMs, attribution.start),
      endAtMs:
        u.endAtMs === null && cycle.closedAtMs === null
          ? null
          : Math.min(u.endAtMs ?? attribution.end, attribution.end),
    }))
    .filter(
      (u) =>
        (u.endAtMs ?? attribution.end) > u.startAtMs ||
        (u.endAtMs === null && u.startAtMs === attribution.end),
    );
  const generated: UnconfirmedInterval[] = [];
  for (const span of attribution.unknownSpans) {
    let cursor = span.startAtMs;
    const add = (stop: number) => {
      if (stop <= cursor) return;
      generated.push({
        id: `${cycle.id}:reconstruction-unknown:${cursor}`,
        cycleId: cycle.id,
        startAtMs: cursor,
        endAtMs: stop === asOfMs && cycle.closedAtMs === null ? null : stop,
        reason: 'missed-recording',
      });
    };
    for (const u of [...recorded].sort((a, b) => a.startAtMs - b.startAtMs)) {
      if ((u.endAtMs ?? attribution.end) <= cursor || u.startAtMs >= span.endAtMs) continue;
      add(u.startAtMs);
      cursor = Math.max(cursor, u.endAtMs ?? attribution.end);
    }
    add(span.endAtMs);
  }
  const unknown = [...recorded, ...generated].sort((a, b) => a.startAtMs - b.startAtMs);
  // The unknown projection terminates an old open tail, not a closed recorded fact.
  const segments = (cycle.session?.segments ?? [])
    .map((s) => {
      if (s.endAtMs !== 0) return s;
      const firstUnknown = unknown.find((u) => (u.endAtMs ?? asOfMs) > s.startAtMs);
      return firstUnknown ? { ...s, endAtMs: Math.max(s.startAtMs, firstUnknown.startAtMs) } : s;
    })
    .filter((s) => s.endAtMs === 0 || s.endAtMs > s.startAtMs);
  return { cycle, segments, unknown };
}

export const numbered = (segments: Segment[]) => segments.map((s, i) => ({ ...s, seq: i + 1 }));

/** Two retained pieces of a time span. Keep the note on one side, not both. */
export function retainSegmentOutsideSleep(
  s: Segment,
  start: number,
  end: number,
  parts: RetainedPart[],
  notePart = parts[0],
) {
  const split = parts.length === 2;
  return {
    before: parts.includes('before')
      ? {
          ...s,
          endAtMs: Math.min(s.endAtMs || start, start),
          note: notePart === 'before' ? s.note : '',
        }
      : null,
    after: parts.includes('after')
      ? {
          ...s,
          id: split ? `${s.id}:split:${end}` : s.id,
          startAtMs: Math.max(s.startAtMs, end),
          ...(split ? { splitFromId: s.splitFromId ?? s.id } : {}),
          note: notePart === 'after' ? s.note : '',
        }
      : null,
  };
}

function needsResolution(s: Segment, cycleId: string) {
  if (categoryOf(s) === 'sleep' || s.confirmation === 'confirmed' || s.origin === 'explicit')
    return true;
  const syntheticWakeGap =
    s.id === `${cycleId}:wake-gap` &&
    s.source === 'app' &&
    categoryOf(s) === 'unclassified' &&
    s.note === '起床后未记录（补齐）';
  return !['inferred', 'system-gap'].includes(s.origin ?? 'legacy') && !syntheticWakeGap;
}

function availableParts(
  s: Segment,
  start: number,
  end: number,
  asOfMs: number,
  kind: SleepBackfillInput['kind'],
): RetainedPart[] {
  const parts: RetainedPart[] = [];
  if (s.startAtMs < start) parts.push('before');
  if ((s.endAtMs || asOfMs) > end || (kind === 'nap' && s.endAtMs === 0 && end === asOfMs))
    parts.push('after');
  return parts;
}

/** Pure deterministic preview; no writes, including on a partially resolved batch. */
export function planReconstruction(
  cycles: readonly Cycle[],
  inputs: readonly SleepBackfillInput[],
  asOfMs: number,
) {
  const original = [...cycles];
  let result = structuredClone(original);
  const conflicts: string[] = [];
  const conflictDetails: FactDetail[] = [];
  const noteChoices: FactDetail[] = [];
  const reservedCycles = original.map(({ id }) => ({ id }));
  const sorted = inputs
    .map((input, inputIndex) => ({ input, inputIndex }))
    .sort((a, b) => a.input.sleepAtMs - b.input.sleepAtMs);
  for (const [index, { input, inputIndex }] of sorted.entries()) {
    const { sleepAtMs: start, wakeAtMs: end } = input;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end <= start ||
      end > asOfMs ||
      (input.kind === 'main' && validateSleepInput(input, asOfMs)) ||
      (input.kind !== 'main' && input.kind !== 'nap') ||
      (index > 0 && sorted[index - 1].input.wakeAtMs > start)
    ) {
      conflicts.push('睡眠时间不合法或重叠');
      break;
    }
    const intersecting = result
      .filter(
        (c) => c.sleepAtMs < end && ((c.closedAtMs ?? asOfMs) > start || c.closedAtMs === null),
      )
      .sort((a, b) => a.sleepAtMs - b.sleepAtMs);
    const facts = intersecting.map((c) => effectiveFacts(c, asOfMs));
    const beforeParent = intersecting.find((c) => c.wakeAtMs <= start);
    const lastParent = intersecting.at(-1);
    if (
      input.kind === 'nap' &&
      (intersecting.length !== 1 || !beforeParent || (beforeParent.closedAtMs ?? asOfMs) < end)
    ) {
      conflicts.push('补觉必须完整位于一个已有周期的清醒范围内');
      break;
    }
    // Old main sleep cannot be silently replaced, nor can a surviving partial
    // main sleep be reinterpreted as awake/nap or assigned an invented wake time.
    for (const c of intersecting) {
      if (c.wakeAtMs <= start) continue;
      const resolvable = input.kind === 'main' && start <= c.sleepAtMs && c.wakeAtMs <= end;
      if (!resolvable || !input.resolvedMainCycleIds?.includes(c.id)) {
        conflicts.push(c.id);
        conflictDetails.push({
          inputIndex,
          cycleId: c.id,
          startAtMs: c.sleepAtMs,
          endAtMs: c.wakeAtMs,
          note: c.sleepMetrics.note ?? '',
          retainedParts: [],
          kind: 'main-sleep',
          resolvable,
        });
      }
    }
    for (const { cycle, segments } of facts) {
      for (const s of segments) {
        if (s.startAtMs >= end || (s.endAtMs || asOfMs) <= start) continue;
        const retainedParts = availableParts(s, start, end, asOfMs, input.kind);
        const resolution = input.segmentResolutions?.find(
          (r) => r.cycleId === cycle.id && r.segmentId === s.id,
        );
        const detail: FactDetail = {
          inputIndex,
          cycleId: cycle.id,
          segmentId: s.id,
          startAtMs: s.startAtMs,
          endAtMs: s.endAtMs || asOfMs,
          note: s.note,
          category: categoryOf(s),
          retainedParts,
          kind: 'segment',
          resolvable: true,
        };
        if (s.note && retainedParts.length === 2) noteChoices.push(detail);
        if (
          (needsResolution(s, cycle.id) &&
            !resolution &&
            !input.resolvedSegmentIds?.includes(s.id)) ||
          (resolution?.notePart && !retainedParts.includes(resolution.notePart))
        ) {
          conflicts.push(s.id);
          conflictDetails.push(detail);
        }
      }
    }
    if (conflicts.length) break;

    // Only the first and last affected cycles can have facts outside the new
    // sleep in a non-overlapping history. Ambiguous existing overlaps are not
    // automatically merged by this operation.
    if (
      intersecting.some((c, i) => i > 0 && (intersecting[i - 1].closedAtMs ?? asOfMs) > c.sleepAtMs)
    ) {
      conflicts.push('原周期相互重叠，请先解决原有周期边界');
      break;
    }
    const id =
      input.kind === 'main' ? uniqueCycleId(cycleIdFor(end), reservedCycles) : beforeParent!.id;
    if (input.kind === 'main') reservedCycles.push({ id });
    const before: Segment[] = [];
    const after: Segment[] = [];
    const previousUnknown: UnconfirmedInterval[] = [];
    const nextUnknown: UnconfirmedInterval[] = [];
    for (const { cycle, segments, unknown } of facts) {
      for (const s of segments) {
        const parts = availableParts(s, start, end, asOfMs, input.kind);
        const split = parts.length === 2;
        const notePart = split
          ? (input.segmentResolutions?.find((r) => r.cycleId === cycle.id && r.segmentId === s.id)
              ?.notePart ?? parts[0])
          : parts[0];
        const retained = retainSegmentOutsideSleep(s, start, end, parts, notePart);
        if (retained.before) before.push(retained.before);
        if (retained.after) after.push(retained.after);
      }
      for (const u of unknown) {
        if (u.startAtMs < start)
          previousUnknown.push({ ...u, endAtMs: Math.min(u.endAtMs ?? asOfMs, start) });
        if ((u.endAtMs ?? asOfMs) > end || (u.endAtMs === null && end === asOfMs))
          nextUnknown.push({
            ...u,
            id: u.startAtMs < start ? `${u.id}:split:${end}` : u.id,
            cycleId: id,
            startAtMs: Math.max(u.startAtMs, end),
          });
      }
    }
    if (input.kind === 'nap') {
      const parent = beforeParent!;
      const nap: Segment = {
        id: `${parent.id}:nap:${start}`,
        startAtMs: start,
        endAtMs: end,
        source: 'app',
        seq: 0,
        category: 'sleep',
        note: '',
        origin: 'explicit',
        confirmation: 'confirmed',
      };
      const openUnknown = nextUnknown.find((u) => u.endAtMs === null);
      result = result.map((c) =>
        c.id === parent.id
          ? {
              ...c,
              unknownIntervals: [...previousUnknown, ...nextUnknown],
              ...(openUnknown && c.reviewBoundary
                ? { reviewBoundary: { ...c.reviewBoundary, blockedAtMs: openUnknown.startAtMs } }
                : {}),
              session: {
                id: c.session?.id ?? `${id}:session`,
                status: c.session?.status ?? 'ended',
                startedAtMs: c.session?.startedAtMs ?? start,
                segments: numbered([...before, nap, ...after]),
              },
              updatedAtMs: asOfMs,
            }
          : c,
      );
    } else {
      const affectedIds = new Set(intersecting.map((c) => c.id));
      const nextExisting = result
        .filter((c) => !affectedIds.has(c.id) && c.sleepAtMs >= end)
        .sort((a, b) => a.sleepAtMs - b.sleepAtMs)[0];
      // If the new sleep ends inside an old waking period, inherit its factual
      // close; otherwise the new waking interval is unknown up to the next cycle.
      const hasRemainingParent =
        lastParent && (lastParent.closedAtMs === null || lastParent.closedAtMs >= end);
      const close = hasRemainingParent ? lastParent.closedAtMs : (nextExisting?.sleepAtMs ?? null);
      if (!hasRemainingParent && (close === null || close > end))
        nextUnknown.push({
          id: `${id}:backfill-unknown`,
          cycleId: id,
          startAtMs: end,
          endAtMs: close,
          reason: 'missed-recording',
        });
      if (close === null && !nextUnknown.some((u) => u.endAtMs === null)) {
        const last = Math.max(
          end,
          ...after.map((s) => s.endAtMs || asOfMs),
          ...nextUnknown.map((u) => u.endAtMs ?? asOfMs),
        );
        nextUnknown.push({
          id: `${id}:backfill-unknown`,
          cycleId: id,
          startAtMs: last,
          endAtMs: null,
          reason: 'missed-recording',
        });
      }
      result = result.flatMap((c) => {
        if (!affectedIds.has(c.id)) return [c];
        if (c.id !== beforeParent?.id) return [];
        return [
          {
            ...c,
            closedAtMs: start,
            lifecycle: 'closed' as const,
            unknownIntervals: previousUnknown,
            session: c.session
              ? { ...c.session, status: 'ended' as const, segments: numbered(before) }
              : null,
            updatedAtMs: asOfMs,
          },
        ];
      });
      result.push({
        id,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        sleepAtMs: start,
        wakeAtMs: end,
        ...computeCycle(input),
        source: 'backfill',
        sleepMetrics: input.metrics ?? { score: null, reportedTotalMs: null, note: null },
        screenshotPath: null,
        closedAtMs: close,
        lifecycle: close === null ? 'needs-review' : 'closed',
        ...(close === null
          ? {
              reviewBoundary: {
                limitAtMs: end + DAY_MS,
                blockedAtMs: nextUnknown.find((u) => u.endAtMs === null)?.startAtMs ?? asOfMs,
                confirmations: [],
              },
            }
          : {}),
        unknownIntervals: nextUnknown,
        session: {
          id: `${id}:session`,
          status: 'ended',
          startedAtMs: end,
          segments: numbered(after.map((s) => (s.endAtMs === 0 ? { ...s, endAtMs: asOfMs } : s))),
        },
        flags: [],
        createdAtMs: asOfMs,
        updatedAtMs: asOfMs,
      });
    }
  }
  return {
    cycles: conflicts.length ? original : result.sort((a, b) => a.wakeAtMs - b.wakeAtMs),
    conflicts,
    conflictDetails,
    noteChoices,
  };
}
