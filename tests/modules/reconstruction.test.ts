import { describe, expect, it } from 'vitest';
import * as domain from '../../src/modules/time-tracking/index';
import { cycle, segment, T, H } from '../fixtures';

describe('sleep reconstruction', () => {
  it('splits an inferred awake interval around new main sleep, preserving the first ID', () => {
    const c = {
      ...cycle([{ ...segment('inferred', T, T + 14 * H), origin: 'inferred' as const }]),
      closedAtMs: T + 14 * H,
    };
    const plan = domain.planReconstruction(
      [c],
      [{ sleepAtMs: T + 3 * H, wakeAtMs: T + 11 * H, kind: 'main' }],
      T + 14 * H,
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.cycles).toHaveLength(2);
    expect(plan.cycles[0].session?.segments[0]).toMatchObject({
      id: 'inferred',
      endAtMs: T + 3 * H,
    });
    expect(plan.cycles[1].session?.segments[0]).toMatchObject({
      splitFromId: 'inferred',
      startAtMs: T + 11 * H,
      endAtMs: T + 14 * H,
    });
    expect(plan.cycles[1].source).toBe('backfill');
  });
  it('blocks an old explicit closed segment even without note/category evidence', () => {
    const c = cycle([segment('legacy', T, T + 3 * H, 'unclassified', '')]);
    const plan = domain.planReconstruction(
      [c],
      [{ sleepAtMs: T + H, wakeAtMs: T + 2 * H, kind: 'main' }],
      T + 3 * H,
    );
    expect(plan.conflicts).toContain('legacy');
    expect(plan.cycles).toEqual([c]);
    const resolved = domain.planReconstruction(
      [c],
      [{ sleepAtMs: T + H, wakeAtMs: T + 2 * H, kind: 'main', resolvedSegmentIds: ['legacy'] }],
      T + 3 * H,
    );
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.cycles[0].session?.segments[0].endAtMs).toBe(T + H);
    expect(resolved.cycles[1].session?.segments[0].startAtMs).toBe(T + 2 * H);
    expect(c.session?.segments[0].endAtMs).toBe(T + 3 * H);
  });
});
