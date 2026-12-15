import { describe, it, expect } from 'vitest';
import { buildCalendarDayTotals, dateKeyOfMs } from '../../src/modules/analytics/index';
import { cycle, segment, H } from '../fixtures';

const minute = 60_000;
const midnight = new Date(2026, 10, 18).getTime();
const key = dateKeyOfMs(midnight);
const yesterday = dateKeyOfMs(midnight - minute);

describe('local-calendar attribution', () => {
  it('splits one classified activity at midnight without modifying its interval or note', () => {
    const block = segment(
      'one',
      midnight - 10 * minute,
      midnight + 10 * minute,
      'work',
      'same fact',
    );
    const old = {
      ...cycle([block]),
      sleepAtMs: midnight - 22 * H,
      wakeAtMs: midnight - 14 * H,
      closedAtMs: null,
    };
    const before = structuredClone(old);
    const days = buildCalendarDayTotals([old], midnight + 3 * H);
    expect(days.get(yesterday)).toMatchObject({
      totalMs: 14 * H,
      categoryMs: { work: 10 * minute },
    });
    expect(days.get(key)).toMatchObject({ totalMs: 3 * H, categoryMs: { work: 10 * minute } });
    expect(old).toEqual(before);
  });

  it('splits sleep and excludes overlapping unknown ranges only once per side', () => {
    const cycleId = 'night';
    const unknownIntervals = [
      {
        id: 'cycle',
        cycleId,
        reason: 'missed-recording' as const,
        startAtMs: midnight + H,
        endAtMs: midnight + 2 * H,
      },
    ];
    const night = {
      ...cycle([], cycleId),
      sleepAtMs: midnight - 2 * H,
      wakeAtMs: midnight + H,
      closedAtMs: null,
      unknownIntervals,
    };
    const days = buildCalendarDayTotals([night], midnight + 3 * H, [
      { ...unknownIntervals[0], id: 'global', cycleId: null },
    ]);
    expect(days.get(yesterday)).toMatchObject({ sleepMs: 2 * H, totalMs: 0 });
    expect(days.get(key)).toMatchObject({ sleepMs: H, totalMs: H, unknownMs: H });
  });

  it('preserves the existing safety cutoff and does not re-anchor it at midnight', () => {
    const old = {
      ...cycle([]),
      sleepAtMs: midnight - 28 * H,
      wakeAtMs: midnight - 20 * H,
      closedAtMs: null,
    };
    expect(buildCalendarDayTotals([old], midnight + 6 * H, [], midnight).get(key)).toMatchObject({
      totalMs: 4 * H,
      unknownMs: 2 * H,
    });
  });
});
