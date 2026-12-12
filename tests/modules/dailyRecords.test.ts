import { describe, expect, it } from 'vitest';
import * as analytics from '../../src/modules/analytics/index';
import { cycle, T, H } from '../fixtures';

describe('derived dates', () => {
  it('marks unknown-only days partial, and cycle wake dates partial when their uncertainty falls on the following date', () => {
    const start = new Date(2026, 10, 10, 22).getTime();
    const c = {
      ...cycle([], 'cross'),
      wakeAtMs: start - H,
      sleepAtMs: start - 8 * H,
      closedAtMs: start + 6 * H,
      unknownIntervals: [
        {
          id: 'u',
          startAtMs: start + 3 * H,
          endAtMs: start + 4 * H,
          reason: 'migration-gap' as const,
          cycleId: 'cross',
        },
      ],
    };
    const days = analytics.buildDailyRecords(
      [c],
      [],
      [],
      { startDate: '2026-11-10', endDate: '2026-11-11' },
      start + 7 * H,
    );
    expect(days.map((d) => [d.status, d.unknownMs])).toEqual([
      ['partial', 0],
      ['partial', H],
    ]);
  });
  it('clips cross-day unknown to each natural day rather than attributing it entirely to wake date', () => {
    const start = new Date(2026, 10, 10, 22).getTime();
    const c = {
      ...cycle([], 'cross'),
      wakeAtMs: start - H,
      sleepAtMs: start - 8 * H,
      closedAtMs: start + 5 * H,
      unknownIntervals: [
        {
          id: 'u',
          startAtMs: start,
          endAtMs: start + 4 * H,
          reason: 'migration-gap' as const,
          cycleId: 'cross',
        },
      ],
    };
    const days = analytics.buildDailyRecords(
      [c],
      [],
      [],
      { startDate: '2026-11-10', endDate: '2026-11-11' },
      start + 6 * H,
    );
    expect(days.map((d) => d.unknownMs)).toEqual([2 * H, 2 * H]);
  });
  it('derives missing days after first wake without making an artificial cycle', () => {
    const today = T + 3 * 24 * H;
    const start = analytics.dateKeyOfMs(T - 24 * H);
    const end = analytics.dateKeyOfMs(today + 24 * H);
    const days = analytics.buildDailyRecords(
      [cycle()],
      [],
      [],
      { startDate: start, endDate: end },
      today,
    );
    expect(days.map((d) => d.status)).toEqual([
      'not-started',
      'recorded',
      'missing',
      'missing',
      'today-entry',
      'future',
    ]);
  });
});
