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

export function normalizeAttribution(
  cycle: Cycle,
  unknown: readonly UnconfirmedInterval[],
  asOfMs: number,
) {
  const start = cycle.wakeAtMs;
  const end = Math.max(start, Math.min(asOfMs, cycle.closedAtMs ?? asOfMs));
  const intervals = unknown
    .filter((u) => u.cycleId === cycle.id)
    .map((u) => ({ startAtMs: u.startAtMs, endAtMs: u.endAtMs ?? end }));
  // Legacy open tails may be shown without a live native cycle. Never grow
  // an inferred tail beyond the safety boundary; preserve closed facts.
  if (cycle.closedAtMs === null) {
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
