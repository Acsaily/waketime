import { expect, test, type Page } from '@playwright/test';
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
  await page.addInitScript((initial) => {
    const key = 'native:timer';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(initial));
    const get = (): LiveState => JSON.parse(localStorage.getItem(key)!);
    const save = (state: LiveState) => {
      localStorage.setItem(key, JSON.stringify(state));
      return state;
    };
    const plugins = {
      WakeTimer: ['getState', 'startCycle', 'replaceStateIfUnchanged', 'finishMaintenance', 'lap'],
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
        nativeCallback: () => 'fixture-listener',
        nativePromise: async (plugin: string, method: string, args: Record<string, unknown>) => {
          if (plugin === 'WakeTimer') {
            const state = get();
            if (method === 'getState') return state;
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
  await page.goto('/');
  if (mode !== 'midnight') await page.getByRole('button', { name: '记录睡眠' }).click();
  return page.getByRole('dialog');
}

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
    expect((await readHistory(page)).cycles[0].unknownIntervals).toEqual([]);
  });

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
