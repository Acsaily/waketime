import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import type { AppData } from '../../src/application/index';

const golden = (): AppData =>
  JSON.parse(readFileSync(new URL('../fixtures/schema-3.json', import.meta.url), 'utf8'));
const N = Date.parse('2026-11-13T08:00:00+08:00');
const storageKey = 'waketime.data';
const shotDir = 'test-results/manual-sleep';

async function readRecords(page: Page) {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)!),
    storageKey,
  ) as Promise<AppData>;
}

async function openApp(page: Page) {
  await page.clock.setFixedTime(N);
  await page.addInitScript(
    ({ key, data }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(data));
    },
    { key: storageKey, data: golden() },
  );
  await page.goto('/');
  await expect(page.getByRole('button', { name: '录入昨晚的睡眠' })).toBeVisible();
}

async function shot(page: Page, name: string) {
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: `${shotDir}/${name}.png`, fullPage: true });
}

test.describe('manual sleep onset in the existing next-day dialog', () => {
  test.use({
    viewport: { width: 375, height: 812 },
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
  });

  test('default, cross-midnight submit, invalid order and activity overlap', async ({ page }) => {
    await openApp(page);
    const before = await readRecords(page);

    await page.getByRole('button', { name: '录入昨晚的睡眠' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const wake = dialog.getByLabel('或者手动选起床时间');
    const sleep = dialog.getByLabel(/入睡时间/);
    await expect(wake).toHaveValue('2026-11-13T07:00');
    await expect(sleep).toHaveValue('2026-11-12T23:30');
    await expect(dialog.getByText(/^推算：昨晚/)).toContainText('7h30m');
    await shot(page, '01-default-derived');

    // 跨午夜：入睡 22:15 在前一天，起床 07:00 在第二天。
    await sleep.fill('2026-11-12T22:15');
    await expect(dialog.getByText(/^手动：/)).toContainText('2026-11-12 22:15');
    await expect(dialog.getByText(/^手动：/)).toContainText('2026-11-13 07:00');
    await expect(dialog.getByText(/^手动：/)).toContainText('8h45m');
    await shot(page, '02-manual-cross-midnight');

    await dialog.getByRole('button', { name: '保存并开始计时' }).click();
    await expect(dialog).toHaveCount(0);
    await shot(page, '05-submitted-closed');
    // 浏览器没有原生计时权威，保存只关闭对话框，不改写本地记录。
    expect(await readRecords(page)).toEqual(before);

    // 无效顺序：手动入睡晚于起床。
    await page.getByRole('button', { name: '录入昨晚的睡眠' }).click();
    const invalid = page.getByRole('dialog');
    await invalid.getByLabel(/入睡时间/).fill('2026-11-13T08:00');
    await expect(invalid.getByRole('alert')).toContainText('起床时间要晚于入睡时间');
    await invalid.getByRole('button', { name: '保存并开始计时' }).click();
    await expect(invalid).toBeVisible();
    await shot(page, '03-invalid-order');
    await invalid.getByRole('button', { name: '关闭' }).click();

    // 与已有活动重叠：当前周期开放段从 11-12 09:00 开始，手动入睡早于它。
    await page.getByRole('button', { name: '录入昨晚的睡眠' }).click();
    const overlap = page.getByRole('dialog');
    await overlap.getByLabel('或者手动选起床时间').fill('2026-11-12T13:00');
    await overlap.getByLabel(/入睡时间/).fill('2026-11-12T08:30');
    await expect(overlap.getByRole('alert')).toContainText('不能早于或等于已有记录的最后时间');
    await shot(page, '04-overlap');
    await overlap.getByRole('button', { name: '关闭' }).click();

    // 原快速路径仍可用。
    await page.getByRole('button', { name: '录入昨晚的睡眠' }).click();
    const quick = page.getByRole('dialog');
    await quick.getByRole('button', { name: /我现在起床了/ }).click();
    await expect(quick.getByLabel(/入睡时间/)).toHaveValue('2026-11-13T00:30');
    await quick.getByRole('button', { name: '保存并开始计时' }).click();
    await expect(quick).toHaveCount(0);
  });
});
