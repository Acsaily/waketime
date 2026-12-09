import { describe, expect, it } from 'vitest';
import { defaultData, readRestoreBackup } from '../../src/application/index';
import { cycle, segment, T, H } from '../fixtures';
import * as restore from '../../src/application/restore';
import type { LiveState } from '../../src/application/index';

const idle: LiveState = {
  cycleId: '',
  sleepAtMs: 0,
  wakeAtMs: 0,
  targetAtMs: 0,
  status: 'idle',
  sessionId: '',
  sessionStartedAtMs: 0,
  notificationsEnabled: true,
  clockAnomaly: false,
  segments: [],
  revision: 3,
};
const old = {
  ...cycle([segment('fact', T, T + H), { ...segment('tail', T + H, 0), seq: 2 }]),
  closedAtMs: null,
};
const backup = readRestoreBackup(
  { ...defaultData(), schemaVersion: 3, exportedAtMs: T + 2 * H, cycles: [old] },
  () => T + 4 * H,
);

describe('legacy explicit portable reconstruction', () => {
  it('preserves known boundary and note, and leaves the entire migration gap unknown', () => {
    const plan = restore.previewRestore(
      defaultData(),
      idle,
      backup,
      { historyMode: 'merge', currentMode: 'resume-backup' },
      {},
      T + 4 * H,
      { cycleId: old.id, confirmGapAwake: false },
    );
    expect(plan.nativeCandidate?.cycleId).toBe(old.id);
    expect(plan.nativeCandidate?.segments[0]).toMatchObject(old.session!.segments[0]);
    expect(plan.nativeCandidate?.segments[1]).toMatchObject({ id: 'tail', endAtMs: T + 2 * H });
    expect(plan.nativeCandidate?.unknownIntervals).toMatchObject([
      { startAtMs: T + 2 * H, endAtMs: T + 4 * H, reason: 'migration-gap' },
    ]);
    expect(plan.nativeCandidate?.segments.at(-1)?.startAtMs).toBe(T + 4 * H);
    expect(plan.quickConfirmation).toBe(false);
  });
  it.each([0, 300_000, 300_001])('full backup gap %i uses explicit short-gap threshold', (gap) => {
    const capturedAtMs = T + 2 * H;
    const running: LiveState = {
      ...idle,
      ...{
        cycleId: old.id,
        sleepAtMs: old.sleepAtMs,
        wakeAtMs: old.wakeAtMs,
        targetAtMs: old.targetAtMs,
        status: 'running' as const,
        sessionId: old.session!.id,
        sessionStartedAtMs: old.session!.startedAtMs,
        segments: old.session!.segments,
      },
    };
    const full = readRestoreBackup(
      { ...defaultData(), exportScope: 'full', capturedAtMs, cycles: [old], timerState: running },
      () => capturedAtMs + gap,
    );
    expect(full.complete).toBe(true);
    expect(full.partial).toBeUndefined();
    const plan = restore.previewRestore(
      defaultData(),
      idle,
      full,
      { historyMode: 'merge', currentMode: 'resume-backup' },
      {},
      capturedAtMs + gap,
      { cycleId: old.id, confirmGapAwake: false },
    );
    expect(plan.quickConfirmation).toBe(gap <= 300_000);
    expect(
      plan.nativeCandidate?.unknownIntervals?.reduce((sum, u) => sum + u.endAtMs! - u.startAtMs, 0),
    ).toBe(gap);
  });
  it('rejects a claimed idle full backup that contains active timer facts', () => {
    expect(() =>
      readRestoreBackup({
        ...defaultData(),
        exportScope: 'full',
        capturedAtMs: T + H,
        timerState: { ...idle, cycleId: old.id, segments: old.session!.segments },
        cycles: [old],
      }),
    ).toThrow('完整备份');
  });
  it('no-resume keeps already observed local tail through confirmation time', () => {
    const live: LiveState = {
      ...idle,
      cycleId: old.id,
      sleepAtMs: old.sleepAtMs,
      wakeAtMs: old.wakeAtMs,
      targetAtMs: old.targetAtMs,
      status: 'running',
      sessionId: old.session!.id,
      sessionStartedAtMs: T,
      segments: old.session!.segments,
    };
    const local = { ...defaultData(), cycles: [old] };
    const plan = restore.previewRestore(
      local,
      live,
      backup,
      { historyMode: 'merge', currentMode: 'no-resume' },
      {},
      T + 4 * H,
    );
    expect(plan.nativeCandidate?.status).toBe('idle');
    expect(plan.candidate.cycles[0].unknownIntervals?.at(-1)).toMatchObject({
      startAtMs: T + 4 * H,
      endAtMs: null,
    });
  });
  it.each(['running', 'ended'] as const)(
    'same-ID %s local state requires explicit choice, uses backup without splicing',
    (status) => {
      const local = {
        ...old,
        session: {
          ...old.session!,
          status,
          segments: [{ ...old.session!.segments[0], note: 'local only' }],
        },
      };
      const live: LiveState = {
        ...idle,
        cycleId: local.id,
        sleepAtMs: local.sleepAtMs,
        wakeAtMs: local.wakeAtMs,
        targetAtMs: local.targetAtMs,
        status,
        sessionId: local.session.id,
        sessionStartedAtMs: T,
        segments: local.session.segments,
      };
      const data = { ...defaultData(), cycles: [local] };
      const intent = { historyMode: 'merge', currentMode: 'resume-backup' } as const;
      expect(() =>
        restore.previewRestore(data, live, backup, intent, {}, T + 4 * H, {
          cycleId: old.id,
          confirmGapAwake: false,
        }),
      ).toThrow();
      const plan = restore.previewRestore(data, live, backup, intent, {}, T + 4 * H, {
        cycleId: old.id,
        confirmGapAwake: false,
        localConflict: 'backup',
      });
      expect(plan.nativeCandidate?.segments[0].note).toBe(old.session!.segments[0].note);
      expect(plan.candidate.cycles).toHaveLength(1);
      expect(plan.before.cycles[0].session?.segments[0].note).toBe('local only');
    },
  );
  it('requires explicit decision for other overlapping historic cycles and keeps the old checkpoint', () => {
    const overlap = { ...cycle([segment('other-fact', T, T + H)], 'other'), closedAtMs: T + 2 * H };
    const local = { ...defaultData(), cycles: [overlap] };
    const intent = { historyMode: 'merge', currentMode: 'resume-backup' } as const;
    expect(() =>
      restore.previewRestore(local, idle, backup, intent, {}, T + 4 * H, {
        cycleId: old.id,
        confirmGapAwake: false,
      }),
    ).toThrow('其他周期');
    const plan = restore.previewRestore(local, idle, backup, intent, {}, T + 4 * H, {
      cycleId: old.id,
      confirmGapAwake: false,
      discardConflictingCycleIds: ['other'],
    });
    expect(plan.candidate.cycles.map((c) => c.id)).toEqual([old.id]);
    expect(plan.checkpoint?.cycles).toEqual([overlap]);
  });
  it('does not infer the tail when a legacy file has no capture time', () => {
    const incomplete = readRestoreBackup(
      { ...defaultData(), schemaVersion: 3, cycles: [old] },
      () => T + 4 * H,
    );
    const plan = restore.previewRestore(
      defaultData(),
      idle,
      incomplete,
      { historyMode: 'merge', currentMode: 'resume-backup' },
      {},
      T + 4 * H,
      { cycleId: old.id, confirmGapAwake: false },
    );
    expect(plan.nativeCandidate?.unknownIntervals?.at(-1)).toMatchObject({
      startAtMs: T + H,
      endAtMs: T + 4 * H,
    });
    expect(plan.quickConfirmation).toBe(false);
    const manual = restore.previewRestore(
      defaultData(),
      idle,
      incomplete,
      { historyMode: 'merge', currentMode: 'resume-backup' },
      {},
      T + 4 * H,
      { cycleId: old.id, confirmGapAwake: false, knownThroughMs: T + 2 * H },
    );
    expect(manual.nativeCandidate?.segments[1]).toMatchObject({ id: 'tail', endAtMs: T + 2 * H });
  });
  it('over-limit legacy candidate can be restored in review without claiming new awake time', () => {
    const plan = restore.previewRestore(
      defaultData(),
      idle,
      backup,
      { historyMode: 'merge', currentMode: 'resume-backup' },
      {},
      T + 30 * H,
      { cycleId: old.id, confirmGapAwake: false },
    );
    expect(plan.nativeCandidate?.lifecycle).toBe('needs-review');
    expect(plan.nativeCandidate?.status).toBe('ended');
    expect(plan.nativeCandidate?.unknownIntervals?.at(-1)).toMatchObject({
      startAtMs: T + 2 * H,
      endAtMs: null,
    });
  });
  it('never permits a partial export to replace native state', () => {
    expect(() =>
      restore.previewRestore(
        defaultData(),
        idle,
        { ...backup, partial: true },
        { historyMode: 'merge', currentMode: 'resume-backup' },
        {},
        T + 4 * H,
        { cycleId: old.id, confirmGapAwake: false },
      ),
    ).toThrow();
  });
});
