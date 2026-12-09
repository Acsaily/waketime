import {
  summarizeCycle,
  normalizeAttribution,
  unionWithin,
  durationOf,
  type Cycle,
  type DayResolution,
  type UnconfirmedInterval,
} from '../time-tracking/index';
import { addLocalDaysMs, dateKeyOfMs, msOfDateKey } from './history';

export type DailyRecordStatus =
  'future' | 'not-started' | 'today-entry' | 'missing' | 'partial' | 'recorded';
export interface DailyRecord {
  dateKey: string;
  status: DailyRecordStatus;
  cycles: Cycle[];
  covered: boolean;
  disposition?: DayResolution['disposition'];
  unknownMs: number;
}

export function buildDailyRecords(
  cycles: readonly Cycle[],
  unknown: readonly UnconfirmedInterval[],
  resolutions: readonly DayResolution[],
  range: { startDate: string; endDate: string },
  asOfMs: number,
): DailyRecord[] {
  const today = dateKeyOfMs(asOfMs);
  const earliest =
    [
      ...cycles.map((c) => dateKeyOfMs(c.wakeAtMs)),
      ...unknown.map((u) => dateKeyOfMs(u.startAtMs)),
      ...resolutions.map((r) => r.dateKey),
    ].sort()[0] ?? today;
  const cycleAttribution = cycles.map((c) => ({
    c,
    a: normalizeAttribution(c, c.unknownIntervals ?? [], asOfMs),
  }));
  const records: DailyRecord[] = [];
  for (
    let day = msOfDateKey(range.startDate), last = msOfDateKey(range.endDate);
    day <= last;
    day = addLocalDaysMs(day, 1)
  ) {
    const dateKey = dateKeyOfMs(day);
    const next = addLocalDaysMs(day, 1);
    const selected = cycles.filter((c) => dateKeyOfMs(c.wakeAtMs) === dateKey);
    const observedEnd = Math.min(next, asOfMs);
    const covered = cycleAttribution.some(({ c, a }) => {
      if (c.sleepAtMs < observedEnd && c.wakeAtMs > day) return true;
      const from = Math.max(day, a.start),
        to = Math.min(observedEnd, a.end);
      return to > from && to - from > durationOf(unionWithin(a.unknownSpans, from, to));
    });
    const unknownMs = durationOf(
      unionWithin(
        [
          ...unknown.map((u) => ({ startAtMs: u.startAtMs, endAtMs: u.endAtMs ?? asOfMs })),
          ...cycleAttribution.flatMap(({ a }) => a.unknownSpans),
        ],
        day,
        observedEnd,
      ),
    );
    const disposition = resolutions.find((r) => r.dateKey === dateKey)?.disposition;
    const status =
      dateKey > today
        ? 'future'
        : dateKey < earliest
          ? 'not-started'
          : selected.length
            ? unknownMs || disposition
              ? 'partial'
              : 'recorded'
            : dateKey === today
              ? 'today-entry'
              : 'missing';
    records.push({
      dateKey,
      status,
      cycles: selected,
      covered,
      unknownMs,
      ...(disposition ? { disposition } : {}),
    });
  }
  return records;
}

export function coverageOf(cycle: Cycle, asOfMs: number) {
  const totals = summarizeCycle(cycle, asOfMs);
  const knownMs = totals.totalSleepMs + totals.awakeMs;
  const totalMs = knownMs + totals.unknownMs;
  return {
    knownMs,
    unknownMs: totals.unknownMs,
    completeness: totalMs > 0 ? knownMs / totalMs : null,
    complete: cycle.closedAtMs !== null && totals.unknownMs === 0,
  };
}
