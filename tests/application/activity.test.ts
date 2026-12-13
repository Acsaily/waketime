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
import { summarizeCycle } from '../../src/modules/time-tracking/index';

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
    async startCycle({ cycleId, sleepAtMs, wakeAtMs }) {
      state = {
        ...ended,
        cycleId,
        wakeAtMs,
        sleepAtMs,
        status: 'running',
        sessionStartedAtMs: at,
        targetAtMs: sleepAtMs + 24 * H,
        reviewBoundary: { limitAtMs: wakeAtMs + 24 * H, confirmations: [] },
        segments: [segment('first', wakeAtMs, 0)],
        unknownIntervals: [],
        revision: state.revision! + 1,
      };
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
const cutoff = day + 22 * H;
const bedtime = day + 23 * H;
const morning = day + 32 * H;
const submit = morning + H / 4;
const mainSleep = { sleepAtMs: bedtime, wakeAtMs: morning, sleepDurationMs: 9 * H };
function atCutoff(limit = cutoff): LiveState {
  const woke = limit - 24 * H;
  return {
    ...ended,
    wakeAtMs: woke,
    sleepAtMs: woke - 8 * H,
    targetAtMs: limit - 8 * H,
    sessionStartedAtMs: woke,
    lifecycle: 'needs-review',
    reviewBoundary: { limitAtMs: limit, blockedAtMs: limit, confirmations: [] },
    segments: [
      {
        ...segment('work', woke, day + 21 * H, 'work', '完成事项'),
        origin: 'explicit',
        confirmation: 'confirmed',
      },
      {
        ...segment('tail', day + 21 * H, limit, 'unclassified', ''),
        seq: 2,
        source: 'app',
        origin: 'inferred',
        confirmation: 'inferred',
      },
    ],
    unknownIntervals: [
      {
        id: `day:unknown:${limit}`,
        cycleId: 'day',
        startAtMs: limit,
        endAtMs: null,
        reason: 'missed-recording',
      },
    ],
  };
}

it.each(['manual', 'duration'])(
  'settles a night after an automatic cutoff from wake, including backup and reopening: %s',
  async (mode) => {
    const initial = atCutoff();
    const f = await setup(initial, submit);
    await f.app.updateSleepMetrics('day', {
      sleepMetrics: { score: 78, reportedTotalMs: 8 * H, note: '旧睡眠' },
      screenshotPath: 'sleep-shots/synthetic.png',
    });
    const input = {
      ...mainSleep,
      ...(mode === 'duration' ? { sleepAtMs: undefined } : {}),
      score: 85,
      note: '新睡眠',
    };
    expect(await f.app.beginNextCycle(input, undefined, 'day')).toBeUndefined();
    const reopened = await f.open();
    const data = reopened.getSnapshot().data;
    const [fresh, old] = data.cycles;
    expect(old).toMatchObject({
      closedAtMs: bedtime,
      lifecycle: 'closed',
      reviewBoundary: { limitAtMs: cutoff },
      screenshotPath: 'sleep-shots/synthetic.png',
      sleepMetrics: { score: 78, note: '旧睡眠' },
    });
    expect(old.session!.segments).toEqual(initial.segments);
    expect(old.unknownIntervals).toEqual([{ ...initial.unknownIntervals![0], endAtMs: bedtime }]);
    expect(f.live()).toMatchObject({
      status: 'running',
      sessionStartedAtMs: morning,
      reviewBoundary: { limitAtMs: morning + 24 * H },
      unknownIntervals: [],
      segments: [{ startAtMs: morning, endAtMs: 0, category: 'unclassified' }],
    });
    expect(fresh.session!.segments).toEqual(f.live().segments);
    expect(fresh.sleepMetrics).toMatchObject({ score: 85, note: '新睡眠' });
    expect(summarizeCycle(old, submit)).toMatchObject({ awakeMs: 24 * H, unknownMs: H });
    expect(summarizeCycle(fresh, submit)).toMatchObject({
      totalSleepMs: 9 * H,
      awakeMs: H / 4,
      unknownMs: 0,
    });
    const totals = buildCalendarDayTotals(data.cycles, submit);
    expect(totals.get(dateKeyOfMs(day))).toMatchObject({
      totalMs: 22 * H,
      sleepMs: H,
      unknownMs: H,
    });
    expect(totals.get(dateKeyOfMs(morning))).toMatchObject({
      totalMs: H / 4,
      sleepMs: 8 * H,
      unknownMs: 0,
    });
    await reopened.exportRecords('backup');
    const copy = await setup(idle, submit);
    const plan = await copy.app.previewRestore(
      f.backup(),
      { historyMode: 'merge', currentMode: 'resume-backup' },
      {},
      { cycleId: fresh.id, confirmGapAwake: false },
    );
    await copy.app.commitRestore(plan);
    const restored = (await copy.open()).getSnapshot().data;
    expect(restored.cycles[1].unknownIntervals).toEqual(old.unknownIntervals);
    expect(summarizeCycle(restored.cycles[0], submit)).toMatchObject({
      awakeMs: H / 4,
      unknownMs: 0,
    });
    expect(copy.live().segments.filter((s) => !s.endAtMs)).toHaveLength(1);
    expect(copy.live().reviewBoundary?.limitAtMs).toBe(morning + 24 * H);
    await expect(reopened.beginNextCycle(input, undefined, 'day')).rejects.toThrow('周期已变化');
    expect(f.live().segments).toEqual(fresh.session!.segments);
  },
);

it.each([bedtime - 1, bedtime, bedtime + 1, morning - 1, morning, morning + 1])(
  'respects the exact millisecond boundary of cutoff %i',
  async (limit) => {
    const f = await setup(atCutoff(limit), submit);
    await f.app.beginNextCycle(mainSleep);
    const [fresh, old] = f.app.getSnapshot().data.cycles;
    expect(old.unknownIntervals?.map((u) => [u.startAtMs, u.endAtMs])).toEqual(
      limit < bedtime ? [[limit, bedtime]] : [],
    );
    expect(old.session!.segments.at(-1)!.endAtMs).toBe(Math.min(limit, bedtime));
    expect(fresh.unknownIntervals).toEqual([]);
    expect(fresh.session!.segments).toMatchObject([{ startAtMs: morning, endAtMs: 0 }]);
  },
);

it('retains only pre-sleep gaps after partial backfill and a concurrent revision change', async () => {
  const f = await setup(atCutoff(), submit);
  const start = cutoff + 600123,
    end = bedtime - 900321;
  await f.app.saveActivity({ startAtMs: start, endAtMs: end, note: '读书', category: 'daily' });
  expect(f.live().reviewBoundary).toMatchObject({ limitAtMs: cutoff, blockedAtMs: end });
  await expect(f.app.resumeLocal('day')).rejects.toThrow('安全');
  f.race();
  await f.app.beginNextCycle(mainSleep);
  const [fresh, old] = (await f.open()).getSnapshot().data.cycles;
  expect(old.session!.segments[0].note).toBe('通知');
  expect(old.session!.segments.at(-1)).toMatchObject({
    backfilled: true,
    startAtMs: start,
    endAtMs: end,
    note: '读书',
  });
  expect(old.unknownIntervals!.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
    [cutoff, start],
    [end, bedtime],
  ]);
  expect(fresh.session!.segments).toMatchObject([{ startAtMs: morning, endAtMs: 0 }]);
  expect(fresh.unknownIntervals).toEqual([]);
});

it('recovers the wake-anchored rollover from the native commit without duplicating an activity or an interval', async () => {
  const f = await setup(atCutoff(), submit);
  await f.app.saveActivity(activity(22, 22.25, '晚餐'));
  await f.app.saveActivity(activity(22.5, 22.75, '散步'));
  f.fail(true);
  await expect(f.app.beginNextCycle(mainSleep, undefined, 'day')).rejects.toThrow('重新打开');
  expect(f.live().segments).toMatchObject([{ startAtMs: morning, endAtMs: 0 }]);
  const id = f.live().segments[0].id;
  f.fail(false);
  const opened = await f.open();
  const [fresh, old] = opened.getSnapshot().data.cycles;
  expect(fresh.session!.segments).toMatchObject([{ id, startAtMs: morning, endAtMs: 0 }]);
  expect(fresh.unknownIntervals).toEqual([]);
  expect(old.session!.segments.slice(-2).map((s) => s.note)).toEqual(['晚餐', '散步']);
  expect(old.unknownIntervals!.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
    [day + 22.25 * H, day + 22.5 * H],
    [day + 22.75 * H, bedtime],
  ]);
  expect((await f.open()).getSnapshot().data.cycles).toEqual([fresh, old]);
});

it('does not erase the gaps on either side of a real post-wake backfill', async () => {
  const f = await setup(atCutoff(), submit);
  const start = morning + 120001,
    end = morning + 360002;
  await f.app.saveActivity({ startAtMs: start, endAtMs: end, note: '早餐', category: 'daily' });
  await f.app.beginNextCycle(mainSleep);
  expect(f.live().segments).toMatchObject([
    { startAtMs: start, endAtMs: end, note: '早餐' },
    { startAtMs: submit, endAtMs: 0 },
  ]);
  expect(f.live().unknownIntervals!.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
    [morning, start],
    [end, submit],
  ]);
  expect(summarizeCycle((await f.open()).getSnapshot().data.cycles[0], submit).awakeMs).toBe(
    end - start,
  );
});

it.each(['clock', 'nap', 'earlier pause', 'bounded'] as const)(
  'does not erase %s evidence by matching the cutoff time alone',
  async (kind) => {
    const frozen = atCutoff();
    const gap = frozen.unknownIntervals![0];
    if (kind === 'clock') {
      gap.reason = 'clock-uncertain';
      frozen.clockAnomaly = true;
    }
    if (kind === 'nap') {
      frozen.reviewBoundary!.blockedDuringNap = true;
      frozen.segments[1].category = 'sleep';
    }
    if (kind === 'earlier pause') {
      gap.startAtMs -= 1;
      frozen.segments[1].endAtMs = gap.startAtMs;
      frozen.reviewBoundary!.blockedAtMs = gap.startAtMs;
    }
    if (kind === 'bounded') gap.endAtMs = morning + 12345;
    const f = await setup(frozen, submit);
    await f.app.beginNextCycle(mainSleep);
    const until = gap.endAtMs ?? submit;
    expect(f.live().unknownIntervals).toMatchObject([
      { reason: gap.reason, startAtMs: morning, endAtMs: until },
    ]);
    expect(f.live().segments).toMatchObject([{ startAtMs: until, endAtMs: 0 }]);
  },
);

it('keeps the real stop after wake even when the old safety limit was reached during the pause', async () => {
  const limit = morning + 420000;
  const stopped = morning + 60001;
  const prior = atCutoff(limit);
  prior.segments[1].endAtMs = stopped;
  prior.unknownIntervals!.unshift({
    id: 'pause',
    cycleId: 'day',
    startAtMs: stopped,
    endAtMs: limit,
    reason: 'missed-recording',
  });
  const f = await setup(prior, submit);
  await f.app.beginNextCycle(mainSleep);
  expect(f.live().segments).toMatchObject([
    { startAtMs: morning, endAtMs: stopped },
    { startAtMs: submit, endAtMs: 0 },
  ]);
  expect(f.live().unknownIntervals!.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
    [stopped, limit],
    [limit, submit],
  ]);
});

it('retains confirmation boundaries and resumes at wake after a history-only frozen backup', async () => {
  const old = atCutoff();
  const confirmation = { startAtMs: cutoff - 2 * H, endAtMs: cutoff - H, resumeAtMs: cutoff - H };
  old.reviewBoundary!.confirmations = [confirmation];
  const first = await setup(old, submit);
  await first.app.exportRecords('backup');
  const copy = await setup(idle, submit);
  await copy.app.restore(first.backup(), 'merge', {});
  expect(copy.live().status).toBe('idle');
  await copy.app.beginNextCycle(mainSleep);
  const [fresh, prior] = (await copy.open()).getSnapshot().data.cycles;
  expect(prior.reviewBoundary).toEqual({ limitAtMs: cutoff, confirmations: [confirmation] });
  expect(prior.unknownIntervals).toMatchObject([{ startAtMs: cutoff, endAtMs: bedtime }]);
  expect(fresh.session!.segments).toMatchObject([{ startAtMs: morning, endAtMs: 0 }]);
  expect(fresh.reviewBoundary).toEqual({ limitAtMs: morning + 24 * H, confirmations: [] });
});

it.each([false, true])(
  'does not infer a moved cutoff across an independent post-limit fact (later edit %s)',
  async (edit) => {
    const initial = atCutoff();
    const end = cutoff + 10000;
    initial.segments.push({
      ...segment('confirmed', cutoff, end, 'work', '保留'),
      seq: 3,
      origin: 'explicit',
      confirmation: 'confirmed',
    });
    initial.reviewBoundary!.blockedAtMs = end;
    initial.unknownIntervals![0].startAtMs = end;
    const f = await setup(initial, submit);
    if (edit) await f.app.saveActivity(activity(22.25, 22.5));
    await f.app.beginNextCycle(mainSleep);
    expect(f.live().unknownIntervals).toMatchObject([{ startAtMs: morning, endAtMs: submit }]);
    expect(f.live().segments).toMatchObject([{ startAtMs: submit, endAtMs: 0 }]);
  },
);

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

const nextWake = day + 34 * H;
const afternoon = day + 40 * H;
const night = { sleepAtMs: day + 26 * H, wakeAtMs: nextWake, sleepDurationMs: 8 * H };

it('removes undone global time on first start, keeping only the part before bedtime through restore', async () => {
  const f = await setup(idle, afternoon);
  await f.app.saveActivity(activity(25, 30));
  await f.app.saveActivity(activity(28, 30), f.app.getSnapshot().data.activities![0]);
  await f.app.saveActivity(null, f.app.getSnapshot().data.activities![0]);
  await f.app.exportRecords('backup');
  const stale = f.backup();
  expect(stale.unknownIntervals).toMatchObject([
    { startAtMs: day + 25 * H, endAtMs: day + 30 * H },
  ]);
  await f.app.startCycle(night);
  const expected = [{ startAtMs: day + 25 * H, endAtMs: night.sleepAtMs }];
  expect(f.app.getSnapshot().data.unknownIntervals).toMatchObject(expected);
  const reopened = await f.open();
  await reopened.exportRecords('backup');
  expect(f.backup().unknownIntervals).toMatchObject(expected);
  const copy = await setup(idle, afternoon);
  await copy.app.restore(f.backup(), 'merge', {});
  await copy.app.restore(stale, 'merge', {});
  const data = (await copy.open()).getSnapshot().data;
  expect(data.unknownIntervals).toMatchObject(expected);
  expect(
    buildCalendarDayTotals(
      data.cycles,
      afternoon,
      data.unknownIntervals,
      afternoon,
      data.activities,
    ).get(dateKeyOfMs(afternoon)),
  ).toMatchObject({ sleepMs: 8 * H, totalMs: 6 * H, unknownMs: H });
});

it.each(['first', 'subsequent'])(
  'keeps the post-wake portion of an undone independent activity on %s sleep',
  async (mode) => {
    const f = await setup(idle, afternoon);
    if (mode === 'subsequent') {
      const c = { ...full.cycles[0], closedAtMs: last, unknownIntervals: [] };
      await f.app.restore({ cycles: [c], categories: [] }, 'merge', {});
    }
    await f.app.saveActivity(activity(33, 36));
    await f.app.saveActivity(null, f.app.getSnapshot().data.activities![0]);
    if (mode === 'first') await f.app.startCycle(night);
    else await f.app.beginNextCycle(night);
    const reopened = await f.open();
    const data = reopened.getSnapshot().data;
    expect(data.unknownIntervals).toEqual([]);
    expect(data.cycles[0].unknownIntervals).toMatchObject([
      { cycleId: data.cycles[0].id, startAtMs: nextWake, endAtMs: nextWake + 2 * H },
    ]);
    expect(f.live().unknownIntervals).toEqual(data.cycles[0].unknownIntervals);
    expect(f.live().segments).toMatchObject([{ startAtMs: nextWake + 2 * H, endAtMs: 0 }]);
    expect(
      buildCalendarDayTotals(data.cycles, afternoon, data.unknownIntervals).get(
        dateKeyOfMs(afternoon),
      ),
    ).toMatchObject({ sleepMs: 8 * H, totalMs: 4 * H, unknownMs: 2 * H });
    await reopened.exportRecords('backup');
    expect(f.backup().cycles[0].unknownIntervals).toEqual(f.live().unknownIntervals);
  },
);

it('splits a restored global gap around a closed cycle and an independent activity only once', async () => {
  const f = await setup(idle, afternoon);
  const c = { ...full.cycles[0], closedAtMs: last, unknownIntervals: [] };
  await f.app.restore({ cycles: [c], categories: [] }, 'merge', {});
  await f.app.saveActivity(activity(14, 16));
  const oldBackup = readRestoreBackup({
    ...defaultData(),
    unknownIntervals: [
      {
        id: 'older',
        cycleId: null,
        reason: 'missed-recording',
        startAtMs: day,
        endAtMs: day + 30 * H,
      },
    ],
  });
  await f.app.restore(oldBackup, 'merge', {});
  const initial = f.app.getSnapshot().data.unknownIntervals;
  await f.app.restore(oldBackup, 'merge', {});
  expect(f.app.getSnapshot().data.unknownIntervals).toEqual(initial);
  const before = f.app.getSnapshot().data;
  expect(before.unknownIntervals?.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
    [day, day + 2 * H],
    [last, day + 14 * H],
    [day + 16 * H, day + 30 * H],
  ]);
  await f.app.beginNextCycle(night);
  const saved = (await f.open()).getSnapshot().data;
  expect(saved.unknownIntervals?.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
    [day, day + 2 * H],
    [last, day + 14 * H],
    [day + 16 * H, night.sleepAtMs],
  ]);
  expect(new Set(saved.unknownIntervals?.map((u) => u.id)).size).toBe(3);
});

it.each(['manual', 'derived'])(
  'starts at actual wake after detached history, without inheriting its open migration gap: %s',
  async (mode) => {
    const f = await setup(idle, afternoon);
    const c = structuredClone(full.cycles[0]);
    c.session!.segments[0].endAtMs = day + 15 * H;
    c.unknownIntervals =
      mode === 'manual' ? [] : [{ ...ended.unknownIntervals![0], startAtMs: day + 15 * H }];
    await f.app.restore({ ...full, cycles: [c] }, 'merge', {});
    expect(f.app.getSnapshot().data.cycles[0].unknownIntervals?.at(-1)).toMatchObject({
      reason: 'migration-gap',
      endAtMs: null,
    });
    await f.app.beginNextCycle(
      mode === 'manual' ? night : { wakeAtMs: nextWake, sleepDurationMs: 8 * H },
    );
    const app = await f.open();
    const data = app.getSnapshot().data;
    expect(data.cycles[0].session?.segments).toMatchObject([{ startAtMs: nextWake, endAtMs: 0 }]);
    expect(data.cycles[0].unknownIntervals).toEqual([]);
    expect(data.cycles[1].unknownIntervals?.map((u) => [u.startAtMs, u.endAtMs])).toEqual(
      mode === 'manual'
        ? [[day + 15 * H, night.sleepAtMs]]
        : [
            [day + 15 * H, now],
            [now, night.sleepAtMs],
          ],
    );
    expect(
      buildCalendarDayTotals(data.cycles, afternoon, data.unknownIntervals).get(
        dateKeyOfMs(afternoon),
      ),
    ).toMatchObject({ sleepMs: 8 * H, totalMs: 6 * H, unknownMs: 2 * H });
    await app.exportRecords('backup');
    expect(f.backup().timerState?.segments).toEqual(data.cycles[0].session?.segments);
  },
);

it('keeps a bounded gap ending after wake and starts at its end instead of the migration horizon', async () => {
  const f = await setup(idle, afternoon);
  const c = structuredClone(full.cycles[0]);
  c.unknownIntervals = [
    { ...ended.unknownIntervals![0], reason: 'missed-recording', endAtMs: nextWake + 2 * H },
    {
      id: 'day:not-resumed',
      cycleId: 'day',
      reason: 'migration-gap',
      startAtMs: nextWake + 2 * H,
      endAtMs: null,
    },
  ];
  c.lifecycle = 'needs-review';
  await f.app.restore({ cycles: [c], categories: [] }, 'merge', {});
  await f.app.beginNextCycle(night);
  expect(f.live().unknownIntervals).toMatchObject([
    { id: 'gap', startAtMs: nextWake, endAtMs: nextWake + 2 * H },
  ]);
  expect(f.live().segments).toMatchObject([{ startAtMs: nextWake + 2 * H, endAtMs: 0 }]);
});

it('keeps a real post-wake pause after the last measured activity', async () => {
  const f = await setup(
    { ...ended, unknownIntervals: [], segments: [segment('old', wake, nextWake + H)] },
    afternoon,
  );
  await f.app.beginNextCycle(night);
  expect(f.live().unknownIntervals).toMatchObject([
    { startAtMs: nextWake + H, endAtMs: afternoon },
  ]);
  expect(f.live().segments.at(-1)?.startAtMs).toBe(afternoon);
});

it.each([11, -9])(
  'normalizes only an out-of-bounds prior session on settlement clipping (offset %i)',
  async (offset) => {
    const f = await setup(idle, afternoon);
    const confirmation = { startAtMs: nextWake, endAtMs: nextWake + H, resumeAtMs: nextWake + H };
    const c = applyLiveState(
      defaultData(),
      {
        ...ended,
        sessionStartedAtMs: day + (24 + offset) * H,
        unknownIntervals: [],
        reviewBoundary: { limitAtMs: day + 47 * H, confirmations: [confirmation] },
        segments: [
          segment('old', wake, day + 27 * H, 'work', '睡前备注'),
          { ...segment('later', day + 27 * H, day + 36 * H, 'daily', '醒后备注'), seq: 2 },
        ],
      },
      afternoon,
    ).cycles[0];
    await f.app.restore(
      { cycles: [{ ...c, closedAtMs: day + 36 * H }], categories: [] },
      'merge',
      {},
    );
    expect(await f.app.beginNextCycle(night)).toBeUndefined();
    const app = await f.open();
    await app.exportRecords('backup');
    const copy = await setup(idle, afternoon);
    await copy.app.restore(f.backup(), 'merge', {});
    const [fresh, prior] = (await copy.open()).getSnapshot().data.cycles;
    expect(prior.closedAtMs).toBe(night.sleepAtMs);
    expect(prior.session).toMatchObject({
      startedAtMs: offset === 11 ? wake : day + 15 * H,
      segments: [{ id: 'old', endAtMs: night.sleepAtMs, note: '睡前备注' }],
    });
    expect(fresh.session?.startedAtMs).toBe(nextWake);
    expect(fresh.session?.segments[0]).toMatchObject({
      id: 'later',
      startAtMs: nextWake,
      endAtMs: day + 36 * H,
      note: '醒后备注',
    });
    expect(fresh.reviewBoundary?.confirmations).toEqual([confirmation]);
    expect(f.live().unknownIntervals).toMatchObject([
      { startAtMs: day + 36 * H, endAtMs: afternoon },
    ]);
  },
);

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
