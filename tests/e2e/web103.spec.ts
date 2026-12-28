import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { golden, H, makeCycle, makeSegment } from '../fixtures/synthetic';

test.use({ viewport: { width: 375, height: 812 }, timezoneId: 'Asia/Shanghai', locale: 'zh-CN' });

function syntheticData() {
  const data = golden();
  const close = Date.parse('2026-11-07T00:53:00+08:00');
  const wake = Date.parse('2026-11-06T08:00:00+08:00');
  const end = Date.parse('2026-11-07T09:57:00+08:00');
  const history = makeCycle('2026-11-06', wake, 8 * H, close, [
    makeSegment('normal', 1, wake, close - H, 'daily'),
    makeSegment('overrun', 2, close - H, end, 'work', '合成尾段'),
  ]);
  data.cycles = [11, 10, 9].map((day, index) => {
    const date = `2026-11-${String(day).padStart(2, '0')}`;
    const start = Date.parse(`${date}T07:30:00+08:00`);
    return makeCycle(date, start, 8 * H, start + 16 * H, [
      makeSegment(`${day}-1`, 1, start, start + 2 * H, 'daily'),
      makeSegment(`${day}-2`, 2, start + 2 * H, start + (8 + index) * H),
      makeSegment(`${day}-3`, 3, start + (8 + index) * H, start + 11 * H, 'cat-study'),
      makeSegment(`${day}-4`, 4, start + 11 * H, start + 14.5 * H, 'daily'),
    ]);
  });
  data.cycles.push(history);
  return data;
}

function webChecks(page: Page, info: TestInfo) {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  const check = async (filename?: string) => {
    const dimensions = await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        document
          .getAnimations()
          .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
          .map((animation) => animation.finished.catch(() => undefined)),
      );
      return [
        innerWidth,
        innerHeight,
        document.documentElement.scrollWidth,
        ...Array.from(document.querySelectorAll<HTMLElement>('.sheet')).map(
          (sheet) => sheet.scrollWidth,
        ),
      ];
    });
    expect(dimensions.slice(0, 3)).toEqual([375, 812, 375]);
    for (const width of dimensions.slice(3)) expect(width).toBeLessThanOrEqual(375);
    expect(errors).toEqual([]);
    if (filename) await page.screenshot({ path: info.outputPath(filename) });
  };
  const records = () => page.evaluate(() => JSON.parse(localStorage.getItem('waketime.data')!));
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' });
  const switchTab = async (name: string) => {
    await page.locator('.tabbar button').filter({ hasText: name }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
  };
  return { check, records, button, switchTab, errors };
}

test('今日锚点、价值模板、周构成和越界修正持久化', async ({ page, browser }, info) => {
  const { check, records, button, switchTab, errors } = webChecks(page, info);
  const fixture = syntheticData();
  await page.clock.setFixedTime(Date.parse('2026-11-12T23:08:00+08:00'));
  await page.addInitScript((data) => {
    if (!localStorage.getItem('waketime.data'))
      localStorage.setItem('waketime.data', JSON.stringify(data));
  }, fixture);
  await page.goto('/');
  const anchor = button(/想几点睡/);
  await expect(anchor).toContainText('准备休息');
  await expect(anchor).toContainText('22 分');
  await check('01-today-anchor.png');
  await anchor.click();
  await page.getByLabel('目标入睡时间').fill('00:15');
  await page.getByLabel('仅今晚调整目标时间').check();
  await check();
  await button('保存提醒').click();
  await expect(anchor).toContainText('1 小时 7 分');
  expect((await records()).settings.sleepAnchor.targetTime).toBe('23:30');
  await page.clock.setFixedTime(Date.parse('2026-11-13T00:20:00+08:00'));
  await expect(anchor).toContainText('已超过目标入睡 5 分钟');
  await anchor.click();
  await page.getByLabel('今日页提醒').uncheck();
  await button('保存提醒').click();
  await page.reload();
  await expect(anchor).toContainText('提醒已关闭');
  await page.clock.setFixedTime(Date.parse('2026-11-12T23:08:00+08:00'));
  await switchTab('统计');
  await page.getByRole('tab', { name: '分类管理' }).click();
  await expect(button('价值模块')).toHaveAttribute('aria-pressed', 'true');
  const dialog = page.getByRole('dialog');
  await check();
  for (const preset of ['上班稳态模板', 'Gap 自主进阶模板']) {
    page.once('dialog', (confirm) => confirm.accept());
    await button(preset).click();
  }
  await button('自主学习与创作').click();
  await expect(dialog).toBeVisible();
  await page.getByLabel('档位名称').fill('深度创作');
  await page.getByLabel('档位颜色').fill('#5ae3be');
  await button('保存档位').click();
  await button('＋ 新建档位').click();
  await page.getByLabel('档位名称').fill('合成临时档位');
  await button('保存档位').click();
  await button('上移合成临时档位').click();
  const row = page.locator('.tier-edit').filter({ hasText: '合成临时档位' });
  await row.getByText('归档').click();
  await row.getByText('恢复').click();
  page.once('dialog', (confirm) => confirm.accept());
  await row.getByText('删除').click();
  await expect(row).toHaveCount(0);
  await button('细分模块').click();
  await page.getByLabel('学习价值档位').selectOption('leisure');
  await check();
  await page.getByRole('tab', { name: '分类统计' }).click();
  const chart = page.getByRole('region', { name: '时间价值构成' });
  await expect(chart).toContainText('深度创作');
  await expect(chart).toContainText('72h');
  await expect(chart.locator('.value-stack button')).toHaveCount(5);
  await check('02-stats-value-tiers.png');
  await expect(chart.getByRole('combobox')).toHaveCount(0);
  await chart.getByText('兴趣探索').click();
  await expect(chart.locator('button.value-row')).toContainText('6h');
  await expect(page.locator('.tier-trend title').first()).toContainText('1h · 4.2%');
  await check();
  await switchTab('设置');
  await expect(page.getByText(/周期结束于 次日 00:53/)).toBeVisible();
  await expect(page.getByText('09:04:00')).toBeVisible();
  await expect(page.getByText('01:00:00')).toBeVisible();
  await check('03-settings-repair-and-tiers.png');
  await button(/时间价值模板与映射/).click();
  await expect(button('深度创作')).toBeVisible();
  await button('细分模块').click();
  await expect(page.getByLabel('学习价值档位')).toHaveValue('leisure');
  await check();
  await button('关闭').click();
  expect((await records()).cycles.at(-1).session.segments[1].endAtMs).toBe(
    fixture.cycles.at(-1)!.session!.segments[1].endAtMs,
  );
  await button('一键修正越界尾段').click();
  await expect(page.getByText(/已修正 1 个越界尾段/)).toBeVisible();
  await page.reload();
  await switchTab('设置');
  await expect(button('一键修正越界尾段')).toHaveCount(0);
  const saved = await records();
  expect(saved.cycles.at(-1).session.segments).toEqual([
    fixture.cycles.at(-1)!.session!.segments[0],
    { ...fixture.cycles.at(-1)!.session!.segments[1], endAtMs: fixture.cycles.at(-1)!.closedAtMs },
  ]);
  expect(saved.settings.valueTiers[0]).toMatchObject({ name: '深度创作', color: '#5ae3be' });
  expect(saved.settings.categories).toContainEqual(
    expect.objectContaining({ id: 'cat-study', valueTierId: 'leisure' }),
  );
  await check();
  console.log(`Chrome ${browser.version()} · 375×812 · ${errors.length} errors · no overflow`);
});

test('R1 统计周期、档位联动、三层归属与刷新读回', async ({ page, browser }, info) => {
  const { check, button, switchTab, records, errors } = webChecks(page, info);
  const fixture = golden();
  fixture.settings.categories.push(
    { id: 'growth', name: '自我提升', archived: false, color: '#52d7b0' },
    { id: 'fun', name: '娱乐', archived: false, color: '#ffc36a' },
  );
  fixture.cycles = [5, 7, 4, 6, 7, 3, 3]
    .map((hours, index) => {
      const date = `2026-11-${String(index + 9).padStart(2, '0')}`;
      const start = Date.parse(`${date}T07:30:00+08:00`);
      const times = [0, hours - 1, hours, hours + 2, 13, 15, 16];
      const segments = ['work', 'cat-study', 'growth', 'daily', 'fun', 'unclassified'].map(
        (category, part) =>
          makeSegment(
            `${date}-${part}`,
            part + 1,
            start + times[part] * H,
            start + times[part + 1] * H,
            category,
          ),
      );
      return makeCycle(date, start, 8 * H, start + 16 * H, segments);
    })
    .reverse();
  for (let day = 8; day >= 2; day--) {
    const date = `2026-11-0${day}`;
    const start = Date.parse(`${date}T07:30:00+08:00`);
    fixture.cycles.push(
      makeCycle(date, start, 9 * H, start + 15 * H, [
        makeSegment(`${date}-work`, 1, start, start + 6 * H, 'work'),
        makeSegment(`${date}-daily`, 2, start + 6 * H, start + 15 * H, 'daily'),
      ]),
    );
  }
  await page.clock.setFixedTime(Date.parse('2026-11-15T23:45:00+08:00'));
  await page.addInitScript((data) => {
    if (!localStorage.getItem('waketime.data'))
      localStorage.setItem('waketime.data', JSON.stringify(data));
  }, fixture);
  await page.goto('/');
  await switchTab('统计');
  const chart = page.getByRole('region', { name: '时间价值构成' });
  await expect(
    page.locator('.stats-overview + .value-chart + [aria-label="数值口径"] + .stats-trend'),
  ).toHaveCount(1);
  await expect(page.locator('.stats-total')).toHaveText('112h');
  await expect(chart.getByRole('combobox')).toHaveCount(0);
  await expect(chart).toContainText('168h');
  await expect(page.locator('.stats-line polyline')).toHaveCount(2);
  await check('01-stats-overview.png');
  await chart.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(chart).toBeInViewport({ ratio: 1 });
  const initialScroll = await page.evaluate(() => scrollY);
  await chart.getByText('高价值产出').click();
  expect(await page.evaluate(() => scrollY)).toBe(initialScroll);
  await expect(button('高价值产出 49h 29%')).toHaveAttribute('aria-pressed', 'true');
  await expect(chart.locator('.value-groups .value-row')).toHaveText([
    '工作35h71%',
    '自我提升14h29%',
  ]);
  const trend = page.getByRole('img', { name: '高价值产出趋势与占比' });
  await expect(trend.locator('path')).toHaveCount(2);
  await expect(trend.locator('circle')).toHaveCount(14);
  await expect(trend.locator('title').first()).toContainText('7h · 29.2%');
  await expect(chart).toBeInViewport({ ratio: 1 });
  const details = await chart.evaluate((element) => element.getBoundingClientRect().toJSON());
  expect(details.top).toBeGreaterThanOrEqual(
    await page
      .locator('.stats-period-bar')
      .evaluate((element) => element.getBoundingClientRect().bottom),
  );
  expect(details.bottom).toBeLessThan(
    await page.locator('.tabbar').evaluate((element) => element.getBoundingClientRect().top),
  );
  await check('02-stats-tier-focused.png');
  await trend.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(trend).toBeInViewport({ ratio: 1 });
  const footerTop = await page
    .locator('.tabbar')
    .evaluate((element) => element.getBoundingClientRect().top);
  expect(await trend.evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThan(
    footerTop,
  );
  await trend.locator('rect').nth(1).click();
  await expect(page.locator('.tier-trend output')).toContainText('9h · 37.5%');
  await button('上一个周期').click();
  await expect(button('高价值产出 42h 25%')).toBeVisible();
  await button('下一个周期').click();
  await expect(chart).toContainText('168h');
  await button('月').click();
  await expect(trend.locator('title')).toHaveCount(30);
  await check();
  await button('年').click();
  await expect(trend.locator('title')).toHaveCount(12);
  await expect(page.getByText('每月占比')).toBeVisible();
  await check();
  await button('周').click();
  await button(/睡眠恢复色块/).click();
  await expect(page.getByRole('img', { name: '睡眠恢复趋势与占比' })).toBeVisible();
  await chart.getByText('时间价值构成').click();
  await expect(chart.locator('button.value-row')).toHaveCount(5);
  await expect(page.locator('.stats-line polyline')).toHaveCount(2);
  await page.getByRole('tab', { name: '分类管理' }).click();
  await expect(button('价值模块')).toHaveAttribute('aria-pressed', 'true');
  await check('03-three-layer-manager.png');
  await button('大类模块').click();
  await expect(page.getByLabel('学习价值档位')).toHaveCount(0);
  await page.getByLabel('工作价值档位').selectOption('necessary');
  await check();
  await button('细分模块').click();
  const mapping = page.getByLabel('学习价值档位');
  await expect(mapping.locator('option:checked')).toHaveText('继承 · 必要日常');
  await mapping.selectOption('leisure');
  await button('修改学习的归属').click();
  await page.getByLabel('学习归属').selectOption('growth');
  await button('保存归属').click();
  await expect(button('收起自我提升的小标签')).toBeVisible();
  await expect(mapping).toHaveValue('leisure');
  await mapping.selectOption('');
  await expect(mapping.locator('option:checked')).toHaveText('继承 · 高价值产出');
  await check();
  await page.reload();
  const saved = await records();
  expect(saved.settings.categories.find((item: { id: string }) => item.id === 'cat-study')).toEqual(
    {
      ...fixture.settings.categories.find((item) => item.id === 'cat-study'),
      parentId: 'growth',
    },
  );
  expect(saved.settings.categories).toContainEqual(
    expect.objectContaining({ id: 'work', valueTierId: 'necessary' }),
  );
  expect(saved.cycles).toEqual(fixture.cycles);
  await switchTab('统计');
  await chart.getByText('高价值产出').click();
  await expect(chart.locator('.value-groups .value-row')).toHaveText(['自我提升21h100%']);
  await check();
  console.log(`Chrome ${browser.version()} · R1 · 375×812 · ${errors.length} errors · no overflow`);
});
