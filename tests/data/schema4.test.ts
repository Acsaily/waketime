import { describe, expect, it } from 'vitest';
import { defaultData, parseDataText } from '../../src/application/index';
import { closeForNextSleep, summarizeCycle } from '../../src/modules/time-tracking/index';
import { cycle, segment, H, T } from '../fixtures';

const load = (raw: object, now = T + 88 * H) => parseDataText(JSON.stringify(raw), () => now);

describe('schema 4 attribution', () => {
  it('caps an old open projection without erasing explicit closed facts', () => {
    const old = {
      ...cycle([segment('fact', T, T + 30 * H), segment('tail', T + 30 * H, 0)]),
      closedAtMs: null,
    };
    const parsed = load({ ...defaultData(), schemaVersion: 3, cycles: [old] })!;
    expect(parsed.schemaVersion).toBe(4);
    expect(parsed.cycles[0].session?.segments[0]).toMatchObject(old.session!.segments[0]);
    expect(summarizeCycle(parsed.cycles[0], T + 88 * H)).toMatchObject({
      awakeMs: 30 * H,
      unknownMs: 58 * H,
    });
    expect(summarizeCycle(parsed.cycles[0], T + 90 * H)).toMatchObject({
      awakeMs: 30 * H,
      unknownMs: 60 * H,
    });
  });

  it('preserves closed legacy facts and marks a long closed period for review', () => {
    const old = { ...cycle([segment('fact', T, T + 72 * H)]), closedAtMs: T + 72 * H };
    for (const schemaVersion of [1, 2, 3]) {
      const parsed = load({ ...defaultData(), schemaVersion, cycles: [old] })!;
      expect(parsed.schemaVersion).toBe(4);
      expect(parsed.cycles[0].session?.segments[0]).toMatchObject(old.session!.segments[0]);
      expect(parsed.cycles[0].flags).toContain('legacy_long_cycle');
      expect(summarizeCycle(parsed.cycles[0], T + 88 * H)).toMatchObject({
        awakeMs: 72 * H,
        unknownMs: 0,
      });
    }
  });

  it('does not fill an explicit unknown gap with wake-gap or pre-sleep', () => {
    const input = {
      ...cycle([segment('known', T + 5 * H, 0)]),
      closedAtMs: null,
      lifecycle: 'needs-review' as const,
      unknownIntervals: [
        { id: 'u', cycleId: 'c', startAtMs: T, endAtMs: T + 5 * H, reason: 'migration-gap' },
      ],
      reviewBoundary: { limitAtMs: T + 24 * H, confirmations: [] },
    };
    const parsed = load({ ...defaultData(), schemaVersion: 4, cycles: [input] }, T + 10 * H)!;
    expect(parsed.cycles[0].session?.segments.map((s) => s.id)).toEqual(['known']);
    expect(summarizeCycle(parsed.cycles[0], T + 10 * H)).toMatchObject({
      awakeMs: 5 * H,
      unknownMs: 5 * H,
    });
    const closed = closeForNextSleep(parsed.cycles[0], T + 10 * H, T + 18 * H);
    expect(closed.unknownIntervals).toEqual(input.unknownIntervals);
    expect(load(parsed, T + 10 * H)).toEqual(parsed);
  });

  it('repairs an already-clipped preview archive and overlapping global gap on read', () => {
    const old = { ...cycle(), lifecycle: 'closed' as const };
    old.session!.startedAtMs = T + 9 * H;
    const parsed = load({
      ...defaultData(),
      cycles: [old],
      unknownIntervals: [
        {
          id: 'global',
          cycleId: null,
          startAtMs: T - 9 * H,
          endAtMs: T + 4 * H,
          reason: 'missed-recording',
        },
      ],
    })!;
    expect(parsed.cycles[0].session?.startedAtMs).toBe(T);
    expect(parsed.unknownIntervals).toMatchObject([
      { startAtMs: T - 9 * H, endAtMs: T - 8 * H },
      { startAtMs: T + 3 * H, endAtMs: T + 4 * H },
    ]);
    expect(load(parsed)).toEqual(parsed);
  });

  it('rejects invalid unknown interval boundaries and future versions', () => {
    const input = {
      ...cycle(),
      unknownIntervals: [
        { id: 'u', cycleId: 'c', startAtMs: T, endAtMs: T - H, reason: 'missed-recording' },
      ],
    };
    expect(load({ ...defaultData(), schemaVersion: 4, cycles: [input] })).toBeNull();
    expect(load({ ...defaultData(), schemaVersion: 5 })).toBeNull();
  });
});
