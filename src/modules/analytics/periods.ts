import { DEFAULT_SLEEP_ANCHOR, type SleepAnchor } from '../time-tracking/index';
import {
  addLocalDaysMs,
  dateKeyOfMs,
  formatDateShort,
  startOfWeekMs,
  type DayMetric,
} from './history';
import type { StatsMode } from './categoryStats';

export type Grain = 'day' | 'week' | 'month' | 'board';
export interface TimeSlot {
  key: string;
  label: string;
  dates: number[];
}

export function timeSlots(mode: StatsMode, anchor: number, grain: Grain): TimeSlot[] {
  const date = new Date(anchor);
  const year = date.getFullYear();
  const month = mode === 'year' ? 0 : date.getMonth();
  const start = mode === 'week' ? startOfWeekMs(anchor) : new Date(year, month, 1).getTime();
  const end =
    mode === 'week'
      ? addLocalDaysMs(start, 7)
      : new Date(year, month + (mode === 'year' ? 12 : 1), 1).getTime();
  const groups: number[][] = [];
  for (let current = start; current < end; current = addLocalDaysMs(current, 1)) {
    const day = new Date(current);
    const newGroup =
      grain === 'week'
        ? day.getDay() === 1
        : grain === 'month' || grain === 'board'
          ? day.getDate() === 1
          : true;
    if (!groups.length || newGroup) groups.push([]);
    groups[groups.length - 1].push(current);
  }
  if (mode === 'year' && grain === 'week') {
    if (groups[0].length < 4) groups[1].unshift(...groups.shift()!);
    if (groups.at(-1)!.length < 4) groups[groups.length - 2].push(...groups.pop()!);
  }
  return groups.map((dates) => {
    const first = dates[0];
    const label =
      grain === 'month' || grain === 'board'
        ? `${new Date(first).getMonth() + 1}月`
        : dates.length === 1
          ? formatDateShort(first)
          : `${formatDateShort(first)}–${formatDateShort(dates.at(-1)!)}`;
    return { key: dateKeyOfMs(first), label, dates };
  });
}

export function axisLabel(slots: TimeSlot[], index: number) {
  const slot = slots[index];
  if (slots.length <= 7) return slot.label;
  if (slots.length === 12) return `${index + 1}`;
  const step = slots.length > 31 ? 10 : 5;
  return index === 0 ||
    index === slots.length - 1 ||
    ((index + 1) % step === 0 && slots.length - index > 3)
    ? `${index + 1}`
    : '';
}

function sleepSample(dates: number[], days: Map<string, DayMetric>, anchor: SleepAnchor) {
  const recorded = dates.flatMap((date) => days.get(dateKeyOfMs(date)) ?? []);
  const drifts = recorded.flatMap((day) => day.driftMs ?? []);
  const beds = recorded.map((day) => day.bedMinutes);
  const wakes = recorded.map((day) => day.wakeMinutes);
  const mean = (values: number[]) =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const hits = recorded.filter((day) => {
    const sleep = new Date(day.primary.sleepAtMs);
    if (sleep.getHours() < 12) sleep.setDate(sleep.getDate() - 1);
    const previous = days.get(dateKeyOfMs(sleep.getTime()));
    const override = anchor.tonight;
    const time =
      override &&
      (override.night === dateKeyOfMs(sleep.getTime()) ||
        override.night === String(previous?.primary.wakeAtMs))
        ? override.targetTime
        : anchor.targetTime;
    const [hour, minute] = time.split(':').map(Number);
    sleep.setHours(hour < 12 ? hour + 24 : hour, minute, 0, 0);
    return day.primary.sleepAtMs <= sleep.getTime();
  }).length;
  return {
    recordedDays: recorded.length,
    dayCount: dates.length,
    hits,
    hitRate: recorded.length ? hits / recorded.length : null,
    avgSleepMs: mean(recorded.map((day) => day.totalSleepMs)),
    bed: mean(beds),
    wake: mean(wakes),
    drift: mean(drifts),
    comparable: drifts.length,
    avgAbsDriftMs: mean(drifts.map(Math.abs)),
    earliest: beds.length ? Math.min(...beds) : null,
    latest: beds.length ? Math.max(...beds) : null,
    firstWake: wakes.length ? Math.min(...wakes) : null,
    lastWake: wakes.length ? Math.max(...wakes) : null,
  };
}

export function sleepPeriod(
  days: Map<string, DayMetric>,
  mode: StatsMode,
  anchorMs: number,
  grain: Grain,
  anchor = DEFAULT_SLEEP_ANCHOR,
) {
  const slots = timeSlots(mode, anchorMs, grain);
  return {
    ...sleepSample(
      slots.flatMap((slot) => slot.dates),
      days,
      anchor,
    ),
    ribbon:
      grain === 'board'
        ? slots.map((slot) =>
            slot.dates.map((date) => days.get(dateKeyOfMs(date))?.totalSleepMs ?? null),
          )
        : [],
    slots: slots.map((slot) => ({ ...slot, ...sleepSample(slot.dates, days, anchor) })),
  };
}
