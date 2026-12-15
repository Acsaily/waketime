import { expect, test, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { buildCalendarDayTotals, dateKeyOfMs } from '../../src/modules/analytics/index';
import { applyLiveState, defaultData } from '../../src/application/index';
import type { AppData, LiveState } from '../../src/application/index';

const at = (time: string) => Date.parse(`2026-11-18T${time}:00+08:00`);
const previousWake = Date.parse('2026-11-17T09:10:00+08:00');
const previousSleep = Date.parse('2026-11-17T01:33:00+08:00');
const segment = (
  id: string,
  seq: number,
  startAtMs: number,
  endAtMs: number,
  category = 'unclassified',
  note = '',
): LiveState['segments'][number] => ({
  id,
  seq,
  startAtMs,
  endAtMs,
  category,
  note,
  source: 'app',
  origin: endAtMs ? 'explicit' : 'inferred',
  confirmation: endAtMs ? 'confirmed' : 'inferred',
});

function readHistory(page: Page): Promise<AppData> {
  return page.evaluate(() => JSON.parse(localStorage.getItem('fs:waketime/data.json')!));
}
function readNative(page: Page): Promise<LiveState> {
  return page.evaluate(() => JSON.parse(localStorage.getItem('native:timer')!));
}

// Android is not operated by this suite. Substitute only the bridge IO below the real
// app, reconstruction, RecordStore codec, journal, and commit/read-back protocol.
async function openNextDay(
  page: Page,
  mode: 'manual' | 'derived' | 'overnight' | 'frozen' | 'conflict' | 'paused' | 'midnight',
) {
  const now =
    mode === 'midnight'
      ? at('00:00') - 60_000
      : at(mode === 'overnight' ? '08:55' : mode === 'derived' ? '12:36' : '12:39');
  if (mode === 'midnight') {
    await page.clock.install({ time: new Date(now - 60_000) });
    await page.clock.pauseAt(new Date(now));
  } else await page.clock.setFixedTime(now);
  const last = at(mode === 'manual' ? '12:38' : '12:14');
  const initial: LiveState = {
    cycleId: '2026-11-17',
    sleepAtMs: previousSleep,
    wakeAtMs: previousWake,
    targetAtMs: previousSleep + 86_400_000,
    sessionId: 'old-session',
    sessionStartedAtMs: previousWake,
    status: mode === 'frozen' || mode === 'paused' ? 'ended' : 'running',
    notificationsEnabled: false,
    clockAnomaly: false,
    revision: 21,
    lifecycle: mode === 'frozen' ? 'needs-review' : 'active',
    reviewBoundary: {
      limitAtMs: previousWake + 86_400_000,
      confirmations: [],
      ...(mode === 'frozen' ? { blockedAtMs: at('09:10') } : {}),
    },
    unknownIntervals:
      mode === 'frozen'
        ? [
            {
              id: 'freeze',
              cycleId: '2026-11-17',
              reason: 'missed-recording',
              startAtMs: at('09:10'),
              endAtMs: null,
            },
          ]
        : [],
    segments:
      mode === 'midnight'
        ? [
            segment('earlier', 1, previousWake, at('00:00') - 10 * 60_000),
            {
              ...segment('across-midnight', 2, at('00:00') - 10 * 60_000, 0, 'work', '跨日整理'),
              origin: 'explicit',
              confirmation: 'confirmed',
            },
          ]
        : mode === 'frozen'
          ? [
              segment('morning', 1, previousWake, at('03:10')),
              {
                ...segment('live', 2, at('03:10'), at('09:10')),
                origin: 'inferred',
                confirmation: 'inferred',
              },
            ]
          : mode === 'overnight'
            ? [
                segment('morning', 1, previousWake, Date.parse('2026-11-17T23:20:00+08:00')),
                segment('live', 2, Date.parse('2026-11-17T23:20:00+08:00'), 0),
              ]
            : [
                segment('morning', 1, previousWake, at('03:10')),
                segment('boundary', 2, at('03:10'), at('03:55'), 'work', '整理桌面'),
                ...(mode === 'conflict'
                  ? [segment('appointment', 3, at('03:55'), at('04:35'), 'work', '约定事项')]
                  : []),
                segment(
                  'closed',
                  mode === 'conflict' ? 4 : 3,
                  at(mode === 'conflict' ? '04:35' : '03:55'),
                  at('12:14'),
                ),
                ...(mode === 'manual'
                  ? [segment('morning-lap', 4, at('12:14'), last, 'work', '读邮件')]
                  : []),
                ...(mode !== 'paused'
                  ? [segment('live', mode === 'manual' || mode === 'conflict' ? 5 : 4, last, 0)]
                  : []),
              ],
  };
  await bridge(page, initial);
  await page.goto('/');
  if (mode !== 'midnight') await page.getByRole('button', { name: '记录睡眠' }).click();
  return page.getByRole('dialog');
}
async function bridge(page: Page, initial: LiveState) {
  await page.addInitScript((initial) => {
    const key = 'native:timer';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(initial));
    const get = (): LiveState => JSON.parse(localStorage.getItem(key)!);
    const save = (state: LiveState) => {
      localStorage.setItem(key, JSON.stringify(state));
      return state;
    };
    const plugins = {
      WakeTimer: [
        'getDeviceInfo',
        'getState',
        'startCycle',
        'replaceStateIfUnchanged',
        'finishMaintenance',
        'lap',
      ],
      Filesystem: ['readFile', 'writeFile', 'mkdir', 'readdir', 'deleteFile'],
      App: ['addListener', 'removeListener'],
    };
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({
          name,
          methods: methods.map((name) => ({
            name,
            rtype: name === 'addListener' ? 'callback' : 'promise',
          })),
        })),
        nativeCallback: (
          plugin: string,
          method: string,
          args: { eventName: string },
          receive: (event: { isActive: boolean }) => void,
        ) => {
          if (plugin === 'App' && method === 'addListener' && args.eventName === 'appStateChange') {
            window.addEventListener('fixture:resume', () => receive({ isActive: true }));
          }
          return 'fixture-listener';
        },
        nativePromise: async (plugin: string, method: string, args: Record<string, unknown>) => {
          if (plugin === 'WakeTimer') {
            const state = get();
            if (method === 'getDeviceInfo')
              return { sdkInt: 36, model: 'synthetic', notificationsGranted: false };
            if (method === 'getState') {
              const lead = localStorage.getItem('fixture:wallLead');
              if (lead !== null) {
                const wall = Date.now();
                const timeline = wall - Number(lead);
                const limit = state.reviewBoundary!.limitAtMs;
                if (timeline >= limit && state.lifecycle === 'active') {
                  state.lifecycle = 'needs-review';
                  state.status = 'ended';
                  state.reviewBoundary!.blockedAtMs = limit;
                  state.segments.at(-1)!.endAtMs = limit;
                  state.unknownIntervals!.push({
                    id: 'cutoff',
                    cycleId: state.cycleId,
                    startAtMs: limit,
                    endAtMs: null,
                    reason: 'missed-recording',
                  });
                  state.revision!++;
                  save(state);
                }
                const reads = JSON.parse(localStorage.getItem('fixture:reads') ?? '[]');
                reads.push({ wall, timeline, status: state.status });
                localStorage.setItem('fixture:reads', JSON.stringify(reads));
                return { ...state, observedAtMs: wall, effectiveAtMs: timeline };
              }
              return state;
            }
            if (method === 'startCycle') {
              const wakeAtMs = Number(args.wakeAtMs);
              const sleepAtMs = Number(args.sleepAtMs);
              if (
                args.expectedRevision !== state.revision ||
                sleepAtMs <=
                  Math.max(state.wakeAtMs, ...state.segments.map((s) => s.endAtMs || s.startAtMs))
              )
                throw new Error('invalid native start');
              return save({
                ...state,
                cycleId: String(args.cycleId),
                sessionId: 'new-session',
                sessionStartedAtMs: Date.now(),
                status: 'running',
                lifecycle: 'active',
                unknownIntervals: [],
                sleepAtMs,
                wakeAtMs,
                targetAtMs: sleepAtMs + 86_400_000,
                reviewBoundary: { limitAtMs: wakeAtMs + 86_400_000, confirmations: [] },
                segments: [
                  {
                    id: 'new-tail',
                    seq: 1,
                    startAtMs: wakeAtMs,
                    endAtMs: 0,
                    source: 'app',
                    note: '',
                    category: 'unclassified',
                    origin: 'inferred',
                    confirmation: 'inferred',
                  },
                ],
                revision: state.revision! + 1,
              });
            }
            if (method === 'replaceStateIfUnchanged') {
              if (localStorage.getItem('fixture:race')) {
                localStorage.removeItem('fixture:race');
                state.segments.find((s) => s.id === 'appointment')!.note = '更新的约定事项';
                save({ ...state, revision: state.revision! + 1 });
              }
              const actual = get();
              if (args.expectedRevision !== actual.revision || actual.maintenanceOperationId)
                throw new Error('计时记录已变化');
              return save({
                ...(args.candidate as LiveState),
                revision: state.revision! + 1,
                maintenanceOperationId: String(args.operationId),
              });
            }
            if (
              method === 'finishMaintenance' &&
              state.maintenanceOperationId === args.operationId
            ) {
              return save({
                ...state,
                maintenanceOperationId: undefined,
                completedOperationId: String(args.operationId),
              });
            }
            if (method === 'lap' && state.status === 'running' && !state.maintenanceOperationId) {
              const tail = state.segments.at(-1)!;
              if (tail.endAtMs !== 0) throw new Error('no open segment');
              tail.endAtMs = Date.now();
              tail.origin = 'explicit';
              tail.confirmation = 'confirmed';
              tail.note = String(args.note ?? '');
              state.segments.push({
                ...tail,
                id: `fixture-lap-${state.revision}`,
                seq: tail.seq + 1,
                startAtMs: Date.now(),
                endAtMs: 0,
                note: '',
                origin: 'inferred',
                confirmation: 'inferred',
              });
              return save({ ...state, revision: state.revision! + 1 });
            }
          }
          if (plugin === 'Filesystem') {
            const file = `fs:${args.path}`;
            if (method === 'readFile') {
              const data = localStorage.getItem(file);
              if (data === null) throw new Error('file not found');
              return { data };
            }
            if (method === 'writeFile') {
              if (
                file === 'fs:waketime/data.tmp.json' &&
                localStorage.getItem('fixture:disk-failure') &&
                get().cycleId !== initial.cycleId
              ) {
                localStorage.removeItem('fixture:disk-failure');
                throw new Error('fixture: write failed before tmp');
              }
              return localStorage.setItem(file, String(args.data));
            }
            if (method === 'deleteFile') return localStorage.removeItem(file);
            if (method === 'mkdir') return;
            if (method === 'readdir') return { files: [] };
          }
          if (plugin === 'App' && method === 'removeListener') return;
          throw new Error(`Unexpected fixture bridge call: ${plugin}.${method}`);
        },
      },
    });
  }, initial);
}

test.describe('visible safety boundary', () => {
  test.use({
    viewport: { width: 360, height: 800 },
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  });
  const limit = at('21:49'),
    wake = limit - 86400000;
  const pause = at('13:49') + 13120,
    resume = pause + 74031;
  const tail = at('19:14') + 12246;
  const initial: LiveState = {
    cycleId: 'synthetic',
    sessionId: 'timer',
    sleepAtMs: wake - 3600000,
    wakeAtMs: wake,
    targetAtMs: limit - 3600000,
    sessionStartedAtMs: resume,
    status: 'running',
    lifecycle: 'active',
    revision: 8,
    clockAnomaly: false,
    notificationsEnabled: false,
    reviewBoundary: { limitAtMs: limit, confirmations: [] },
    unknownIntervals: [
      {
        cycleId: 'synthetic',
        id: 'pause',
        reason: 'missed-recording',
        startAtMs: pause,
        endAtMs: resume,
      },
    ],
    segments: [
      segment('early', 1, wake, pause),
      segment('known', 2, resume, tail, 'work', '保留'),
      segment('open', 3, tail, 0),
    ],
  };
  for (const event of ['notification', 'resume'] as const)
    test(`a separate freeze on ${event} cancels a pending deadline`, async ({ page }) => {
      await page.clock.install({ time: new Date(limit - 60000) });
      await page.clock.pauseAt(new Date(limit - 1000));
      await bridge(page, { ...initial, notificationsEnabled: true });
      await page.goto('/');
      await expect(page.getByRole('region', { name: '计时状态' })).toContainText('正在计时');
      await page.evaluate(() => localStorage.setItem('fixture:wallLead', '3823'));
      await page.clock.runFor(1000);
      await expect
        .poll(async () => page.evaluate(() => localStorage.getItem('fixture:reads')))
        .toContain('running');
      // The service commits before the suspended window has run its due timers.
      await page.clock.setSystemTime(new Date(limit + 4120));
      await page.evaluate(async (event) => {
        const cap = (
          window as unknown as {
            Capacitor: { nativePromise: (plugin: string, method: string) => Promise<unknown> };
          }
        ).Capacitor;
        await cap.nativePromise('WakeTimer', 'getState');
        window.dispatchEvent(
          new Event(event === 'notification' ? 'wakeTimerNotificationChanged' : 'fixture:resume'),
        );
      }, event);
      await expect
        .poll(async () => (await readHistory(page)).cycles[0].lifecycle)
        .toBe('needs-review');
      await page.clock.runFor(5000);
      const reads = await page.evaluate(() => JSON.parse(localStorage.getItem('fixture:reads')!));
      expect(reads.map((r: { status: string }) => r.status)).toEqual(['running', 'ended', 'ended']);
      expect((await readHistory(page)).cycles[0].session?.segments).toEqual(
        (await readNative(page)).segments,
      );
    });

  for (const service of [false, true])
    test(`early wall read catches up without leaving Today, service=${service}`, async ({
      page,
    }, info) => {
      await page.clock.install({ time: new Date(limit - 60000) });
      await page.clock.pauseAt(new Date(limit - 1000));
      await bridge(page, { ...initial, notificationsEnabled: service });
      await page.goto('/');
      const status = page.getByRole('region', { name: '计时状态' });
      await expect(status).toContainText('正在计时');
      await page.evaluate(() => localStorage.setItem('fixture:wallLead', '3823'));
      await page.clock.runFor(1000);
      const reads = () =>
        page.evaluate(() => JSON.parse(localStorage.getItem('fixture:reads') ?? '[]'));
      await expect
        .poll(reads)
        .toEqual([{ wall: limit, timeline: limit - 3823, status: 'running' }]);
      const early = await page.getByRole('region', { name: '今日累计' }).innerText();
      await page.clock.runFor(3822);
      expect((await readNative(page)).status).toBe('running');
      await page.clock.runFor(1);
      if (service) {
        // Model the service committing separately, even if its window signal is missed.
        await page.evaluate(async () => {
          const cap = (
            window as unknown as {
              Capacitor: { nativePromise: (plugin: string, method: string) => Promise<unknown> };
            }
          ).Capacitor;
          await cap.nativePromise('WakeTimer', 'getState');
        });
      }
      await page.clock.runFor(1000);
      const atBoundary = await readHistory(page);
      await page.clock.fastForward(at('23:12') - limit - 4823);
      await expect(status).toContainText('待确认');
      const today = page.getByRole('region', { name: '今日累计' });
      const data = await readHistory(page),
        native = await readNative(page);
      const daily = buildCalendarDayTotals(data.cycles, at('23:12')).get(dateKeyOfMs(limit));
      await writeFile(
        info.outputPath('before-sleep.json'),
        JSON.stringify(
          {
            early,
            reads: await reads(),
            native,
            atBoundary,
            data,
            daily,
            today: await today.innerText(),
          },
          null,
          2,
        ),
      );
      await page.screenshot({ path: info.outputPath('before-sleep.png') });
      await expect(today).toContainText('清醒 21h47m · 睡眠 0m · 待确认 1h24m');
      expect(early).toContain('清醒 21h47m');
      expect(native.lifecycle).toBe('needs-review');
      expect(native.segments[2].endAtMs).toBe(limit);
      expect(atBoundary.cycles[0].lifecycle).toBe('needs-review');
      expect(data.cycles[0].session!.segments).toEqual(native.segments);
      expect(data.cycles[0].unknownIntervals).toEqual(native.unknownIntervals);
      expect(daily).toMatchObject({ totalMs: 78465969, unknownMs: 5054031 });
      expect((await reads()).length).toBe(service ? 3 : 2);
      await page.getByRole('button', { name: '记录睡眠' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T23:10');
      await dialog.getByLabel(/入睡时间/).fill('2026-11-18T22:10');
      await dialog.getByRole('button', { name: '保存并开始计时' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(today).toContainText('清醒 21h49m · 睡眠 1h · 待确认 22m');
      const saved = await readHistory(page);
      expect(saved.cycles).toHaveLength(2);
      expect(saved.cycles[0].session?.segments).toMatchObject([
        { startAtMs: at('23:10'), endAtMs: 0 },
      ]);
      expect(saved.cycles[1].session?.segments).toEqual(native.segments);
      expect(saved.cycles[1].unknownIntervals).toEqual([
        initial.unknownIntervals![0],
        { ...native.unknownIntervals![1], endAtMs: at('22:10') },
      ]);
      await page.reload();
      await expect(status).toContainText('23:10 起');
      expect((await readHistory(page)).cycles).toEqual(saved.cycles);
      await page.getByRole('button', { name: '历史' }).click();
      await page.getByRole('tab', { name: '每日明细' }).click();
      await page.getByRole('button', { name: /11月18日，/ }).click();
      await expect(page.getByRole('button', { name: /21:49 – 22:10.*补记活动/ })).toBeEnabled();
    });
});

test.describe('notification sync without leaving Today', () => {
  test.use({
    viewport: { width: 360, height: 800 },
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  });

  async function openToday(page: Page, napping = false) {
    await page.clock.setFixedTime(at('12:00'));
    await bridge(page, {
      cycleId: '2026-11-18',
      sessionId: 'synthetic',
      revision: 21,
      sleepAtMs: at('01:00'),
      wakeAtMs: at('09:00'),
      targetAtMs: at('01:00') + 86400000,
      sessionStartedAtMs: at('09:00'),
      status: 'running',
      lifecycle: 'active',
      notificationsEnabled: true,
      clockAnomaly: false,
      segments: [segment('first', 1, at('09:00'), 0, napping ? 'sleep' : 'unclassified')],
    });
    await page.goto('/');
    await expect(page.getByText(/已完成 0 段/)).toBeVisible();
  }

  // Only the native boundary is substituted. No appStateChange, navigation or UI mutation.
  async function commit(page: Page, action: 'lap' | 'end' | 'endNap', atMs: number, signal = true) {
    await page.evaluate(
      ({ action, atMs, signal }) => {
        const state: LiveState = JSON.parse(localStorage.getItem('native:timer')!);
        const tail = state.segments.at(-1)!;
        tail.endAtMs = atMs;
        if (action === 'lap') {
          tail.source = 'notification';
          tail.origin = 'explicit';
          tail.confirmation = 'confirmed';
        }
        if (action === 'end') state.status = 'ended';
        else
          state.segments.push({
            id: `segment-${state.revision}`,
            seq: tail.seq + 1,
            startAtMs: atMs,
            endAtMs: 0,
            note: '',
            category: 'unclassified',
            source: 'app',
            origin: 'inferred',
            confirmation: 'inferred',
          });
        state.revision!++;
        localStorage.setItem('native:timer', JSON.stringify(state));
        if (signal) window.dispatchEvent(new Event('wakeTimerNotificationChanged'));
      },
      { action, atMs, signal },
    );
  }

  async function expectMirror(page: Page, count: number) {
    await expect(page.getByText(new RegExp(`已完成 ${count} 段`))).toBeVisible({ timeout: 2000 });
    const state = await readNative(page);
    await expect
      .poll(async () => (await readHistory(page)).cycles[0].session?.segments)
      .toEqual(state.segments);
    expect(state.segments.filter((s) => !s.endAtMs)).toHaveLength(
      state.status === 'running' ? 1 : 0,
    );
  }

  test('lap updates status, count and history, then two close commits survive', async ({
    page,
  }, info) => {
    await openToday(page);
    await commit(page, 'lap', at('11:59'));
    await expectMirror(page, 1);
    await expect(page.getByText(/本段从 .*11:59 起/)).toBeVisible();
    await expect(page.getByText(/通知栏有 1 段/)).toBeVisible();
    expect((await readHistory(page)).cycles[0].session?.segments[0].source).toBe('notification');
    await page.screenshot({ path: info.outputPath('one-lap.png'), fullPage: true });
    await commit(page, 'lap', at('11:59') + 4000);
    await commit(page, 'lap', at('11:59') + 8000);
    await expectMirror(page, 3);
    await expect(page.getByText(/通知栏有 3 段/)).toBeVisible();
  });

  test('stale editor cannot overwrite a lap and preserves the draft', async ({ page }, info) => {
    await openToday(page);
    await page.getByRole('button', { name: /编辑第 1 段/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill('保留草稿');
    await commit(page, 'lap', at('11:59'));
    await expectMirror(page, 1);
    await expect(dialog.getByRole('button', { name: '保存分类与备注' })).toBeDisabled();
    await expect(dialog.getByRole('textbox')).toHaveValue('保留草稿');
    await expect(dialog.getByRole('alert')).toContainText('重新');
    await page.screenshot({ path: info.outputPath('stale-editor.png') });
  });

  test('resuming and cold start catch up even when a window missed the signal', async ({
    page,
  }) => {
    await openToday(page);
    await commit(page, 'lap', at('11:57'), false);
    await page.evaluate(() => window.dispatchEvent(new Event('fixture:resume')));
    await expectMirror(page, 1);
    await commit(page, 'lap', at('11:58'), false);
    await page.reload();
    await expectMirror(page, 2);
  });

  test('a lap invalidates an open merge preview when its neighbor changes', async ({ page }) => {
    await openToday(page);
    await commit(page, 'lap', at('11:57'));
    await expectMirror(page, 1);
    await page.getByRole('button', { name: /编辑第 1 段/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '合并后一段' }).click();
    await expect(dialog.getByRole('button', { name: '直接确认合并' })).toBeVisible();
    await commit(page, 'lap', at('11:58'));
    await expectMirror(page, 2);
    await expect(dialog.getByRole('button', { name: '直接确认合并' })).toHaveCount(0);
    await expect(dialog.getByRole('alert')).toContainText('相邻段已变化');
  });

  test('end nap and end timer both update Today and its durable mirror', async ({ page }) => {
    await openToday(page, true);
    await commit(page, 'endNap', at('11:55'));
    await expectMirror(page, 1);
    await expect(page.getByRole('button', { name: '开始补觉' })).toBeVisible();
    await commit(page, 'end', at('11:59'));
    await expectMirror(page, 2);
    await expect(page.getByRole('button', { name: '继续计时' })).toBeVisible();
  });
});

test.describe('opening the next day when recorded activity overlaps main sleep', () => {
  test.use({
    viewport: { width: 360, height: 800 },
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  });

  for (const mode of ['manual', 'derived'] as const) {
    test(`clean overnight ${mode}: cold start recovers sleep and latest timer after the first history write fails`, async ({
      page,
    }) => {
      const dialog = await openNextDay(page, 'overnight');
      const prior = await readHistory(page);
      // The latest native edit is not in the historical mirror yet.
      await page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('native:timer')!);
        Object.assign(state.segments.at(-1), {
          category: 'work',
          note: '晚间记录',
          origin: 'explicit',
          confirmation: 'confirmed',
        });
        state.revision++;
        localStorage.setItem('native:timer', JSON.stringify(state));
        localStorage.setItem('fixture:disk-failure', '1');
      });
      await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T08:15');
      if (mode === 'manual') await dialog.getByLabel(/入睡时间/).fill('2026-11-17T23:45');
      else {
        await dialog.getByLabel('小时', { exact: true }).fill('8');
        await dialog.getByLabel('分钟', { exact: true }).fill('30');
      }
      await dialog.getByPlaceholder('如 82').fill('79');
      await dialog.getByPlaceholder('睡得怎么样').fill('合成睡眠');
      await dialog.locator('input[type=file]').setInputFiles({
        name: 'fixture.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLBkAAAAASUVORK5CYII=',
          'base64',
        ),
      });
      await dialog.getByRole('button', { name: '保存并开始计时' }).click();
      await expect(dialog.getByRole('alert')).toContainText('保存失败');
      const committed = await readNative(page);
      expect(committed.cycleId).not.toBe('2026-11-17');
      expect(await readHistory(page)).toEqual(prior);
      await page.reload();
      await expect(page.getByRole('button', { name: '计次', exact: true })).toBeVisible();
      const saved = await readHistory(page);
      expect(saved.cycles).toHaveLength(2);
      const [fresh, old] = saved.cycles;
      expect(fresh).toMatchObject({
        id: committed.cycleId,
        sleepAtMs: Date.parse('2026-11-17T23:45:00+08:00'),
        wakeAtMs: at('08:15'),
        sleepMetrics: { score: 79, note: '合成睡眠' },
        session: {
          segments: [
            expect.objectContaining({
              startAtMs: at('08:15'),
              endAtMs: 0,
              note: '',
              category: 'unclassified',
            }),
          ],
        },
      });
      expect(fresh.screenshotPath).toMatch(/^sleep-shots\//);
      expect(
        await page.evaluate((path) => localStorage.getItem(`fs:${path}`), fresh.screenshotPath),
      ).toBeTruthy();
      expect(old.session?.segments.at(-1)).toMatchObject({
        id: 'live',
        endAtMs: fresh.sleepAtMs,
        category: 'work',
        note: '晚间记录',
      });
      expect(old.closedAtMs).toBe(fresh.sleepAtMs);
      expect((await readNative(page)).maintenanceOperationId).toBeFalsy();
      expect(
        await page.evaluate(() =>
          Object.keys(localStorage).filter((key) =>
            key.startsWith('fs:waketime/backups/recovery-'),
          ),
        ),
      ).toEqual([]);
      await page.reload();
      await expect(page.getByRole('button', { name: '计次', exact: true })).toBeVisible();
      expect((await readHistory(page)).cycles).toHaveLength(2);
      if (mode === 'derived') {
        await page.clock.setFixedTime(Date.parse('2026-11-19T07:30:00+08:00'));
        await page.getByRole('button', { name: '记录睡眠' }).click();
        await dialog.getByRole('button', { name: '保存并开始计时' }).click();
        await expect(dialog).toHaveCount(0);
        const { cycles } = await readHistory(page);
        expect(cycles).toHaveLength(3);
        expect(cycles[1].session?.segments).toEqual([
          expect.objectContaining({
            category: 'pre-sleep',
            note: '',
            endAtMs: cycles[0].sleepAtMs,
          }),
        ]);
      }
    });
  }

  for (const mode of ['overnight', 'manual', 'derived'] as const) {
    test(`${mode}: one save from the original form durably starts one cycle`, async ({
      page,
    }, info) => {
      const dialog = await openNextDay(page, mode);
      if (mode === 'overnight') {
        await dialog.getByRole('button', { name: '取消' }).click();
        await page.clock.setFixedTime(at('09:00'));
        await page.getByRole('button', { name: '记录睡眠' }).click();
        await expect(dialog.getByLabel('或者手动选起床时间')).toHaveValue('2026-11-18T09:00');
      }
      if (mode === 'manual') {
        await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T11:35');
        await dialog.getByLabel(/入睡时间/).fill('2026-11-18T03:24');
        await dialog.getByPlaceholder('如 82').fill('79');
        await dialog.getByPlaceholder('睡得怎么样').fill('合成睡眠备注');
        await dialog.locator('input[type=file]').setInputFiles({
          name: 'fixture.png',
          mimeType: 'image/png',
          buffer: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLBkAAAAASUVORK5CYII=',
            'base64',
          ),
        });
      } else if (mode === 'derived') {
        await expect(dialog.getByLabel(/入睡时间/)).toHaveValue('2026-11-18T04:59');
      } else {
        await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T08:15');
        await dialog.getByLabel(/入睡时间/).fill('2026-11-17T23:45');
      }
      const saveButton = dialog.getByRole('button', { name: '保存并开始计时' });
      await saveButton.scrollIntoViewIfNeeded();
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath('01-before-save.png') });
      await saveButton.click();
      await expect(dialog).toHaveCount(0, { timeout: 3000 });
      await page.screenshot({ path: info.outputPath('02-today-running.png') });
      const data = await readHistory(page);
      expect(data.cycles).toHaveLength(2);
      const [fresh, old] = data.cycles;
      expect(fresh.sleepAtMs).toBe(
        mode === 'overnight'
          ? Date.parse('2026-11-17T23:45:00+08:00')
          : at(mode === 'manual' ? '03:24' : '04:59'),
      );
      expect(fresh.wakeAtMs).toBe(
        at(mode === 'overnight' ? '08:15' : mode === 'manual' ? '11:35' : '12:36'),
      );
      expect(old.closedAtMs).toBe(fresh.sleepAtMs);
      expect(fresh.lifecycle).toBe('active');
      expect(fresh.session?.status).toBe('running');
      if (mode === 'overnight') {
        expect(old.session?.segments.at(-1)).toMatchObject({
          id: 'live',
          endAtMs: fresh.sleepAtMs,
          category: 'pre-sleep',
        });
      } else {
        expect(old.session?.segments.find((s) => s.id === 'boundary')).toMatchObject({
          endAtMs: at(mode === 'manual' ? '03:24' : '03:55'),
          note: '整理桌面',
          category: 'work',
        });
      }
      if (mode === 'manual') {
        expect(fresh.session?.segments).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: 'closed', startAtMs: at('11:35'), endAtMs: at('12:14') }),
            expect.objectContaining({
              id: 'morning-lap',
              startAtMs: at('12:14'),
              endAtMs: at('12:38'),
              note: '读邮件',
            }),
          ]),
        );
        expect(fresh.sleepMetrics).toMatchObject({ score: 79, note: '合成睡眠备注' });
        expect(fresh.screenshotPath).toMatch(/^sleep-shots\//);
        expect(
          await page.evaluate((path) => localStorage.getItem(`fs:${path}`), fresh.screenshotPath),
        ).toBeTruthy();
      }
      expect(await readNative(page)).toMatchObject({
        cycleId: fresh.id,
        wakeAtMs: fresh.wakeAtMs,
        status: 'running',
        segments: fresh.session!.segments,
      });
      await page.reload();
      const lap = page.getByRole('button', { name: '计次', exact: true });
      await expect(lap).toBeVisible();
      expect((await readHistory(page)).cycles).toHaveLength(2);
      if (mode === 'manual') {
        await expect(page.getByText('主睡眠 8h11m，补觉 0m')).toBeVisible();
        await page.clock.setFixedTime(at('12:45'));
        await lap.click();
        await expect
          .poll(async () => (await readHistory(page)).cycles[0].session?.segments.at(-2)?.endAtMs)
          .toBe(at('12:45'));
        await expect(page.getByRole('dialog')).toBeVisible();
      }
    });
  }

  test('midnight advances today but not the timer, and keeps an open sleep form intact', async ({
    page,
  }, info) => {
    const dialog = await openNextDay(page, 'midnight');
    await expect(page.getByText('11月17日', { exact: false }).first()).toBeVisible();
    const original = await readNative(page);
    await page.getByRole('button', { name: '记录睡眠' }).click();
    await dialog.getByPlaceholder('睡得怎么样').fill('未提交的草稿');
    const wake = await dialog.getByLabel('或者手动选起床时间').inputValue();
    await page.clock.runFor(61_000);
    await expect(page.locator('.app-header')).toContainText('11月18日');
    await expect(dialog.getByPlaceholder('睡得怎么样')).toHaveValue('未提交的草稿');
    await expect(dialog.getByLabel('或者手动选起床时间')).toHaveValue(wake);
    await dialog.getByRole('button', { name: '取消' }).click();
    await page.clock.fastForward(3 * 3_600_000 - 1000);
    await expect(page.getByRole('region', { name: '今日累计' })).toContainText('3h');
    await expect(page.getByText('本周期实际清醒（不含补觉）')).toBeVisible();
    await expect(page.locator('.stopwatch-value')).toHaveText('17:50:00');
    await page.reload();
    await expect(page.getByRole('region', { name: '今日累计' })).toContainText('3h');
    expect(await readNative(page)).toEqual(original);
    expect((await readHistory(page)).cycles).toHaveLength(1);
    await page.screenshot({ path: info.outputPath('03-midnight-today.png') });
    await page.getByRole('button', { name: '统计' }).click();
    const chart = page.getByRole('img', { name: '分类合计趋势' });
    await expect(chart.getByTitle('工作 10m')).toHaveCount(1);
    await expect(chart.getByTitle('工作 3h')).toHaveCount(1);
    await expect(page.locator('.stats-overview')).not.toContainText('按起床日');
    await page.screenshot({ path: info.outputPath('04-calendar-stats.png') });
  });

  test('a post-wake stop keeps its end boundary and resumes without inventing a lap', async ({
    page,
  }) => {
    const dialog = await openNextDay(page, 'paused');
    await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T11:35');
    await dialog.getByLabel(/入睡时间/).fill('2026-11-18T03:24');
    await dialog.getByRole('button', { name: '保存并开始计时' }).click();
    await expect(dialog).toHaveCount(0);
    expect((await readHistory(page)).cycles[0].session?.segments).toEqual([
      expect.objectContaining({ id: 'closed', startAtMs: at('11:35'), endAtMs: at('12:14') }),
      expect.objectContaining({ startAtMs: at('12:39'), endAtMs: 0 }),
    ]);
    // The stopped clock covers neither sleep nor awake time until the restart.
    const cycle = (await readHistory(page)).cycles[0];
    expect(cycle.unknownIntervals).toEqual([
      {
        id: expect.any(String),
        cycleId: cycle.id,
        reason: 'missed-recording',
        startAtMs: at('12:14'),
        endAtMs: at('12:39'),
      },
    ]);
    expect((await readNative(page)).unknownIntervals).toEqual(cycle.unknownIntervals);
    await page.reload();
    await expect(page.getByRole('region', { name: '今日累计' })).toContainText(
      '清醒 4h3m · 睡眠 8h11m · 待确认 25m',
    );
    expect((await readHistory(page)).cycles[0]).toEqual(cycle);
  });

  for (const mode of ['manual', 'derived'] as const) {
    test(`sleep after cutoff starts from actual wake with one ${mode} save`, async ({
      page,
    }, info) => {
      const oldWake = at('00:00') - 26 * 3600000;
      const limit = at('00:00') - 2 * 3600000;
      const sleep = at('00:00') - 3600000;
      const wake = at('08:00');
      await page.clock.setFixedTime(at('08:15'));
      const frozen: LiveState = {
        cycleId: '2026-11-16',
        sessionId: 'prior',
        status: 'ended',
        lifecycle: 'needs-review',
        wakeAtMs: oldWake,
        sleepAtMs: oldWake - 8 * 3600000,
        targetAtMs: limit - 8 * 3600000,
        sessionStartedAtMs: oldWake,
        clockAnomaly: false,
        notificationsEnabled: true,
        revision: 17,
        segments: [
          segment('prior', 1, oldWake, limit - 3600000, 'work', '完成事项'),
          {
            ...segment('late', 2, limit - 3600000, limit),
            origin: 'inferred',
            confirmation: 'inferred',
          },
        ],
        reviewBoundary: { limitAtMs: limit, blockedAtMs: limit, confirmations: [] },
        unknownIntervals: [
          {
            id: `2026-11-16:unknown:${limit}`,
            cycleId: '2026-11-16',
            startAtMs: limit,
            endAtMs: null,
            reason: 'missed-recording',
          },
        ],
      };
      await bridge(page, frozen);
      await page.goto('/');
      await page.getByRole('button', { name: '记录睡眠' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T08:00');
      if (mode === 'manual') await dialog.getByLabel(/入睡时间/).fill('2026-11-17T23:00');
      else {
        await dialog.getByLabel('小时', { exact: true }).fill('9');
        await dialog.getByLabel('分钟', { exact: true }).fill('0');
      }
      await dialog.getByPlaceholder('如 82').fill('85');
      await dialog.getByPlaceholder('睡得怎么样').fill('合成睡眠');
      await dialog.getByRole('button', { name: '保存并开始计时' }).click();
      await expect(dialog).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`wake-${mode}.png`), fullPage: true });
      await expect(page.getByRole('region', { name: '计时状态' })).toContainText(
        '本段从 2026-11-18 08:00 起',
      );
      const today = page.getByRole('region', { name: '今日累计' });
      await expect(today).toContainText('清醒 15m · 睡眠 8h');
      await expect(today).not.toContainText('待确认');
      const data = await readHistory(page);
      const [fresh, old] = data.cycles;
      expect(data.cycles).toHaveLength(2);
      expect(old.session?.segments).toEqual(frozen.segments);
      expect(old.unknownIntervals).toEqual([{ ...frozen.unknownIntervals![0], endAtMs: sleep }]);
      expect(fresh).toMatchObject({
        sleepAtMs: sleep,
        wakeAtMs: wake,
        sleepDurationMs: 9 * 3600000,
        sleepMetrics: { score: 85, note: '合成睡眠' },
        unknownIntervals: [],
        session: { segments: [{ category: 'unclassified', startAtMs: wake, endAtMs: 0 }] },
      });
      await page.reload();
      await expect(today).toContainText('清醒 15m · 睡眠 8h');
      expect((await readHistory(page)).cycles).toEqual(data.cycles);
      expect(await readNative(page)).toMatchObject({
        segments: fresh.session!.segments,
        unknownIntervals: [],
        reviewBoundary: { limitAtMs: wake + 86400000 },
      });
      await page.getByRole('button', { name: '历史' }).click();
      await page.getByRole('tab', { name: '每日明细' }).click();
      await page.getByRole('button', { name: /11月17日，/ }).click();
      const timeline = page.locator('.day-timeline');
      await expect(timeline).toContainText('清醒 22h · 待确认 1h');
      await expect(timeline.getByRole('button', { name: /22:00 – 23:00.*补记活动/ })).toBeEnabled();
      await expect(timeline.locator('.main-sleep')).toContainText('11/17 23:00 – 11/18 00:00');
      await timeline.evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: info.outputPath(`previous-${mode}.png`) });
    });
  }

  test('a cutoff after wake does not turn the old projected tail into a new completed lap', async ({
    page,
  }) => {
    const dialog = await openNextDay(page, 'frozen');
    await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T08:35');
    await dialog.getByLabel(/入睡时间/).fill('2026-11-18T03:24');
    await dialog.getByRole('button', { name: '保存并开始计时' }).click();
    await expect(dialog).toHaveCount(0);
    expect((await readHistory(page)).cycles[0].session?.segments).toEqual([
      expect.objectContaining({ startAtMs: at('08:35'), endAtMs: 0 }),
    ]);
  });

  test('a 24h automatic cutoff does not block next day or preserve yesterday’s unknown tail in the new cycle', async ({
    page,
  }) => {
    const dialog = await openNextDay(page, 'frozen');
    await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T11:35');
    await dialog.getByLabel(/入睡时间/).fill('2026-11-18T03:24');
    await dialog.getByRole('button', { name: '保存并开始计时' }).click();
    await expect(dialog).toHaveCount(0);
    const [fresh, old] = (await readHistory(page)).cycles;
    expect(old).toMatchObject({
      closedAtMs: at('03:24'),
      lifecycle: 'closed',
      unknownIntervals: [],
    });
    expect(fresh).toMatchObject({
      wakeAtMs: at('11:35'),
      lifecycle: 'active',
      unknownIntervals: [],
      session: { status: 'running', segments: [{ startAtMs: at('11:35'), endAtMs: 0 }] },
    });
  });

  test('an independent record needs review; cancel preserves data and a concurrent change refreshes the review', async ({
    page,
  }) => {
    const dialog = await openNextDay(page, 'conflict');
    const before = await readHistory(page);
    const native = await readNative(page);
    await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T11:35');
    await dialog.getByLabel(/入睡时间/).fill('2026-11-18T03:24');
    await dialog.getByPlaceholder('睡得怎么样').fill('保留表单');
    await dialog.getByRole('button', { name: '保存并开始计时' }).click();
    await expect(dialog.getByText('约定事项')).toBeVisible();
    await dialog.getByRole('button', { name: '返回修改' }).click();
    await expect(dialog.getByPlaceholder('睡得怎么样')).toHaveValue('保留表单');
    expect(await readHistory(page)).toEqual(before);
    expect(await readNative(page)).toEqual(native);
    await dialog.getByRole('button', { name: '保存并开始计时' }).click();
    await page.evaluate(() => localStorage.setItem('fixture:race', '1'));
    await dialog.getByRole('button', { name: '按睡眠保存' }).click();
    await expect(dialog.getByText('更新的约定事项')).toBeVisible();
    expect(await readHistory(page)).toEqual(before);
    await dialog.getByRole('button', { name: '按睡眠保存' }).click();
    await expect(dialog).toHaveCount(0);
    const data = await readHistory(page);
    expect(
      data.cycles.flatMap((c) => c.session?.segments ?? []).some((s) => s.id === 'appointment'),
    ).toBe(false);
    const completed = (await readNative(page)).completedOperationId;
    const checkpoint = (await page.evaluate(
      (op) => JSON.parse(localStorage.getItem(`fs:waketime/backups/recovery-${op}.json`)!),
      completed,
    )) as AppData;
    expect(checkpoint.cycles[0].session?.segments.find((s) => s.id === 'appointment')?.note).toBe(
      '更新的约定事项',
    );
  });
});

test.describe('local activity recovery', () => {
  test.use({
    viewport: { width: 360, height: 800 },
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  });
  const idle: LiveState = {
    cycleId: '',
    sessionId: '',
    wakeAtMs: 0,
    sleepAtMs: 0,
    targetAtMs: 0,
    sessionStartedAtMs: 0,
    status: 'idle',
    clockAnomaly: false,
    notificationsEnabled: false,
    revision: 5,
    segments: [],
  };
  const hour = 3600000,
    wake = at('00:00') - 14 * hour,
    last = wake + 2.25 * hour + 27123,
    now = at('01:20');
  const paused: LiveState = {
    ...idle,
    cycleId: 'yesterday',
    sessionId: 'old',
    wakeAtMs: wake,
    sleepAtMs: wake - 8 * hour,
    targetAtMs: wake + 16 * hour,
    sessionStartedAtMs: wake,
    status: 'ended',
    lifecycle: 'active',
    reviewBoundary: { limitAtMs: wake + 24 * hour, confirmations: [] },
    segments: [segment('morning', 1, wake, last, 'work', '上午')],
    unknownIntervals: [
      { id: 'u', cycleId: 'yesterday', startAtMs: last, endAtMs: now, reason: 'migration-gap' },
    ],
  };
  for (const mode of ['history', 'start', 'resume'] as const)
    test(`import ${mode} then edit both dates`, async ({ page }, info) => {
      await page.clock.setFixedTime(now);
      await bridge(page, idle);
      await page.goto('/');
      await page.getByRole('button', { name: '设置' }).click();
      const full = {
        ...applyLiveState(defaultData(), paused, now),
        timerState: paused,
        exportScope: 'full',
        capturedAtMs: now,
      };
      await page.locator('input[type=file]').setInputFiles({
        name: 'synthetic.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(full)),
      });
      if (mode === 'resume') await page.getByLabel('接续备份周期').selectOption('yesterday');
      await page.getByRole('button', { name: '合并恢复' }).click();
      if (mode === 'resume') await page.getByRole('button', { name: '保留空档未知并接续' }).click();
      await expect(page.getByRole('button', { name: '合并恢复' })).toHaveCount(0);
      expect((await readNative(page)).status).toBe(mode === 'resume' ? 'running' : 'idle');
      const days = async () => {
        await page.locator('nav').getByRole('button', { name: '历史' }).click();
        await page.getByRole('tab', { name: '每日明细' }).click();
        await page.getByRole('button', { name: /11月17日，/ }).click();
      };
      const dialog = page.getByRole('dialog');
      const today = page.getByRole('button', { name: '今日', exact: false });
      const start = async () => {
        await today.click();
        await page.screenshot({ path: info.outputPath('idle.png') });
        await page.getByRole('button', { name: '从现在开始计时' }).click();
        await expect(page.getByRole('button', { name: '计次', exact: true })).toBeVisible();
      };
      await days();
      if (mode !== 'resume') {
        await page.getByRole('button', { name: /编辑第 1 段/ }).click();
        await dialog.getByLabel('备注（可留空）').fill('本机刚改');
        await dialog.getByRole('button', { name: '保存分类与备注' }).click();
        await expect(dialog).toHaveCount(0);
      }
      if (mode === 'start') {
        await start();
        await days();
      }
      const gap = page.getByRole('button', { name: /待确认.*补记活动/ });
      await gap.filter({ hasText: '12:15' }).click();
      const fill = async (from: string, to: string, note: string) => {
        await dialog.getByLabel('活动开始').fill(from);
        await dialog.getByLabel('活动结束').fill(to);
        await dialog.getByLabel('活动备注').fill(note);
      };
      const save = dialog.getByRole('button', { name: '保存活动' });
      await fill('2026-11-17T12:00', '2026-11-17T16:00', '散步');
      await save.click();
      await expect(dialog.getByRole('alert')).toContainText('12:15:27.123');
      await expect(dialog.getByLabel('活动备注')).toHaveValue('散步');
      await dialog.getByLabel('活动开始').fill('2026-11-17T14:00');
      await dialog.getByRole('button', { name: /日常/ }).click();
      await page.screenshot({ path: info.outputPath('form.png') });
      await save.click();
      await expect(dialog).toHaveCount(0);
      await gap.filter({ hasText: '16:00' }).click();
      await fill('2026-11-17T23:30', '2026-11-18T00:30', '跨日阅读');
      await save.click();
      await expect(dialog).toHaveCount(0);
      await page.locator('.history-day-card').scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('history.png') });
      const reading = page.locator('.day-timeline .timeline-row').filter({ hasText: '跨日阅读' });
      await expect(reading.locator('.timeline-duration')).toHaveText('当日 30m');
      await page.getByRole('button', { name: /11月18日，/ }).click();
      await expect(reading.locator('.timeline-duration')).toHaveText('当日 30m');
      if (mode === 'history') {
        await reading.click();
        await dialog.getByRole('button', { name: '更正时间或撤销补记' }).click();
        await expect(dialog.getByLabel('活动开始')).toHaveValue('2026-11-17T23:30');
        await expect(dialog.getByLabel('活动结束')).toHaveValue('2026-11-18T00:30');
        await dialog.getByRole('button', { name: '取消' }).click();
      }
      await expect(page.locator('.history-day-card')).toContainText('跨日阅读');
      await expect(page.locator('.history-day-card')).toContainText('50m');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
      if (mode === 'history') await start();
      else await today.click();
      await page.reload();
      await expect(page.getByRole('region', { name: '今日累计' })).toContainText('清醒 30m');
      await page.screenshot({ path: info.outputPath('running.png') });
      const native = await readNative(page);
      expect(native.segments[0]).toMatchObject({
        id: 'morning',
        endAtMs: last,
        note: mode === 'resume' ? '上午' : '本机刚改',
      });
      expect(native.segments.at(-1)).toMatchObject({ startAtMs: now, endAtMs: 0 });
      expect(native.unknownIntervals?.map((u) => [u.startAtMs, u.endAtMs])).toEqual([
        [last, wake + 4 * hour],
        [wake + 6 * hour, at('00:00') - hour / 2],
        [at('00:30'), now],
      ]);
      await days();
      await page.getByText('散步', { exact: true }).click();
      await dialog.getByRole('button', { name: '更正时间或撤销补记' }).click();
      await dialog.getByLabel('活动开始').fill('2026-11-17T13:45');
      await save.click();
      await expect(dialog).toHaveCount(0);
      expect((await readNative(page)).segments[1].startAtMs).toBe(wake + 3.75 * hour);
      await page.getByText('散步', { exact: true }).click();
      await dialog.getByRole('button', { name: '更正时间或撤销补记' }).click();
      page.once('dialog', (d) => d.accept());
      await dialog.getByRole('button', { name: '撤销补记' }).click();
      await expect(dialog).toHaveCount(0);
      expect((await readNative(page)).segments.at(-1)?.id).toBe(native.segments.at(-1)?.id);
    });
  test('blank dates support direct entry and cancellation; pause uses the real local facts', async ({
    page,
  }) => {
    await page.clock.setFixedTime(now);
    await bridge(page, idle);
    await page.goto('/');
    await page.locator('nav').getByRole('button', { name: '历史' }).click();
    await page.getByRole('button', { name: /11月17日，/ }).click();
    await page.getByRole('button', { name: /未计时.*补记活动/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('活动开始').fill('2026-11-17T14:00');
    await dialog.getByLabel('活动结束').fill('2026-11-17T16:00');
    await dialog.getByLabel('活动备注').fill('独立记录');
    await dialog.getByRole('button', { name: '保存活动' }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByText('独立记录', { exact: true }).click();
    await dialog.getByRole('button', { name: '拆分这一段' }).click();
    await dialog.getByRole('button', { name: /添加分界点/ }).click();
    await dialog.getByRole('button', { name: '预览拆分结果' }).click();
    await dialog.getByRole('button', { name: '确认拆分并保存' }).click();
    await expect(dialog).toHaveCount(0);
    const data = await readHistory(page);
    expect(data.activities).toHaveLength(2);
    expect(data.cycles).toHaveLength(0);
    expect((await readNative(page)).status).toBe('idle');
    await page
      .getByRole('button', { name: /未计时.*补记活动/ })
      .last()
      .click();
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(await readHistory(page)).toEqual(data);
  });
  test('a paused timer can fill an exact fraction then restart once without a new sleep', async ({
    page,
  }, info) => {
    await page.clock.setFixedTime(now);
    await bridge(page, { ...paused, unknownIntervals: [] });
    await page.goto('/');
    await expect(page.getByRole('region', { name: '计时状态' })).toContainText('已暂停');
    await page.getByRole('button', { name: '继续计时' }).click();
    await expect(page.getByRole('region', { name: '计时状态' })).toContainText('正在计时');
    await page.locator('nav').getByRole('button', { name: '历史' }).click();
    await page.getByRole('tab', { name: '每日明细' }).click();
    await page.getByRole('button', { name: /11月17日，/ }).click();
    await page.getByRole('button', { name: /待确认.*补记活动/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('活动结束').fill('2026-11-17T14:00');
    await dialog.getByRole('button', { name: '保存活动' }).click();
    await expect(dialog).toHaveCount(0);
    const native = await readNative(page);
    expect(native.segments[1].startAtMs).toBe(last);
    expect(native.segments.at(-1)?.startAtMs).toBe(now);
    await page.getByRole('button', { name: /11月18日，/ }).click();
    await page.locator('.history-day-card').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('adjacent.png') });
  });
  for (const mode of ['first', 'across-wake', 'manual', 'derived'] as const) {
    test(`sleep attribution after ${mode} entry survives reopening`, async ({ page }, info) => {
      await page.clock.setFixedTime(at('16:00'));
      await bridge(page, idle);
      await page.goto('/');
      const dialog = page.getByRole('dialog');
      const acrossWake = mode === 'across-wake';
      const firstSleep = mode === 'first' || acrossWake;
      if (firstSleep) {
        const start = acrossWake ? '09:00' : '04:00';
        const end = acrossWake ? '12:00' : '06:00';
        await page.locator('nav').getByRole('button', { name: '历史' }).click();
        await page.getByRole('button', { name: /11月18日，/ }).click();
        await page.getByRole('button', { name: /未计时.*补记活动/ }).click();
        await dialog.getByLabel('活动开始').fill(`2026-11-18T${start}`);
        await dialog.getByLabel('活动结束').fill(`2026-11-18T${end}`);
        await dialog.getByLabel('活动备注').fill('撤销测试');
        await dialog.getByRole('button', { name: '保存活动' }).click();
        await page.getByText('撤销测试', { exact: true }).click();
        await dialog.getByRole('button', { name: '更正时间或撤销补记' }).click();
        page.once('dialog', (d) => d.accept());
        await dialog.getByRole('button', { name: '撤销补记' }).click();
        await expect(dialog).toHaveCount(0);
        expect(await readHistory(page)).toMatchObject({
          cycles: [],
          activities: [],
          unknownIntervals: [{ startAtMs: at(start), endAtMs: at(end) }],
        });
      } else {
        const source = {
          ...paused,
          segments: [segment('old', 1, wake, wake + 5 * hour, 'work', '旧记录')],
          unknownIntervals:
            mode === 'manual'
              ? []
              : [{ ...paused.unknownIntervals![0], startAtMs: wake + 5 * hour }],
        };
        const full = {
          ...applyLiveState(defaultData(), source, now),
          timerState: source,
          exportScope: 'full',
          capturedAtMs: now,
        };
        await page.getByRole('button', { name: '设置' }).click();
        await page.locator('input[type=file]').setInputFiles({
          name: 'synthetic.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(full)),
        });
        await page.getByRole('button', { name: '合并恢复' }).click();
        await expect(page.getByRole('button', { name: '合并恢复' })).toHaveCount(0);
        expect((await readNative(page)).status).toBe('idle');
      }
      await page.locator('nav').getByRole('button', { name: '今日' }).click();
      await page.getByRole('button', { name: '记录睡眠' }).click();
      await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T10:00');
      if (mode === 'derived') {
        await dialog.getByLabel('小时', { exact: true }).fill('8');
        await dialog.getByLabel('分钟', { exact: true }).fill('0');
      } else await dialog.getByLabel(/入睡时间/).fill('2026-11-18T02:00');
      await dialog.getByRole('button', { name: '保存并开始计时' }).click();
      await expect(dialog).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole('region', { name: '计时状态' })).toContainText('正在计时');
      await page.screenshot({ path: info.outputPath(`sleep-${mode}.png`) });
      const data = await readHistory(page);
      expect(data.unknownIntervals ?? []).toEqual([]);
      expect(data.cycles).toHaveLength(firstSleep ? 1 : 2);
      const native = await readNative(page);
      expect(native.segments).toMatchObject([
        { startAtMs: at(acrossWake ? '12:00' : '10:00'), endAtMs: 0 },
      ]);
      expect(data.cycles[0].session?.segments).toEqual(native.segments);
      if (acrossWake) {
        expect(native.unknownIntervals).toMatchObject([
          { startAtMs: at('10:00'), endAtMs: at('12:00') },
        ]);
        expect(data.cycles[0].unknownIntervals).toEqual(native.unknownIntervals);
      }
      const totals = page.getByRole('region', { name: '今日累计' });
      await expect(totals).toContainText(acrossWake ? '清醒 4h' : '清醒 6h');
      await expect(totals).toContainText('睡眠 8h');
      if (mode === 'first') await expect(totals).not.toContainText('待确认');
      else await expect(totals).toContainText('待确认 2h');
    });
  }
  test('idle after settlement accepts a real overlapping night once', async ({ page }) => {
    await page.clock.setFixedTime(at('09:30'));
    await bridge(page, idle);
    const data = applyLiveState(
      defaultData(),
      {
        ...paused,
        unknownIntervals: [],
        segments: [segment('old', 1, wake, at('08:55'), 'work', '睡前整理')],
      },
      at('09:00'),
    );
    data.cycles[0].closedAtMs = at('08:55');
    data.cycles[0].lifecycle = 'closed';
    await page.addInitScript(
      (d) => localStorage.setItem('fs:waketime/data.json', JSON.stringify(d)),
      data,
    );
    await page.goto('/');
    await page.getByRole('button', { name: '记录睡眠' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('或者手动选起床时间').fill('2026-11-18T08:15');
    await dialog.getByLabel(/入睡时间/).fill('2026-11-17T23:45');
    await dialog.getByRole('button', { name: '保存并开始计时' }).click();
    await expect(dialog).toHaveCount(0);
    const { cycles } = await readHistory(page);
    expect(cycles).toHaveLength(2);
    expect(cycles[1].session?.segments[0]).toMatchObject({
      id: 'old',
      note: '睡前整理',
      endAtMs: at('00:00') - 900000,
    });
    expect(cycles[0].session?.segments[0].startAtMs).toBe(at('08:15'));
  });
});
