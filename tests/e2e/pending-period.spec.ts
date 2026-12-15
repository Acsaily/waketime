import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { AppData } from '../../src/application/index';
import { cycle, H, segment } from '../fixtures';

const monday = Date.parse('2026-11-16T00:00:00+08:00');
const sunday = monday - 24 * H;
const minute = 60_000;
const fixture: AppData = JSON.parse(
  readFileSync(new URL('../fixtures/schema-3.json', import.meta.url), 'utf8'),
);

test.use({
  viewport: { width: 360, height: 800 },
  timezoneId: 'Asia/Shanghai',
  reducedMotion: 'reduce',
});

function night(id: string, wake: number, start: number, end: number) {
  const c = cycle(
    [
      segment('day', wake, start),
      { ...segment('tail', start, end, 'pre-sleep', '合成尾段'), seq: 2 },
    ],
    id,
  );
  return {
    ...c,
    sleepAtMs: wake - 8 * H,
    wakeAtMs: wake,
    targetAtMs: wake + 16 * H,
    session: { ...c.session!, id: `session-${id}`, startedAtMs: wake },
    createdAtMs: wake,
    updatedAtMs: end,
    closedAtMs: end,
  };
}
const saturdayNight = night('2026-11-14', sunday - 16 * H, sunday + H, sunday + 2 * H);
const crossing = night(
  '2026-11-15',
  monday - 16 * H,
  monday - 20 * minute + 123,
  monday + 40 * minute + 123,
);

async function stats(page: Page) {
  await page.getByRole('button', { name: /统计/ }).click();
  await expect(page.locator('.stats-total')).toBeVisible();
}
async function open(page: Page, cycles: AppData['cycles'], now = monday + 9 * H) {
  await page.clock.setFixedTime(now);
  await page.addInitScript(
    (data) => {
      if (!localStorage.getItem('waketime.data'))
        localStorage.setItem('waketime.data', JSON.stringify(data));
    },
    { ...fixture, cycles },
  );
  await page.goto('/');
  await stats(page);
}
async function shot(page: Page, info: TestInfo, name: string) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
        .map((a) => a.finished.catch(() => undefined)),
    );
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.screenshot({ path: info.outputPath(`${name}.png`) });
}
async function history(page: Page, day: number) {
  await page.getByRole('button', { name: /历史/ }).click();
  await page.getByRole('tab', { name: '每日明细' }).click();
  await page
    .locator('.history-cal-cell')
    .filter({ hasText: new RegExp(`^${day}`) })
    .click();
  return page.locator('.day-timeline');
}

test('last week is absent this week even for a same-day segment', async ({ page }, info) => {
  await open(page, [night('2026-11-14', sunday - 16 * H, sunday - 2 * H, sunday - H)]);
  await shot(page, info, 'this-week');
  await expect(page.locator('.stats-pending')).toHaveCount(0);
});

test('Sunday after a Saturday wake matches Sunday history, then rolls off on Monday', async ({
  page,
}, info) => {
  await open(page, [saturdayNight], sunday + 22 * H);
  const row = page.locator('.pending-row');
  await shot(page, info, 'sunday');
  await row.getByText('选择分类分配…').click();
  const dialog = page.getByRole('dialog');
  await shot(page, info, 'sunday-dialog');
  await expect.soft(dialog).toContainText('2026-11-15 01:00');
  await dialog.getByText('取消').click();
  await expect.soft(row).toContainText('2026-11-15 01:00');
  await page.clock.setFixedTime(monday + minute);
  await expect(page.locator('.stats-period-nav')).toContainText('11/16');
  await expect.soft(row).toHaveCount(0);
  await page.getByLabel('上一个周期').click();
  await expect(row).toHaveCount(1);
  const timeline = await history(page, 15);
  await expect(timeline.getByRole('button', { name: /睡前时间/ })).toContainText('01:00 – 02:00');
  await timeline.scrollIntoViewIfNeeded();
  await shot(page, info, 'sunday-history');
  await page.locator('.history-cal-cell').filter({ hasText: /^14/ }).click();
  await expect(timeline.locator('.main-sleep')).toContainText('00:00 – 08:00');
  await expect(timeline.getByRole('button', { name: /睡前时间/ })).toHaveCount(0);
});

test('cross-week allocation keeps the whole fact in its original wake-day export', async ({
  page,
}, info) => {
  await open(page, [crossing]);
  const row = page.locator('.pending-row');
  const total = page.locator('.stats-total');
  const range = '2026-11-15 23:40 – 2026-11-16 00:40';
  await shot(page, info, 'cross-week');
  await expect(total).toHaveText('40m');
  await expect(row).toContainText(range);
  await expect(row).toContainText('本期 40m');
  await page.getByLabel('上一个周期').click();
  await expect(row).toContainText('本期 19m');
  await page.getByLabel('下一个周期').click();
  await row.getByText('选择分类分配…').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(range);
  await expect(dialog).toContainText('本期以外');
  await dialog.getByRole('button', { name: /日常/ }).click();
  await shot(page, info, 'whole-dialog');
  await dialog.getByText('确认分配').click();
  await expect(row).toHaveCount(0);
  await expect(total).toHaveText('40m');
  await page.getByLabel('上一个周期').click();
  await expect(row).toHaveCount(0);
  await page.reload();
  const timeline = await history(page, 16);
  const saved = timeline.getByRole('button', { name: /日常/ });
  await expect(saved).toContainText('当日 40m');
  await expect(saved).toContainText('合成尾段');
  await saved.scrollIntoViewIfNeeded();
  await shot(page, info, 'after-reopen');
  await page.getByRole('button', { name: /设置/ }).click();
  const panel = page.getByRole('region', { name: '导出与备份' });
  await panel.getByRole('button', { name: '本周' }).click();
  await expect(panel.getByRole('button', { name: '导出 JSON' })).toBeDisabled();
  await panel.getByRole('button', { name: '上周' }).click();
  const download = page.waitForEvent('download');
  await panel.getByRole('button', { name: '导出 JSON' }).click();
  const data: AppData = JSON.parse(readFileSync((await (await download).path())!, 'utf8'));
  expect(data.cycles.map((c) => c.id)).toEqual([crossing.id]);
  expect(data.cycles[0].session!.segments[1]).toMatchObject({
    ...crossing.session.segments[1],
    category: 'daily',
  });
});

test('editing and splitting preserve both outer boundaries across a week', async ({
  page,
}, info) => {
  await open(page, [crossing]);
  const dialog = page.getByRole('dialog');
  const edit = page.getByText('细分 / 备注');
  await edit.click();
  await expect(dialog).toContainText('2026-11-15 23:40 – 2026-11-16 00:40');
  await expect(dialog).toContainText('本期以外');
  await shot(page, info, 'edit');
  await dialog.getByLabel('备注（可留空）').fill('跨周备注');
  await dialog.getByText('保存分类与备注').click();
  await expect(dialog).toHaveCount(0);
  await edit.click();
  await dialog.getByText('拆分这一段').click();
  await dialog.getByRole('button', { name: /添加分界点/ }).click();
  await dialog.getByText('预览拆分结果').click();
  await dialog.getByText('确认拆分并保存').click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await stats(page);
  await expect(page.locator('.pending-row')).toHaveCount(2);
  await expect(page.locator('.stats-pending .section-head')).toContainText('40m');
  const data: AppData = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('waketime.data')!),
  );
  const parts = data.cycles[0].session!.segments.slice(1);
  expect(parts).toMatchObject([
    { id: 'tail', startAtMs: crossing.session.segments[1].startAtMs, note: '跨周备注' },
    { endAtMs: crossing.closedAtMs, note: '跨周备注' },
  ]);
  expect(parts[0].endAtMs).toBe(parts[1].startAtMs);
});

test('month and year paging show the correct share and count all rows before display limits', async ({
  page,
}) => {
  const jan = Date.parse('2027-01-01T00:00:00+08:00');
  const c = night('2026-12-31', jan - 16 * H, jan - H, jan + 2 * H);
  const tail = c.session.segments[1];
  c.session.segments = [
    c.session.segments[0],
    { ...tail, endAtMs: jan + H },
    ...Array.from({ length: 6 }, (_, i) => ({
      ...segment(
        `extra-${i}`,
        jan + H + i * 10 * minute,
        jan + H + (i + 1) * 10 * minute,
        'pre-sleep',
      ),
      seq: i + 3,
    })),
  ];
  await open(page, [saturdayNight, c], jan + 3 * H);
  const card = page.locator('.stats-pending');
  for (const mode of ['月', '年']) {
    await page.getByRole('button', { name: mode, exact: true }).click();
    await expect(card.locator('.pending-row')).toHaveCount(6);
    await expect(card.locator('.section-head')).toContainText('本期 2h');
    await expect(card).toContainText('还有 1 段');
    await page.getByLabel('上一个周期').click();
    await expect(card.locator('.pending-row')).toHaveCount(mode === '月' ? 1 : 2);
    await expect(card.locator('.pending-row').first()).toContainText(
      '2026-12-31 23:00 – 2027-01-01 01:00',
    );
    await expect(card.locator('.pending-row').first()).toContainText('本期 1h');
    await page.getByLabel('下一个周期').click();
    await expect(card.locator('.section-head')).toContainText('本期 2h');
  }
});

test('a Monday-only tail from a second Sunday wake edits only its owner despite identical segment IDs', async ({
  page,
}) => {
  const early = night('2026-11-15', sunday + H, sunday + 2 * H, sunday + 3 * H);
  const late = night('2026-11-15-2', sunday + 12 * H, monday + H, monday + 2 * H);
  await open(page, [early, late]);
  const row = page.locator('.pending-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('2026-11-16 01:00');
  await expect(page.locator('.stats-total')).toHaveText('2h');
  await row.getByText('选择分类分配…').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).not.toContainText('本期以外');
  await dialog.getByRole('button', { name: /日常/ }).click();
  await dialog.getByText('确认分配').click();
  await expect(row).toHaveCount(0);
  await expect(page.locator('.stats-total')).toHaveText('2h');
  await page.getByLabel('上一个周期').click();
  await expect(row).toContainText('2026-11-15 02:00');
  const data: AppData = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('waketime.data')!),
  );
  expect(data.cycles.find((c) => c.id === early.id)!.session!.segments[1]).toMatchObject({
    ...early.session.segments[1],
  });
  expect(data.cycles.find((c) => c.id === late.id)!.session!.segments[1]).toMatchObject({
    ...late.session.segments[1],
    category: 'daily',
  });
});

test.describe('local daylight saving time', () => {
  test.use({ timezoneId: 'America/New_York' });
  test('the 23-hour Sunday ends at local Monday midnight', async ({ page }) => {
    const midnight = Date.parse('2026-03-09T00:00:00-04:00');
    await open(
      page,
      [night('2026-03-08', midnight - 15 * H, midnight - H, midnight + H)],
      midnight + 2 * H,
    );
    const row = page.locator('.pending-row');
    await expect(row).toContainText('本期 1h');
    await page.getByLabel('上一个周期').click();
    await expect(row).toContainText('本期 1h');
    await expect(page.locator('.stats-total')).toHaveText('15h');
  });
});
