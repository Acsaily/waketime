import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { summarizeCycle, type UnconfirmedInterval } from '../../src/modules/time-tracking/index';
import { cycle, segment, T } from '../fixtures';

describe('attribution independent discrete oracle', () => {
  it('counts overlapping unknown intervals exactly once and retains category conservation', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 59 }), fc.integer({ min: 1, max: 60 })), {
          maxLength: 10,
        }),
        (pairs) => {
          const unknown: UnconfirmedInterval[] = pairs
            .filter(([a, b]) => a < b)
            .map(([a, b], i) => ({
              id: `u-${i}`,
              cycleId: 'c',
              startAtMs: T + a,
              endAtMs: T + b,
              reason: 'migration-gap',
            }));
          const c = {
            ...cycle([segment('work', T, T + 60)]),
            closedAtMs: T + 60,
            unknownIntervals: unknown,
          };
          const before = structuredClone(c);
          const expectedUnknown = Array.from({ length: 60 }, (_, i) => i).filter((i) =>
            pairs.some(([a, b]) => a <= i && i < b),
          ).length;
          const actual = summarizeCycle(c, T + 60);
          expect(actual.unknownMs).toBe(expectedUnknown);
          expect(actual.awakeMs).toBe(60 - expectedUnknown);
          expect(Object.values(actual.categoryMs).reduce((a, b) => a + b, 0)).toBe(actual.awakeMs);
          expect(c).toEqual(before);
        },
      ),
      { seed: 20261209, numRuns: 200 },
    );
  });
});
