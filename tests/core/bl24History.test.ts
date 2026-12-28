import { describe, expect, it } from 'vitest';
import { buildDayMetrics, sleepPeriod, timeSlots } from '../../src/modules/analytics/index';
import { DEFAULT_SLEEP_ANCHOR } from '../../src/modules/time-tracking/index';
import { H } from '../fixtures';
import { january, recordedDay } from '../fixtures/bl24';

const days = buildDayMetrics(
  [
    recordedDay(1, 9, ['sleep', 1]),
    recordedDay(2, 7),
    recordedDay(3, 8),
    recordedDay(8, 6),
    recordedDay(31, 8),
    recordedDay(60, 5),
    recordedDay(366, 6),
  ],
  january(367),
);

describe('BL-24 历史趋势和睡眠色带', () => {
  it('跨午夜平均入睡时间连续，补觉不推迟起床，偏移只比较相邻夜晚', () => {
    const period = sleepPeriod(days, 'week', january(4), 'day');
    expect(period).toMatchObject({
      recordedDays: 3,
      dayCount: 7,
      avgSleepMs: (25 * H) / 3,
      earliest: 23 * 60,
      latest: 25 * 60,
      bed: 24 * 60,
      wake: 32 * 60,
      firstWake: 32 * 60,
      lastWake: 32 * 60,
      comparable: 2,
      drift: H / 2,
      avgAbsDriftMs: 1.5 * H,
      hits: 1,
      hitRate: 1 / 3,
    });
    expect(period.slots.map((slot) => slot.drift)).toEqual([
      2 * H,
      -H,
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(period.slots[0]).toMatchObject({ avgSleepMs: 10 * H, wake: 32 * 60 });
  });

  it.each(['2024-01-01', String(january(1, 8))])(
    '仅今晚调整按日期或起床时间 %s 命中，恰好达标计入',
    (night) => {
      const period = sleepPeriod(days, 'week', january(1), 'day', {
        ...DEFAULT_SLEEP_ANCHOR,
        tonight: { night, targetTime: '01:00' },
      });
      expect(period.slots.map((slot) => slot.hitRate)).toEqual([1, 1, 0, null, null, null, null]);
      expect(period.hitRate).toBe(2 / 3);
    },
  );

  it('月逐日与周均使用同一记录日分母，月末不足一周单列，空周保留空值', () => {
    const daily = sleepPeriod(days, 'month', january(31), 'day');
    const weekly = sleepPeriod(days, 'month', january(31), 'week');
    expect(daily.slots).toHaveLength(31);
    expect(daily.slots[30]).toMatchObject({ key: '2024-01-31', avgSleepMs: 8 * H });
    for (const period of [daily, weekly]) {
      expect(period).toMatchObject({ dayCount: 31, recordedDays: 5, avgSleepMs: (39 * H) / 5 });
    }
    expect(weekly.slots.map((slot) => [slot.dayCount, slot.recordedDays, slot.avgSleepMs])).toEqual(
      [
        [7, 3, (25 * H) / 3],
        [7, 1, 6 * H],
        [7, 0, null],
        [7, 0, null],
        [3, 1, 8 * H],
      ],
    );
    expect(weekly.slots[2]).toMatchObject({
      bed: null,
      wake: null,
      hitRate: null,
      drift: null,
      comparable: 0,
    });
  });

  it('月初周末不借用上月记录，月末不越界', () => {
    const december = sleepPeriod(days, 'month', january(366), 'week');
    expect(december.slots.map((slot) => slot.dayCount)).toEqual([1, 7, 7, 7, 7, 2]);
    expect(december.slots.at(-1)).toMatchObject({
      key: '2024-12-30',
      recordedDays: 1,
      avgSleepMs: 6 * H,
    });
  });

  it.each([
    [2021, 52, 10, 5, 365],
    [2024, 52, 7, 9, 366],
    [2026, 53, 4, 4, 365],
  ])(
    '%i 年首尾不足四天并入相邻周，四天单列，全年逐日无重漏',
    (year, count, first, last, length) => {
      const weeks = timeSlots('year', new Date(year, 5, 1).getTime(), 'week');
      expect(weeks).toHaveLength(count);
      expect(weeks[0].dates).toHaveLength(first);
      expect(weeks.at(-1)?.dates).toHaveLength(last);
      expect(weeks.flatMap((slot) => slot.dates)).toEqual(
        Array.from({ length }, (_, index) => new Date(year, 0, index + 1).getTime()),
      );
    },
  );

  it.each(['month', 'week', 'board'] as const)(
    '全年 %s 逐日加权，闰日与年末落在正确分组',
    (grain) => {
      const period = sleepPeriod(days, 'year', january(31), grain);
      expect(period).toMatchObject({ recordedDays: 7, dayCount: 366, avgSleepMs: (50 * H) / 7 });
      const active = period.slots.filter((slot) => slot.recordedDays);
      expect(active.map((slot) => slot.avgSleepMs)).toEqual(
        grain === 'week'
          ? [(25 * H) / 3, 6 * H, 8 * H, 5 * H, 6 * H]
          : [(39 * H) / 5, 5 * H, 6 * H],
      );
      if (grain !== 'board') {
        expect(period.ribbon).toEqual([]);
        return;
      }
      expect(period.ribbon.map((month) => month.length)).toEqual([
        31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
      ]);
      expect(period.ribbon.flat().filter((value) => value === null)).toHaveLength(359);
      expect(period.ribbon[0].slice(0, 4)).toEqual([10 * H, 7 * H, 8 * H, null]);
      expect(period.ribbon[1][28]).toBe(5 * H);
      expect(period.ribbon[11][30]).toBe(6 * H);
    },
  );
});
