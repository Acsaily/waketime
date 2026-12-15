import { expect, it } from 'vitest';
import {
  buildCalendarDayTotals,
  buildCategoryPeriodFromTotals,
  pendingForPeriod,
  type StatsMode,
} from '../../src/modules/analytics/index';
import type { Cycle, Segment } from '../../src/modules/time-tracking/index';
import { H, cycle, segment } from '../fixtures';

// New Year's Day 2024 was a Monday. One local midnight closes all three periods.
const boundary = new Date(2024, 0, 1).getTime();
function night(segments: Segment[], id = '2023-12-31'): Cycle {
  return {
    ...cycle(segments, id),
    sleepAtMs: boundary - 20 * H,
    wakeAtMs: boundary - 12 * H,
    closedAtMs: boundary + 4 * H,
  };
}
function project(cycles: Cycle[], now = boundary + 5 * H, activities: Segment[] = []) {
  const days = buildCalendarDayTotals(cycles, now, [], undefined, activities);
  return (anchor = boundary, mode: StatsMode = 'week') => {
    const period = buildCategoryPeriodFromTotals(days, mode, anchor, now);
    const rows = pendingForPeriod(days, period);
    expect(rows.reduce((sum, row) => sum + row.periodMs, 0)).toBe(period.totals['pre-sleep'] ?? 0);
    return rows;
  };
}
it.each(['week', 'month', 'year'] as const)(
  'clips %s totals once and retains original segment identities',
  (mode) => {
    const before = segment('before', boundary - 3 * H, boundary - H, 'pre-sleep');
    const across = segment('across', boundary - H, boundary + 123, 'pre-sleep');
    const after = segment('after', boundary + 123, boundary + H, 'pre-sleep');
    const c = night([before, across, after]);
    const original = structuredClone(c);
    const rows = project([c]);
    expect(rows(boundary - 1, mode)).toEqual([
      { cycleId: c.id, segment: across, periodMs: H },
      { cycleId: c.id, segment: before, periodMs: 2 * H },
    ]);
    expect(rows(boundary, mode)).toEqual([
      { cycleId: c.id, segment: after, periodMs: H - 123 },
      { cycleId: c.id, segment: across, periodMs: 123 },
    ]);
    expect(c).toEqual(original);
  },
);
it('excludes a midnight endpoint, fully unknown and zero credited rows, and deducts overlaps exactly once', () => {
  const c = night([
    segment('prior', boundary - H, boundary, 'pre-sleep'),
    segment('nap', boundary, boundary + H, 'sleep'),
    segment('covered', boundary + 1, boundary + H, 'pre-sleep'),
    segment('tail', boundary + H, boundary + 3 * H, 'pre-sleep'),
    segment('unknown', boundary + 3 * H, boundary + 4 * H, 'pre-sleep'),
  ]);
  c.unknownIntervals = [
    {
      id: 'gap',
      cycleId: c.id,
      startAtMs: boundary + 2 * H,
      endAtMs: boundary + 4 * H,
      reason: 'missed-recording',
    },
  ];
  expect(project([c])()).toMatchObject([{ segment: { id: 'tail' }, periodMs: H }]);
});
it('counts open time through the safety cutoff, but keeps recorded facts beyond it', () => {
  const open = night([segment('open', boundary - H, 0, 'pre-sleep')]);
  open.closedAtMs = null;
  expect(project([open], boundary + 123)()).toMatchObject([{ periodMs: 123 }]);
  expect(project([open], boundary + 14 * H)()).toMatchObject([{ periodMs: 12 * H }]);
  const fact = segment('fact', boundary + 12 * H, boundary + 13 * H, 'pre-sleep');
  const closed = { ...night([fact]), closedAtMs: null };
  expect(project([closed], boundary + 14 * H)()).toMatchObject([{ segment: fact, periodMs: H }]);
});
it('one row across days within the month, with separate owners for identical segment IDs', () => {
  const first = night([segment('same', boundary + 3 * H, boundary + 4 * H, 'pre-sleep')]);
  const second = {
    ...night([segment('same', boundary + 23 * H, boundary + 25 * H, 'pre-sleep')], '2024-01-01'),
    sleepAtMs: boundary + 4 * H,
    wakeAtMs: boundary + 12 * H,
    closedAtMs: boundary + 25 * H,
  };
  const activity = segment('same', boundary + 26 * H, boundary + 27 * H, 'pre-sleep');
  expect(project([first, second], boundary + 28 * H, [activity])(boundary, 'month')).toMatchObject([
    { cycleId: null, periodMs: H },
    { cycleId: second.id, periodMs: 2 * H },
    { cycleId: first.id, periodMs: H },
  ]);
});
