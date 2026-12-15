import { describe, expect, it } from 'vitest';
import * as domain from '../../src/modules/time-tracking/index';
import { cycle, segment, T, H } from '../fixtures';

describe('sleep reconstruction', () => {
  it.each(['close', 'reconstruct'])(
    'keeps the session start inside retained facts on %s',
    (path) => {
      const c = cycle([segment('retained', T + H, T + 2 * H)]);
      c.closedAtMs = null;
      c.session!.startedAtMs = T + 10 * H;
      c.unknownIntervals = [
        { id: 'early', cycleId: c.id, startAtMs: T, endAtMs: T + H, reason: 'missed-recording' },
      ];
      const start = T + 3 * H;
      const previous =
        path === 'close'
          ? domain.closeForNextSleep(c, start, T + 12 * H)
          : domain.planReconstruction(
              [c],
              [{ kind: 'main', sleepAtMs: start, wakeAtMs: T + 11 * H }],
              T + 12 * H,
            ).cycles[0];
      expect(previous.closedAtMs).toBe(start);
      expect(previous.session?.startedAtMs).toBe(T + H);
      expect(c.session?.startedAtMs).toBe(T + 10 * H);
    },
  );
  it('does not infer a user-edited legacy wake-gap from its ID alone', () => {
    const c = cycle([segment('c:wake-gap', T, T + 3 * H, 'work', '真实工作')]);
    const plan = domain.planReconstruction(
      [c],
      [{ sleepAtMs: T + H, wakeAtMs: T + 2 * H, kind: 'main' }],
      T + 3 * H,
    );
    expect(plan.conflicts).toContain('c:wake-gap');
  });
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

  it('reconstructs across adjacent cycles only after explicit main and segment decisions', () => {
    const a = { ...cycle([segment('a-seg', T, T + 5 * H)], 'a'), closedAtMs: T + 5 * H };
    const b = {
      ...cycle([segment('b-seg', T + 7 * H, T + 10 * H)], 'b'),
      sleepAtMs: T + 5 * H,
      wakeAtMs: T + 7 * H,
      closedAtMs: T + 12 * H,
      unknownIntervals: [
        {
          id: 'gap',
          cycleId: 'b',
          startAtMs: T + 10 * H,
          endAtMs: T + 12 * H,
          reason: 'migration-gap' as const,
        },
      ],
    };
    const c = {
      ...cycle([segment('c-seg', T + 14 * H, T + 17 * H)], 'c'),
      sleepAtMs: T + 12 * H,
      wakeAtMs: T + 14 * H,
      closedAtMs: T + 17 * H,
    };
    const input = { sleepAtMs: T + 3 * H, wakeAtMs: T + 15 * H, kind: 'main' as const };
    const blocked = domain.planReconstruction([a, b, c], [input], T + 17 * H);
    expect(blocked.conflicts).toEqual(
      expect.arrayContaining(['a-seg', 'b-seg', 'c-seg', 'b', 'c']),
    );
    expect(blocked.cycles).toEqual([a, b, c]);
    const resolved = domain.planReconstruction(
      [a, b, c],
      [
        {
          ...input,
          resolvedMainCycleIds: ['b', 'c'],
          segmentResolutions: [
            { cycleId: 'a', segmentId: 'a-seg' },
            { cycleId: 'b', segmentId: 'b-seg' },
            { cycleId: 'c', segmentId: 'c-seg' },
          ],
        },
      ],
      T + 17 * H,
    );
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.cycles).toHaveLength(2);
    const [old, fresh] = resolved.cycles;
    expect(old.id).toBe('a');
    expect(old.closedAtMs).toBe(T + 3 * H);
    expect(old.session?.segments[0]).toMatchObject({
      id: 'a-seg',
      endAtMs: T + 3 * H,
      note: '原备注',
    });
    expect(fresh).toMatchObject({
      sleepAtMs: T + 3 * H,
      wakeAtMs: T + 15 * H,
      closedAtMs: T + 17 * H,
    });
    expect(fresh.session?.segments).toMatchObject([
      { id: 'c-seg', startAtMs: T + 15 * H, endAtMs: T + 17 * H, note: '原备注' },
    ]);
    expect(
      resolved.cycles
        .map((day) => domain.summarizeCycle(day, T + 17 * H))
        .map((s) => [s.totalSleepMs / H, s.awakeMs / H, s.unknownMs / H]),
    ).toEqual([
      [8, 3, 0],
      [12, 2, 0],
    ]);
  });

  it('moves a split note to the later surviving piece without duplicating it or changing the first ID', () => {
    const c = { ...cycle([segment('noted', T, T + 6 * H)]), closedAtMs: T + 6 * H };
    const input = { sleepAtMs: T + H, wakeAtMs: T + 3 * H, kind: 'main' as const };
    const blocked = domain.planReconstruction([c], [input], T + 6 * H);
    expect(blocked.conflictDetails).toMatchObject([
      { cycleId: c.id, segmentId: 'noted', kind: 'segment', retainedParts: ['before', 'after'] },
    ]);
    const resolved = domain.planReconstruction(
      [c],
      [
        {
          ...input,
          segmentResolutions: [{ cycleId: c.id, segmentId: 'noted', notePart: 'after' }],
        },
      ],
      T + 6 * H,
    );
    expect(resolved.conflicts).toEqual([]);
    const parts = resolved.cycles.flatMap((day) => day.session?.segments ?? []);
    expect(parts).toMatchObject([
      { id: 'noted', note: '', source: 'notification' },
      { splitFromId: 'noted', note: '原备注', source: 'notification' },
    ]);
  });

  it('preserves surviving unknown intervals and moved segment identities', () => {
    const a = { ...cycle([segment('a', T, T + 4 * H)], 'a'), closedAtMs: T + 4 * H };
    const b = {
      ...cycle([segment('b', T + 10 * H, T + 11 * H)], 'b'),
      sleepAtMs: T + 6 * H,
      wakeAtMs: T + 8 * H,
      closedAtMs: T + 12 * H,
      unknownIntervals: [
        {
          id: 'gap',
          cycleId: 'b',
          startAtMs: T + 9 * H,
          endAtMs: T + 10 * H,
          reason: 'migration-gap' as const,
        },
      ],
    };
    const plan = domain.planReconstruction(
      [a, b],
      [{ sleepAtMs: T + 5 * H, wakeAtMs: T + 8 * H, kind: 'main', resolvedMainCycleIds: ['b'] }],
      T + 12 * H,
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.cycles[0]).toEqual(a);
    expect(plan.cycles[1].unknownIntervals).toMatchObject([
      {
        id: 'gap',
        cycleId: plan.cycles[1].id,
        startAtMs: T + 9 * H,
        endAtMs: T + 10 * H,
        reason: 'migration-gap',
      },
    ]);
    expect(plan.cycles[1].session?.segments).toEqual(b.session?.segments);
  });

  it('does not overwrite a partially covered old main sleep even when acknowledged', () => {
    const c = cycle();
    const plan = domain.planReconstruction(
      [c],
      [
        {
          sleepAtMs: T - 2 * H,
          wakeAtMs: T + H,
          kind: 'main',
          resolvedMainCycleIds: [c.id],
          resolvedSegmentIds: ['a'],
        },
      ],
      T + 3 * H,
    );
    expect(plan.conflicts).toContain(c.id);
    expect(plan.conflictDetails).toContainEqual(
      expect.objectContaining({ kind: 'main-sleep', resolvable: false }),
    );
    expect(plan.cycles).toEqual([c]);
  });

  it('keeps adjacent unknown facts distinct when they are moved, without duplicate duration', () => {
    const c = {
      ...cycle([], 'c'),
      closedAtMs: T + 8 * H,
      unknownIntervals: [
        {
          id: 'first',
          cycleId: 'c',
          startAtMs: T + 4 * H,
          endAtMs: T + 5 * H,
          reason: 'migration-gap' as const,
        },
        {
          id: 'second',
          cycleId: 'c',
          startAtMs: T + 5 * H,
          endAtMs: T + 6 * H,
          reason: 'clock-uncertain' as const,
        },
      ],
    };
    const result = domain.planReconstruction(
      [c],
      [{ sleepAtMs: T + H, wakeAtMs: T + 3 * H, kind: 'main' }],
      T + 8 * H,
    );
    expect(result.conflicts).toEqual([]);
    const newCycle = result.cycles[1];
    expect(newCycle.unknownIntervals).toEqual(
      c.unknownIntervals.map((u) => ({ ...u, cycleId: newCycle.id })),
    );
    expect(domain.summarizeCycle(newCycle, T + 8 * H).unknownMs).toBe(2 * H);
  });

  it('does not treat an explicitly confirmed inferred-origin segment as automatic', () => {
    const c = cycle([{ ...segment('confirmed'), origin: 'inferred', confirmation: 'confirmed' }]);
    const plan = domain.planReconstruction(
      [c],
      [{ sleepAtMs: T + H, wakeAtMs: T + 2 * H, kind: 'main' }],
      T + 3 * H,
    );
    expect(plan.conflicts).toContain('confirmed');
  });

  it('scopes batch decisions to the supplied sleep and exposes note choices for automatically split inferred records', () => {
    const c = {
      ...cycle([{ ...segment('inferred', T, T + 8 * H), origin: 'inferred' as const }]),
      closedAtMs: T + 8 * H,
    };
    const plan = domain.planReconstruction(
      [c],
      [
        { sleepAtMs: T + 5 * H, wakeAtMs: T + 7 * H, kind: 'nap' },
        {
          sleepAtMs: T + H,
          wakeAtMs: T + 3 * H,
          kind: 'main',
          segmentResolutions: [{ cycleId: c.id, segmentId: 'inferred', notePart: 'after' }],
        },
      ],
      T + 8 * H,
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.noteChoices.map((d) => d.inputIndex)).toEqual([1, 0]);
    expect(
      plan.cycles.flatMap((day) => day.session?.segments ?? []).filter((s) => s.note),
    ).toMatchObject([{ startAtMs: T + 3 * H, endAtMs: T + 5 * H, note: '原备注' }]);
  });

  it('preserves an open unknown tail when a reviewed cycle receives a nap ending now', () => {
    const c = {
      ...cycle([], 'c'),
      closedAtMs: null,
      lifecycle: 'needs-review' as const,
      reviewBoundary: { limitAtMs: T + 24 * H, blockedAtMs: T + 24 * H, confirmations: [] },
      unknownIntervals: [
        {
          id: 'unknown',
          cycleId: 'c',
          startAtMs: T + 24 * H,
          endAtMs: null,
          reason: 'missed-recording' as const,
        },
      ],
    };
    const plan = domain.planReconstruction(
      [c],
      [{ sleepAtMs: T + 25 * H, wakeAtMs: T + 26 * H, kind: 'nap' }],
      T + 26 * H,
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.cycles[0].unknownIntervals).toMatchObject([
      { id: 'unknown', endAtMs: T + 25 * H },
      { startAtMs: T + 26 * H, endAtMs: null },
    ]);
    expect(plan.cycles[0].reviewBoundary?.blockedAtMs).toBe(T + 26 * H);
  });

  it('retains the zero-duration running tail when a nap ends at preview time', () => {
    const c = { ...cycle([segment('open', T, 0)]), closedAtMs: null };
    const plan = domain.planReconstruction(
      [c],
      [{ sleepAtMs: T + H, wakeAtMs: T + 2 * H, kind: 'nap', resolvedSegmentIds: ['open'] }],
      T + 2 * H,
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.cycles[0].session?.segments.at(-1)).toMatchObject({
      startAtMs: T + 2 * H,
      endAtMs: 0,
      category: 'work',
    });
  });

  it('does not apply a stale note destination to an untouched segment', () => {
    const c = {
      ...cycle([
        segment('preserved', T, T + H),
        { ...segment('inferred', T + H, T + 5 * H), origin: 'inferred' as const },
      ]),
      closedAtMs: T + 5 * H,
    };
    const plan = domain.planReconstruction(
      [c],
      [
        {
          sleepAtMs: T + 2 * H,
          wakeAtMs: T + 3 * H,
          kind: 'main',
          segmentResolutions: [{ cycleId: c.id, segmentId: 'preserved', notePart: 'after' }],
        },
      ],
      T + 5 * H,
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.cycles[0].session?.segments[0]).toEqual(c.session?.segments[0]);
  });

  it('adds a new main sleep across cycles that have an intervening gap without manufacturing time', () => {
    const a = { ...cycle([segment('a', T, T + 4 * H)], 'a'), closedAtMs: T + 4 * H };
    const b = {
      ...cycle([segment('b', T + 8 * H, T + 10 * H)], 'b'),
      sleepAtMs: T + 6 * H,
      wakeAtMs: T + 8 * H,
      closedAtMs: T + 10 * H,
    };
    const result = domain.planReconstruction(
      [a, b],
      [
        {
          sleepAtMs: T + 3 * H,
          wakeAtMs: T + 9 * H,
          kind: 'main',
          resolvedMainCycleIds: ['b'],
          resolvedSegmentIds: ['a', 'b'],
        },
      ],
      T + 10 * H,
    );
    expect(result.conflicts).toEqual([]);
    expect(
      result.cycles
        .map((day) => domain.summarizeCycle(day, T + 10 * H))
        .map((s) => [s.totalSleepMs / H, s.awakeMs / H, s.unknownMs / H]),
    ).toEqual([
      [8, 3, 0],
      [6, 1, 0],
    ]);
  });
});
