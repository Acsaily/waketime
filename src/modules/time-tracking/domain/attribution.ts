import type { Cycle, UnconfirmedInterval } from './model';
import { DAY_MS } from './time';

export interface TimeSpan {
  startAtMs: number;
  endAtMs: number;
}

/** Clip and merge half-open intervals once, including adjacent intervals. */
export function unionWithin(spans: readonly TimeSpan[], start: number, end: number): TimeSpan[] {
  const sorted = spans
    .map((s) => ({ startAtMs: Math.max(start, s.startAtMs), endAtMs: Math.min(end, s.endAtMs) }))
    .filter((s) => s.endAtMs > s.startAtMs)
    .sort((a, b) => a.startAtMs - b.startAtMs);
  const result: TimeSpan[] = [];
  for (const s of sorted) {
    const last = result[result.length - 1];
    if (last && last.endAtMs >= s.startAtMs) last.endAtMs = Math.max(last.endAtMs, s.endAtMs);
    else result.push(s);
  }
  return result;
}

export function durationOf(spans: readonly TimeSpan[]): number {
  return spans.reduce((n, s) => n + s.endAtMs - s.startAtMs, 0);
}

// Older history-only imports started the unknown tail at capture even for a
// stopped stopwatch. Only a recorded endpoint (not the export time) is evidence.
export function observedUnknown(c: Cycle, unknown: readonly UnconfirmedInterval[]) {
  if (c.closedAtMs !== null || c.lifecycle !== 'needs-review' || c.session?.status !== 'ended')
    return unknown;
  const last = Math.max(
    c.wakeAtMs,
    ...c.session.segments.map((s) => s.endAtMs || s.startAtMs),
    ...unknown.map((u) => u.endAtMs ?? 0),
  );
  return unknown.map((u) =>
    u.id === `${c.id}:not-resumed` && u.endAtMs === null && u.startAtMs > last
      ? { ...u, startAtMs: last }
      : u,
  );
}

export function normalizeAttribution(
  cycle: Cycle,
  unknown: readonly UnconfirmedInterval[],
  asOfMs: number,
) {
  const start = cycle.wakeAtMs;
  const end = Math.max(start, Math.min(asOfMs, cycle.closedAtMs ?? asOfMs));
  const intervals = observedUnknown(cycle, unknown)
    .filter((u) => u.cycleId === cycle.id)
    .map((u) => ({ startAtMs: u.startAtMs, endAtMs: u.endAtMs ?? end }));
  // Legacy open tails may be shown without a live native cycle. Never grow
  // an inferred tail beyond the safety boundary; preserve closed facts.
  if (cycle.closedAtMs === null) {
    // A stopped current timer supplies no evidence of wakefulness after its last fact.
    if (cycle.lifecycle === 'active' && cycle.session?.status === 'ended') {
      const stopped = Math.max(
        start,
        ...cycle.session.segments.map((s) => s.endAtMs || s.startAtMs),
        ...intervals.map((u) => u.endAtMs),
      );
      if (stopped < end) intervals.push({ startAtMs: stopped, endAtMs: end });
    }
    const limit = cycle.reviewBoundary?.limitAtMs ?? start + DAY_MS;
    const lastFact = Math.max(
      limit,
      ...(cycle.session?.segments ?? []).flatMap((s) => (s.endAtMs > 0 ? [s.endAtMs] : [])),
    );
    if (end > lastFact) intervals.push({ startAtMs: lastFact, endAtMs: end });
  }
  const unknownSpans = unionWithin(intervals, start, end);
  return { start, end, unknownSpans, unknownMs: durationOf(unknownSpans) };
}

export function knownDuration(start: number, end: number, unknown: readonly TimeSpan[]): number {
  return Math.max(0, end - start - durationOf(unionWithin(unknown, start, end)));
}

export function validUnknownIntervals(input: unknown): input is UnconfirmedInterval[] {
  return (
    Array.isArray(input) &&
    input.every(
      (u) =>
        u &&
        typeof u.id === 'string' &&
        u.id &&
        (u.cycleId === null || typeof u.cycleId === 'string') &&
        Number.isSafeInteger(u.startAtMs) &&
        (u.endAtMs === null || (Number.isSafeInteger(u.endAtMs) && u.endAtMs > u.startAtMs)) &&
        ['missed-recording', 'migration-gap', 'clock-uncertain'].includes(u.reason),
    )
  );
}
