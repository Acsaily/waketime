import type { Cycle, Segment, SleepMetrics, UnconfirmedInterval } from './model';
import { categoryOf } from './segments';
import { normalizeAttribution } from './attribution';
import { computeCycle, cycleIdFor, validateSleepInput } from './time';
import { uniqueCycleId } from './cycleIds';

export interface SleepBackfillInput {
  sleepAtMs: number;
  wakeAtMs: number;
  kind: 'main' | 'nap';
  metrics?: SleepMetrics;
  /** Explicitly allow cutting this specific fact in favor of supplied sleep. */
  resolvedSegmentIds?: string[];
}

/** Pure deterministic preview. Explicit facts are conflicts, even without a note. */
export function planReconstruction(
  cycles: readonly Cycle[],
  inputs: readonly SleepBackfillInput[],
  asOfMs: number,
) {
  const original = [...cycles];
  let result = structuredClone(original);
  const conflicts: string[] = [];
  const sorted = [...inputs].sort((a, b) => a.sleepAtMs - b.sleepAtMs);
  for (const [index, input] of sorted.entries()) {
    const { sleepAtMs: start, wakeAtMs: end } = input;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end <= start ||
      end > asOfMs ||
      (input.kind === 'main' && validateSleepInput(input, asOfMs)) ||
      (index > 0 && sorted[index - 1].wakeAtMs > start)
    ) {
      conflicts.push('睡眠时间不合法或重叠');
      break;
    }
    const intersecting = result.filter(
      (c) => c.sleepAtMs < end && (c.closedAtMs ?? asOfMs) > start,
    );
    if (intersecting.some((c) => c.sleepAtMs < end && c.wakeAtMs > start)) {
      conflicts.push(...intersecting.filter((c) => c.wakeAtMs > start).map((c) => c.id));
      break;
    }
    if (intersecting.length > 1 || (input.kind === 'nap' && intersecting.length !== 1)) {
      conflicts.push('跨多个周期的睡眠需要逐项解决');
      break;
    }
    const parent = intersecting[0];
    const effectiveUnknown = parent
      ? normalizeAttribution(parent, parent.unknownIntervals ?? [], asOfMs).unknownSpans.map(
          (u, i): UnconfirmedInterval => ({
            id:
              parent.unknownIntervals?.find((old) => old.startAtMs === u.startAtMs)?.id ??
              `${parent.id}:reconstruction-unknown:${i}:${u.startAtMs}`,
            cycleId: parent.id,
            startAtMs: u.startAtMs,
            endAtMs: u.endAtMs === asOfMs && parent.closedAtMs === null ? null : u.endAtMs,
            reason:
              parent.unknownIntervals?.find(
                (old) => old.startAtMs <= u.startAtMs && (old.endAtMs ?? asOfMs) > u.startAtMs,
              )?.reason ?? 'missed-recording',
          }),
        )
      : [];
    const parts = (parent?.session?.segments ?? []).map((s) => {
      if (s.endAtMs !== 0) return s;
      const firstUnknown = effectiveUnknown.find((u) => u.startAtMs >= s.startAtMs);
      return firstUnknown ? { ...s, endAtMs: firstUnknown.startAtMs } : s;
    });
    if (parent) {
      conflicts.push(
        ...parts
          .filter(
            (s) =>
              s.startAtMs < end &&
              (s.endAtMs || asOfMs) > start &&
              !input.resolvedSegmentIds?.includes(s.id) &&
              (categoryOf(s) === 'sleep' ||
                (!['inferred', 'system-gap'].includes(s.origin ?? 'legacy') &&
                  s.id !== `${parent.id}:wake-gap`)),
          )
          .map((s) => s.id),
      );
      if (conflicts.length) break;
    }
    const id = input.kind === 'main' ? uniqueCycleId(cycleIdFor(end), result) : parent.id;
    const before: Segment[] = [];
    const after: Segment[] = [];
    const previousUnknown: UnconfirmedInterval[] = [];
    const nextUnknown: UnconfirmedInterval[] = [];
    for (const s of parts) {
      if (s.startAtMs < start) before.push({ ...s, endAtMs: Math.min(s.endAtMs || asOfMs, start) });
      if ((s.endAtMs || asOfMs) > end) {
        const split = s.startAtMs < start;
        after.push({
          ...s,
          id: split ? `${s.id}:split:${end}` : s.id,
          startAtMs: Math.max(s.startAtMs, end),
          ...(split ? { splitFromId: s.splitFromId ?? s.id, note: '' } : {}),
        });
      }
    }
    for (const u of effectiveUnknown) {
      if (u.startAtMs < start)
        previousUnknown.push({ ...u, endAtMs: Math.min(u.endAtMs ?? asOfMs, start) });
      if ((u.endAtMs ?? asOfMs) > end)
        nextUnknown.push({
          ...u,
          id: u.startAtMs < start ? `${u.id}:split:${end}` : u.id,
          cycleId: id,
          startAtMs: Math.max(u.startAtMs, end),
        });
    }
    const numbered = (segments: Segment[]) => segments.map((s, i) => ({ ...s, seq: i + 1 }));
    if (input.kind === 'nap') {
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
      result = result.map((c) =>
        c.id === parent.id
          ? {
              ...c,
              unknownIntervals: [...previousUnknown, ...nextUnknown],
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
      const nextExisting = result
        .filter((c) => c.sleepAtMs >= end)
        .sort((a, b) => a.sleepAtMs - b.sleepAtMs)[0];
      const close = parent ? parent.closedAtMs : (nextExisting?.sleepAtMs ?? null);
      if (!parent && (close === null || Math.min(close, asOfMs) > end))
        nextUnknown.push({
          id: `${id}:backfill-unknown`,
          cycleId: id,
          startAtMs: end,
          endAtMs: close ?? null,
          reason: 'missed-recording',
        });
      if (close === null && parent && !nextUnknown.some((u) => u.endAtMs === null)) {
        const last = Math.max(
          end,
          ...after.map((s) => s.endAtMs || asOfMs),
          ...nextUnknown.map((u) => u.endAtMs ?? asOfMs),
        );
        if (last <= asOfMs)
          nextUnknown.push({
            id: `${id}:backfill-unknown`,
            cycleId: id,
            startAtMs: last,
            endAtMs: null,
            reason: 'missed-recording',
          });
      }
      if (parent)
        result = result.map((c) =>
          c.id === parent.id
            ? {
                ...c,
                closedAtMs: start,
                lifecycle: 'closed',
                unknownIntervals: previousUnknown,
                session: c.session
                  ? { ...c.session, status: 'ended', segments: numbered(before) }
                  : null,
                updatedAtMs: asOfMs,
              }
            : c,
        );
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
                limitAtMs: end + 86_400_000,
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
  };
}
