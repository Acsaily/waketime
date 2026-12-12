import {
  summarizeCycleWindow,
  normalizeAttribution,
  unionWithin,
  durationOf,
  type Cycle,
  type Segment,
  categoryOf,
  type UnconfirmedInterval,
  type TimeSpan,
} from '../time-tracking/index';
import type { CategoryDayTotal } from './categoryStats';
import { addLocalDaysMs, dateKeyOfMs, startOfLocalDayMs } from './history';

/** Calendar attribution is a projection; it never edits cycles or splits stopwatch segments. */
export function buildCalendarDayTotals(
  cycles: readonly Cycle[],
  nowMs: number,
  unknown: readonly UnconfirmedInterval[] = [],
  onlyDay?: number,
  activities: readonly Segment[] = [],
): Map<string, CategoryDayTotal> {
  const result = new Map<string, CategoryDayTotal>();
  const unknownByDay = new Map<string, TimeSpan[]>();
  const selectedStart = onlyDay === undefined ? -Infinity : startOfLocalDayMs(onlyDay);
  const selectedEnd = onlyDay === undefined ? Infinity : addLocalDaysMs(onlyDay, 1);
  const eachDay = (
    start: number,
    end: number,
    add: (key: string, start: number, end: number) => void,
  ) => {
    const first = Math.max(start, selectedStart);
    const stop = Math.min(end, nowMs, selectedEnd);
    if (stop <= first) return;
    for (let day = startOfLocalDayMs(first); day < stop; day = addLocalDaysMs(day, 1))
      add(dateKeyOfMs(day), day, addLocalDaysMs(day, 1));
  };
  const totalFor = (key: string) => {
    let total = result.get(key);
    if (!total) {
      total = { categoryMs: Object.create(null), totalMs: 0, sleepMs: 0, unknownMs: 0 };
      result.set(key, total);
    }
    return total;
  };
  const addUnknown = (key: string, from: number, to: number) => {
    if (to <= from) return;
    const ranges = unknownByDay.get(key) ?? [];
    ranges.push({ startAtMs: from, endAtMs: to });
    unknownByDay.set(key, ranges);
  };
  for (const cycle of cycles) {
    const attribution = normalizeAttribution(cycle, cycle.unknownIntervals ?? [], nowMs);
    eachDay(cycle.sleepAtMs, attribution.end, (key, startAtMs, endAtMs) => {
      const summary = summarizeCycleWindow(cycle, nowMs, { startAtMs, endAtMs });
      const total = totalFor(key);
      total.totalMs += summary.awakeMs;
      total.sleepMs += summary.totalSleepMs;
      for (const [id, ms] of Object.entries(summary.categoryMs))
        total.categoryMs[id] = (total.categoryMs[id] ?? 0) + ms;
      for (const span of attribution.unknownSpans)
        addUnknown(key, Math.max(span.startAtMs, startAtMs), Math.min(span.endAtMs, endAtMs));
    });
  }
  for (const s of activities)
    eachDay(s.startAtMs, s.endAtMs, (key, from, to) => {
      const total = totalFor(key),
        id = categoryOf(s),
        ms = Math.min(nowMs, to, s.endAtMs) - Math.max(from, s.startAtMs);
      total.totalMs += ms;
      total.categoryMs[id] = (total.categoryMs[id] ?? 0) + ms;
    });
  for (const u of unknown)
    eachDay(u.startAtMs, u.endAtMs ?? nowMs, (key, from, to) => {
      addUnknown(key, Math.max(from, u.startAtMs), Math.min(to, u.endAtMs ?? nowMs, nowMs));
    });
  for (const [key, spans] of unknownByDay)
    totalFor(key).unknownMs = durationOf(unionWithin(spans, -Infinity, Infinity));
  return result;
}
