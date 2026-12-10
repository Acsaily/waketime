import {
  normalizeAttribution,
  knownDuration,
  summarizeCycle,
  type Cycle,
  type DayResolution,
  type UnconfirmedInterval,
} from '../time-tracking/index';
import { analysisDateKey } from './analysisTime';

export interface AttributionContext {
  unknownIntervals?: readonly UnconfirmedInterval[];
  dayResolutions?: readonly DayResolution[];
}

export function attributionCoverage(cycle: Cycle, asOfMs: number) {
  const totals = summarizeCycle(cycle, asOfMs);
  const knownMs = totals.totalSleepMs + totals.awakeMs;
  const totalMs = knownMs + totals.unknownMs;
  return {
    knownMs,
    unknownMs: totals.unknownMs,
    completeness: totalMs > 0 ? knownMs / totalMs : null,
    complete: cycle.closedAtMs !== null && cycle.closedAtMs <= asOfMs && totals.unknownMs === 0,
  };
}

export function unresolvedWakeDay(
  cycle: Cycle,
  dateKey: string,
  asOfMs: number,
  context: AttributionContext,
  timeZone?: string,
): boolean {
  if (timeZone !== undefined) {
    // Compare the inclusive civil-day span of each half-open interval. This
    // avoids assuming every local calendar day is 24 hours (DST transitions).
    return (
      (context.dayResolutions ?? []).some((r) => r.dateKey === dateKey) ||
      (context.unknownIntervals ?? []).some((u) => {
        const end = Math.min(u.endAtMs ?? asOfMs, asOfMs);
        return (
          u.startAtMs < end &&
          analysisDateKey(u.startAtMs, timeZone) <= dateKey &&
          analysisDateKey(end - 1, timeZone) >= dateKey
        );
      })
    );
  }
  const start = new Date(cycle.wakeAtMs);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return (
    (context.dayResolutions ?? []).some((r) => r.dateKey === dateKey) ||
    (context.unknownIntervals ?? []).some(
      (u) =>
        u.startAtMs < Math.min(end.getTime(), asOfMs) && (u.endAtMs ?? asOfMs) > start.getTime(),
    )
  );
}

/** Main sleep is a separate fact from the later attribution of awake time and naps. */
export function cycleEligibility(cycle: Cycle, asOfMs: number, unresolved = false) {
  const totals = summarizeCycle(cycle, asOfMs);
  const mainValid =
    Number.isFinite(cycle.sleepAtMs) &&
    cycle.wakeAtMs <= asOfMs &&
    totals.mainSleepMs >= 3_600_000 &&
    totals.mainSleepMs <= 86_400_000;
  const complete = !unresolved && attributionCoverage(cycle, asOfMs).complete;
  return {
    mainSleepMs: mainValid ? totals.mainSleepMs : null,
    totalSleepMs: complete && mainValid ? totals.totalSleepMs : null,
    awakeMs: complete ? totals.awakeMs : null,
  };
}

/** Partition assigned post-wake time by recorded origin, using the same clipping as summarizeCycle. */
export function cycleAttribution(cycle: Cycle, asOfMs: number) {
  const { start, end, unknownSpans, unknownMs } = normalizeAttribution(
    cycle,
    cycle.unknownIntervals ?? [],
    asOfMs,
  );
  const attribution = { legacyMs: 0, explicitMs: 0, inferredMs: 0, systemGapMs: 0 };
  const originKey = {
    legacy: 'legacyMs',
    explicit: 'explicitMs',
    inferred: 'inferredMs',
    'system-gap': 'systemGapMs',
  } as const;
  let cursor = start;
  for (const segment of [...(cycle.session?.segments ?? [])].sort(
    (a, b) => a.startAtMs - b.startAtMs,
  )) {
    const from = Math.max(cursor, start, segment.startAtMs);
    const to = Math.max(from, Math.min(end, segment.endAtMs || end));
    const origin =
      segment.origin ?? (segment.id === `${cycle.id}:wake-gap` ? 'system-gap' : 'legacy');
    attribution[originKey[origin]] += knownDuration(from, to, unknownSpans);
    cursor = Math.max(cursor, to);
  }
  // Unrepresented observed gaps are normally inferred; they are never counted as explicit facts.
  attribution.inferredMs += Math.max(
    0,
    end - start - unknownMs - Object.values(attribution).reduce((a, b) => a + b, 0),
  );
  return attribution;
}
