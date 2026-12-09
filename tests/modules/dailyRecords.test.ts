import { describe, expect, it } from 'vitest';
import * as analytics from '../../src/modules/analytics/index';
import { cycle, T, H } from '../fixtures';

describe('derived dates', () => {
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
