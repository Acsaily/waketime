import {
  normalizeAttribution,
  unionWithin,
  durationOf,
  type Cycle,
  type Segment,
  type DayResolution,
  type UnconfirmedInterval,
} from '../time-tracking/index';
import { addLocalDaysMs, dateKeyOfMs, msOfDateKey } from './history';
export { attributionCoverage as coverageOf } from './metricEligibility';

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
  activities: readonly Segment[] = [],
): DailyRecord[] {
  const today = dateKeyOfMs(asOfMs);
  const earliest =
    [
      ...cycles.filter((c) => c.wakeAtMs <= asOfMs).map((c) => dateKeyOfMs(c.wakeAtMs)),
      ...activities.filter((s) => s.startAtMs < asOfMs).map((s) => dateKeyOfMs(s.startAtMs)),
      ...unknown.filter((u) => u.startAtMs < asOfMs).map((u) => dateKeyOfMs(u.startAtMs)),
      ...resolutions.filter((r) => r.dateKey <= today).map((r) => r.dateKey),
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
    const selected = cycles.filter(
      (c) => c.wakeAtMs <= asOfMs && dateKeyOfMs(c.wakeAtMs) === dateKey,
    );
    const observedEnd = Math.min(next, asOfMs);
    const independent = activities.some((s) => s.startAtMs < observedEnd && s.endAtMs > day);
    const covered =
      independent ||
      cycleAttribution.some(({ c, a }) => {
        if (
          observedEnd > day &&
          c.sleepAtMs < observedEnd &&
          c.wakeAtMs > day &&
          c.wakeAtMs <= asOfMs
        )
          return true;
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
          : independent ||
              unknownMs > 0 ||
              (selected.length > 0 &&
                (disposition ||
                  cycleAttribution.some(
                    ({ c, a }) =>
                      selected.includes(c) && (a.unknownMs > 0 || c.lifecycle === 'needs-review'),
                  )))
            ? 'partial'
            : selected.length
              ? 'recorded'
              : dateKey === today && !disposition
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
