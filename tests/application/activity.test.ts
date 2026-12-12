import { expect, it } from 'vitest';
import {
  applyLiveState,
  createApplication,
  defaultData,
  readRestoreBackup,
  type ApplicationDeps,
  type LiveState,
  type TimerPort,
} from '../../src/application/index';
import { createRecordStore } from '../../src/infrastructure/recordStore';
import { buildCalendarDayTotals, dateKeyOfMs } from '../../src/modules/analytics/index';
import { H, segment } from '../fixtures';

const day = new Date(2026, 10, 17).getTime();
const wake = day + 10 * H;
const last = day + 12.25 * H + 27123;
const now = day + 25 * H + 1200000;
const idle: LiveState = {
  cycleId: '',
  sessionId: '',
  sleepAtMs: 0,
  wakeAtMs: 0,
  targetAtMs: 0,
  sessionStartedAtMs: 0,
  segments: [],
  status: 'idle',
  revision: 1,
  clockAnomaly: false,
  notificationsEnabled: false,
};
const ended: LiveState = {
  ...idle,
  cycleId: 'day',
  sleepAtMs: wake - 8 * H,
  wakeAtMs: wake,
  targetAtMs: wake + 16 * H,
  sessionId: 's',
  sessionStartedAtMs: wake,
  status: 'ended',
  lifecycle: 'active',
  segments: [segment('fact', wake, last)],
  unknownIntervals: [
    { id: 'gap', cycleId: 'day', reason: 'migration-gap', startAtMs: last, endAtMs: now },
  ],
  reviewBoundary: { limitAtMs: wake + 24 * H, confirmations: [] },
};
const full = readRestoreBackup({
  ...applyLiveState(defaultData(), ended, now),
  timerState: ended,
  exportScope: 'full',
  capturedAtMs: now,
});
const activity = (start: number, end: number, note = '散步') => ({
  startAtMs: day + start * H,
  endAtMs: day + end * H,
  note,
  category: 'daily',
});
async function setup(initial = idle, at = now) {
  let state = structuredClone(initial),
    exported = '',
    interrupt = false,
    race = false;
  const files = new Map<string, string>();
  const store = createRecordStore(
    {
      async read(p) {
        return files.get(p) ?? null;
      },
      async write(p, s) {
        if (interrupt && p === 'waketime/data.tmp.json') throw Error('disk');
        files.set(p, s);
      },
      async mkdir() {},
      async list() {
        return [];
      },
      async remove(p) {
        files.delete(p);
      },
    },
    () => at,
  );
  const timer = {
    isNativePlatform: true,
    async getState() {
      return structuredClone(state);
    },
    async captureBackupState() {
      return { state: structuredClone(state), capturedAtMs: at };
    },
    async replaceStateIfUnchanged({ candidate, operationId, expectedRevision }) {
      if (race) {
        race = false;
        state.segments[0].note = '通知';
        state.revision!++;
      }
      if (state.revision !== expectedRevision) throw Error('记录已变化');
      state = { ...candidate, revision: expectedRevision + 1, maintenanceOperationId: operationId };
      return structuredClone(state);
    },
    async finishMaintenance({ operationId }) {
      state = { ...state, maintenanceOperationId: '', completedOperationId: operationId };
      return structuredClone(state);
    },
  } as TimerPort;
  const open = async () => {
    const app = createApplication({
      store,
      timer,
      clock: { now: () => at },
      files: {
        async shareTextFile(_name: string, text: string) {
          exported = text;
        },
      },
    } as ApplicationDeps);
    await app.initialize();
    return app;
  };
  return {
    app: await open(),
    open,
    live: () => state,
    backup: () => readRestoreBackup(JSON.parse(exported)),
    fail: (v: boolean) => {
      interrupt = v;
    },
    race: () => {
      race = true;
    },
  };
}
it.each(['history-first', 'start-first', 'resume-backup'])(
  'preserves local edits and both days: %s',
  async (mode) => {
    const f = await setup(),
      app = f.app;
    const resume = mode === 'resume-backup';
    const plan = await app.previewRestore(
      full,
      { historyMode: 'merge', currentMode: resume ? 'resume-backup' : 'keep-local' },
      {},
      resume ? { cycleId: 'day', confirmGapAwake: false } : undefined,
    );
    await app.commitRestore(plan);
    expect(f.live().status).toBe(resume ? 'running' : 'idle');
    if (!resume) {
      await app.updateSegment('day', 'fact', { note: '本机修改', category: 'work' });
      await app.restore(full, 'merge', {});
      expect(app.getSnapshot().data.cycles[0].session!.segments[0].note).toBe('本机修改');
    }
    if (mode === 'start-first') await app.resumeLocal('day');
    await app.saveActivity(activity(14, 16));
    await app.saveActivity(activity(23.5, 24.5, '跨日'));
    if (mode === 'history-first') {
      expect(f.live().status).toBe('idle');
      await app.resumeLocal('day');
    }
    const live = f.live();
    expect(live.segments[0]).toMatchObject({
      id: 'fact',
      endAtMs: last,
      note: resume ? '原备注' : '本机修改',
    });
    expect(live.segments.at(-1)).toMatchObject({ startAtMs: now, endAtMs: 0 });
    expect(live.reviewBoundary).toEqual(ended.reviewBoundary);
    expect(live.unknownIntervals!.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
      [last, day + 14 * H],
      [day + 16 * H, day + 23.5 * H],
      [day + 24.5 * H, now],
    ]);
    const reopened = await f.open();
    const data = reopened.getSnapshot().data;
    expect(data.cycles[0].session!.segments).toEqual(live.segments);
    const totals = buildCalendarDayTotals(data.cycles, now);
    expect(totals.get(dateKeyOfMs(day))).toMatchObject({
      totalMs: 4.75 * H + 27123,
      unknownMs: 9.25 * H - 27123,
    });
    expect(totals.get(dateKeyOfMs(now))).toMatchObject({ totalMs: H / 2, unknownMs: 3000000 });
    await reopened.exportRecords('backup');
    expect(f.backup().cycles[0].session!.segments).toEqual(live.segments);
    const second = await setup();
    await second.app.restore(f.backup(), 'merge', {});
    await second.app.resumeLocal('day');
    expect(second.live().segments.slice(0, -1)).toEqual(live.segments.slice(0, -1));
    expect(second.live().unknownIntervals).toEqual(live.unknownIntervals);
    await reopened.resumeLocal('day');
    expect(f.live()).toEqual(live);
    const expected = live.segments[1];
    await expect(reopened.saveActivity(activity(12, 15), expected)).rejects.toThrow(/12:15/);
    await reopened.saveActivity(activity(13, 15), expected);
    await reopened.saveActivity(null, f.live().segments[1]);
    expect(f.live().segments.map((s) => s.id)).toEqual([
      live.segments[0].id,
      live.segments[2].id,
      live.segments[3].id,
    ]);
    expect(f.live().unknownIntervals![0]).toMatchObject({
      startAtMs: last,
      endAtMs: day + 23.5 * H,
    });
  },
);
it('keeps pause unknown, rejects a stale commit and recovers a journal without restarting', async () => {
  const f = await setup({ ...ended, unknownIntervals: [] });
  await f.app.resumeLocal('day');
  expect(f.live().unknownIntervals).toMatchObject([{ startAtMs: last, endAtMs: now }]);
  const tail = f.live().segments.at(-1);
  f.race();
  await expect(f.app.saveActivity(activity(14, 16))).rejects.toThrow('变化');
  f.fail(true);
  await expect(f.app.saveActivity(activity(14, 16))).rejects.toThrow('重新打开');
  f.fail(false);
  const app = await f.open();
  expect(app.getSnapshot().live?.segments).toEqual([
    expect.objectContaining({ note: '通知' }),
    expect.objectContaining({ note: '散步' }),
    { ...tail, seq: 3 },
  ]);
});
it('keeps independent activity without a fake sleep, then assigns it once on reconstruction', async () => {
  const f = await setup();
  await f.app.saveActivity(activity(14, 16));
  await expect(f.app.saveActivity(activity(24, 26))).rejects.toThrow('未来');
  const app = await f.open();
  expect(app.getSnapshot().data.cycles).toHaveLength(0);
  await app.exportRecords('backup');
  expect(f.backup().activities).toMatchObject([activity(14, 16)]);
  await app.exportPeriod('json', { startDate: dateKeyOfMs(day), endDate: dateKeyOfMs(day) }, now);
  const copy = await setup();
  await copy.app.restore(f.backup(), 'merge', {});
  expect(copy.app.getSnapshot().data.activities).toEqual(app.getSnapshot().data.activities);
  const plan = await app.previewReconstruction([
    { kind: 'main', sleepAtMs: wake - 8 * H, wakeAtMs: wake },
  ]);
  await app.commitReconstruction(plan);
  expect(app.getSnapshot().data.activities ?? []).toHaveLength(0);
  expect(f.live().segments).toMatchObject([activity(14, 16)]);
  expect(f.live().status).toBe('ended');
  await app.resumeLocal(f.live().cycleId);
  expect(f.live().segments.at(-1)?.startAtMs).toBe(now);
});
it('does not extend review by filling a portion of an open tail', async () => {
  const limit = wake + 24 * H;
  const f = await setup(
    {
      ...ended,
      lifecycle: 'needs-review',
      unknownIntervals: [{ ...ended.unknownIntervals![0], startAtMs: limit, endAtMs: null }],
      reviewBoundary: { limitAtMs: limit, blockedAtMs: limit, confirmations: [] },
    },
    limit + 4 * H,
  );
  await f.app.saveActivity(activity(35, 36));
  expect(f.live().reviewBoundary).toEqual({
    limitAtMs: limit,
    blockedAtMs: day + 36 * H,
    confirmations: [],
  });
  await expect(f.app.resumeLocal('day')).rejects.toThrow('安全');
  expect(f.live().status).toBe('ended');
});
it('records sleep once across a closed idle tail, preserves the post-wake fact and protects independent overlap', async () => {
  const f = await setup(idle, day + 34 * H);
  const prior = applyLiveState(
    defaultData(),
    {
      ...ended,
      unknownIntervals: [],
      segments: [
        segment('projection', wake, day + 32 * H, 'unclassified', ''),
        { ...segment('later', day + 32 * H, day + 33 * H), seq: 2 },
      ],
    },
    now,
  ).cycles[0];
  await f.app.restore(
    { cycles: [{ ...prior, closedAtMs: day + 33 * H, lifecycle: 'closed' }], categories: [] },
    'merge',
    {},
  );
  const sleep = {
    sleepAtMs: day + 23 * H,
    wakeAtMs: day + 31 * H,
    sleepDurationMs: 8 * H,
    score: 79,
  };
  expect(await f.app.beginNextCycle(sleep)).toBeUndefined();
  expect(f.live().segments.filter((s) => s.id === 'later')).toHaveLength(1);
  expect(f.app.getSnapshot().data.cycles[1].closedAtMs).toBe(sleep.sleepAtMs);
  expect(f.app.getSnapshot().data.cycles[0].sleepMetrics.score).toBe(79);
  await expect(f.app.beginNextCycle(sleep)).rejects.toThrow(/重叠|已有/);
});

it('fills exactly the remaining millisecond boundary on a closed day without touching a newer timer', async () => {
  const f = await setup({
    ...ended,
    status: 'running',
    segments: [segment('live', wake, 0)],
    unknownIntervals: [],
  });
  const earlier = structuredClone(full.cycles[0]);
  earlier.id = 'prior';
  earlier.sleepAtMs -= 24 * H;
  earlier.wakeAtMs -= 24 * H;
  earlier.closedAtMs = day;
  earlier.lifecycle = 'closed';
  earlier.session!.segments = [];
  earlier.unknownIntervals = [
    {
      id: 'u',
      cycleId: 'prior',
      reason: 'migration-gap',
      startAtMs: earlier.wakeAtMs,
      endAtMs: day,
    },
  ];
  await f.app.restore({ cycles: [earlier], categories: [] }, 'merge', {});
  const before = structuredClone(f.live());
  await f.app.saveActivity(activity(-14, 0));
  expect(f.app.getSnapshot().data.cycles[1].unknownIntervals).toEqual([]);
  expect(f.live()).toEqual(before);
  await expect(f.app.saveActivity(activity(-1, 0))).rejects.toThrow('重叠');
  await expect(f.app.saveActivity(activity(3, 4))).rejects.toThrow('主睡眠');
  expect((await f.open()).getSnapshot().data.cycles[1].session!.segments).toHaveLength(1);
});
it('does not turn an imported ended gap into unclassified time or overwrite a closed local edit on merge', async () => {
  const f = await setup();
  const c = structuredClone(full.cycles[0]);
  c.unknownIntervals = [];
  await f.app.restore({ ...full, cycles: [c] }, 'merge', {});
  expect(f.app.getSnapshot().data.cycles[0].unknownIntervals![0].startAtMs).toBe(last);
  const copy = await setup();
  c.closedAtMs = last;
  c.lifecycle = 'closed';
  await copy.app.restore({ cycles: [c], categories: [] }, 'merge', {});
  await copy.app.updateSegment('day', 'fact', { note: 'edit', category: 'work' });
  const plan = await copy.app.previewRestore(
    { cycles: [c], categories: [] },
    { historyMode: 'merge', currentMode: 'keep-local' },
    {},
  );
  expect(plan.candidate.cycles[0].session!.segments[0].note).toBe('edit');
});
it('assigns earlier detached history at the next real bedtime, never erasing independent facts', async () => {
  const f = await setup();
  const older = structuredClone(full.cycles[0]);
  older.id = 'earlier';
  older.sleepAtMs -= 24 * H;
  older.wakeAtMs -= 24 * H;
  older.session!.segments = [];
  older.unknownIntervals = [
    {
      id: 'old',
      cycleId: 'earlier',
      startAtMs: older.wakeAtMs,
      endAtMs: null,
      reason: 'missed-recording',
    },
  ];
  older.lifecycle = 'needs-review';
  await f.app.restore({ ...full, cycles: [older, ...full.cycles] }, 'merge', {});
  await f.app.resumeLocal('day');
  expect(f.app.getSnapshot().data.cycles[1].closedAtMs).toBe(wake - 8 * H);
  expect(f.live().cycleId).toBe('day');
});
it('requires review for sleep across an independent partially overlapping correction, including same-day onset', async () => {
  const f = await setup();
  await f.app.restore(full, 'merge', {});
  await f.app.saveActivity(activity(14, 16));
  const input = { sleepAtMs: day + 15 * H, wakeAtMs: day + 18 * H, sleepDurationMs: 3 * H };
  const before = structuredClone(f.app.getSnapshot().data);
  const review = await f.app.beginNextCycle(input);
  expect(review?.conflicts[0].note).toBe('散步');
  expect(f.app.getSnapshot().data).toEqual(before);
  expect(f.live().status).toBe('idle');
  await f.app.beginNextCycle(input, review || undefined);
  expect(f.app.getSnapshot().data.cycles[1].session!.segments.at(-1)).toMatchObject({
    note: '散步',
    endAtMs: input.sleepAtMs,
  });
});

it('edits classified facts under review with the gate and remaining interval intact', async () => {
  const f = await setup({
    ...ended,
    lifecycle: 'needs-review',
    reviewBoundary: { limitAtMs: wake + 24 * H, blockedAtMs: last, confirmations: [] },
    unknownIntervals: [{ ...ended.unknownIntervals![0], endAtMs: null }],
  });
  await f.app.saveActivity(activity(14, 16));
  await f.app.updateSegment('day', 'fact', { note: '保留', category: 'daily' });
  expect(f.live().segments[0].note).toBe('保留');
  expect(f.live().reviewBoundary).toEqual({
    limitAtMs: wake + 24 * H,
    blockedAtMs: day + 16 * H,
    confirmations: [],
  });
  expect(f.live().status).toBe('ended');
  await f.app.saveActivity(null, f.live().segments[1]);
  expect(f.live().unknownIntervals).toMatchObject([{ startAtMs: last, endAtMs: null }]);
  expect(f.live().reviewBoundary!.blockedAtMs).toBe(last);
});
it('does not let a partial file, clock anomaly, or over-limit timer start via local history', async () => {
  for (const backup of [
    { ...full, partial: true as const, complete: false },
    { ...full, timerState: { ...ended, clockAnomaly: true } },
  ]) {
    const f = await setup();
    await f.app.restore(backup, 'merge', {});
    await expect(f.app.resumeLocal('day')).rejects.toThrow();
    expect(f.live().status).toBe('idle');
  }
  const f = await setup(idle, wake + 25 * H);
  await f.app.restore(full, 'merge', {});
  await expect(f.app.resumeLocal('day')).rejects.toThrow('安全');
  await f.app.reviewLocal('day');
  expect(f.live().status).toBe('ended');
  expect(f.live().lifecycle).toBe('needs-review');
  expect(f.live().reviewBoundary?.limitAtMs).toBe(wake + 24 * H);
});
it('keeps the pause before bedtime unknown when recording sleep normally', async () => {
  const f = await setup({ ...ended, unknownIntervals: [] });
  await f.app.beginNextCycle({
    sleepAtMs: day + 17 * H,
    wakeAtMs: day + 25 * H,
    sleepDurationMs: 8 * H,
  });
  expect(f.app.getSnapshot().data.cycles[1].unknownIntervals).toMatchObject([
    { startAtMs: last, endAtMs: day + 17 * H },
  ]);
  expect(f.live().segments[0].startAtMs).toBe(day + 25 * H);
});
it('rejects replacing a running tail and preserves a closed and open unknown across a partial fill', async () => {
  const f = await setup(
    {
      ...ended,
      status: 'running',
      segments: [...ended.segments, { ...segment('live', now, 0), seq: 2 }],
    },
    now + H,
  );
  await expect(f.app.saveActivity(activity(25, 26))).rejects.toThrow('已有活动');
  await f.app.saveActivity({ startAtMs: last, endAtMs: now, category: 'unclassified', note: '' });
  expect(f.live().unknownIntervals).toEqual([]);
  expect(f.live().segments[1].startAtMs).toBe(last);
  await f.app.saveActivity(null, f.live().segments[1]);
  expect(f.live().unknownIntervals).toMatchObject([{ startAtMs: last, endAtMs: now }]);
});

it('does not claim the unobserved tail from an earlier history-only import at its export timestamp', async () => {
  const f = await setup();
  const c = structuredClone(full.cycles[0]);
  c.lifecycle = 'needs-review';
  c.unknownIntervals = [
    {
      id: 'day:not-resumed',
      cycleId: 'day',
      reason: 'migration-gap',
      startAtMs: now,
      endAtMs: null,
    },
  ];
  await f.app.restore({ cycles: [c], categories: [] }, 'merge', {});
  await f.app.saveActivity(activity(14, 16));
  await f.app.resumeLocal('day');
  expect(f.live().unknownIntervals?.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
    [last, day + 14 * H],
    [day + 16 * H, now],
  ]);
});
it('rejects an untrusted future observation and preserves a detached zero-time note', async () => {
  const f = await setup();
  const c = structuredClone(full.cycles[0]);
  c.unknownIntervals = [{ ...ended.unknownIntervals![0], endAtMs: now + H }];
  await f.app.restore({ ...full, cycles: [c], capturedAtMs: now + H }, 'merge', {});
  await expect(f.app.resumeLocal('day')).rejects.toThrow();
  expect(f.live()).toEqual(idle);
  const g = await setup();
  const open = structuredClone(full.cycles[0]);
  open.session!.status = 'running';
  open.session!.segments.push({
    ...segment('intent', now, 0, 'work', 'keep'),
    seq: 2,
    confirmation: 'confirmed',
  });
  await g.app.restore({ ...full, cycles: [open] }, 'merge', {});
  await g.app.resumeLocal('day');
  expect(g.live().segments.at(-1)).toMatchObject({
    id: 'intent',
    note: 'keep',
    startAtMs: now,
    endAtMs: 0,
  });
});
it('rejects a conflicting later independent activity before a native sleep commit', async () => {
  const f = await setup();
  await f.app.saveActivity(activity(14, 16));
  await expect(
    f.app.beginNextCycle({
      sleepAtMs: day + 12 * H,
      wakeAtMs: day + 18 * H,
      sleepDurationMs: 6 * H,
    }),
  ).rejects.toThrow(/14:00/);
  expect(f.live()).toEqual(idle);
  await f.app.beginNextCycle({ sleepAtMs: day + 2 * H, wakeAtMs: wake, sleepDurationMs: 8 * H });
  expect(f.live().unknownIntervals).toMatchObject([
    { startAtMs: wake, endAtMs: day + 14 * H },
    { startAtMs: day + 16 * H, endAtMs: now },
  ]);
  expect(f.live().segments[0].note).toBe('散步');
});

it('can resume after exporting a partially filled history-only tail before starting the clock', async () => {
  const f = await setup();
  const original = { ...ended, unknownIntervals: [] };
  const backup = readRestoreBackup({
    ...applyLiveState(defaultData(), original, now),
    timerState: original,
    exportScope: 'full',
    capturedAtMs: now,
  });
  await f.app.restore(backup, 'merge', {});
  await f.app.saveActivity(activity(14, 16));
  await f.app.exportRecords('backup');
  const copy = await setup();
  await copy.app.restore(f.backup(), 'merge', {});
  await copy.app.resumeLocal('day');
  const ids = copy.live().unknownIntervals!.map((u) => u.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(copy.live().unknownIntervals!.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
    [last, day + 14 * H],
    [day + 16 * H, now],
  ]);
});

it('retains a note created exactly at capture when resuming later, without claiming the gap', async () => {
  const f = await setup(idle, now + H);
  const c = structuredClone(full.cycles[0]);
  c.session!.status = 'running';
  c.session!.segments.push({
    ...segment('intent', now, 0, 'work', 'keep'),
    seq: 2,
    confirmation: 'confirmed',
  });
  await f.app.restore({ ...full, cycles: [c] }, 'merge', {});
  await f.app.saveActivity(activity(14, 16));
  await f.app.resumeLocal('day');
  expect(f.live().segments.at(-1)).toMatchObject({
    id: 'intent',
    note: 'keep',
    category: 'work',
    startAtMs: now + H,
    endAtMs: 0,
  });
  expect(f.live().unknownIntervals!.at(-1)).toMatchObject({ startAtMs: now, endAtMs: now + H });
});
