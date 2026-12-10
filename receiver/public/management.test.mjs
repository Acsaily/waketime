// Isolated browser acceptance: node --test receiver/public/management.test.mjs
// The API fixture holds synthetic data only; no receiver database or real phone is used.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

const start = Date.UTC(2026, 11, 10, 0);
const record = {
  schemaVersion: 4,
  appVersion: '0.9.1',
  statisticsVersion: 2,
  exportScope: 'history',
  exportedAtMs: start + 7200000,
  settings: { categories: [{ id: 'work', name: '工作', archived: false }] },
  cycles: [
    {
      id: 'cycle-1',
      timeZone: 'Asia/Shanghai',
      sleepAtMs: start - 28800000,
      wakeAtMs: start,
      sleepDurationMs: 28800000,
      awakeBudgetMs: 57600000,
      targetAtMs: start + 57600000,
      sleepMetrics: { score: 85, reportedTotalMs: 28800000, note: '睡眠备注' },
      screenshotPath: null,
      source: 'manual',
      lifecycle: 'active',
      session: {
        id: 'session-1',
        status: 'running',
        startedAtMs: start,
        segments: [
          {
            id: 'segment-1',
            seq: 1,
            startAtMs: start,
            endAtMs: start + 3600000,
            note: '<b>合成活动备注</b>',
            category: 'work',
            source: 'app',
          },
          {
            id: 'segment-2',
            seq: 2,
            startAtMs: start + 3600000,
            endAtMs: 0,
            note: '开放段',
            category: 'work',
            source: 'notification',
          },
        ],
      },
      closedAtMs: null,
      flags: [],
      createdAtMs: start,
      updatedAtMs: start,
    },
  ],
  unknownIntervals: [],
  dayResolutions: [],
  cycleSummaries: [
    {
      cycleId: 'cycle-1',
      mainSleepMs: 28800000,
      totalSleepMs: 28800000,
      napMs: 0,
      awakeMs: 7200000,
      unknownMs: 0,
      workMs: 7200000,
      dailyMs: 0,
      unclassifiedMs: 0,
      categoryMs: { work: 7200000 },
    },
  ],
  trend: [],
  trendSummary: {},
};

async function fixture() {
  let authenticated = false;
  let failNext = false;
  const calls = [];
  const datasets = [
    {
      id: 'a',
      name: '<b>合成数据集</b>',
      revision: 2,
      cycleCount: 1,
      lastSuccessAt: start,
      historyLimit: 5,
      writer: { id: 'w', name: '测试手机' },
      hasMirror: true,
    },
  ];
  const files = {
    '/': ['index.html', 'text/html'],
    '/index.html': ['index.html', 'text/html'],
    '/app.js': ['app.js', 'text/javascript'],
    '/styles.css': ['styles.css', 'text/css'],
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const reply = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    try {
      if (files[url.pathname]) {
        const [file, mime] = files[url.pathname];
        const data = await readFile(new URL(file, import.meta.url));
        res.writeHead(200, { 'Content-Type': mime });
        return res.end(data);
      }
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const input = body.length ? JSON.parse(Buffer.concat(body)) : undefined;
      calls.push({ method: req.method, path: url.pathname, query: url.search, body: input });
      if (url.pathname === '/admin/login') {
        authenticated = input.password === 'synthetic';
        return reply(authenticated ? 200 : 401, authenticated ? {} : { error: '密码错误' });
      }
      if (!authenticated) return reply(401, { error: '未登录' });
      if (failNext) {
        failNext = false;
        return reply(500, { error: '合成错误' });
      }
      if (url.pathname === '/admin/logout') {
        authenticated = false;
        return reply(200, {});
      }
      if (url.pathname === '/admin/api/datasets') {
        if (req.method === 'GET') return reply(200, { datasets });
        if (req.method === 'POST') {
          datasets.push({
            id: 'b',
            name: input.name,
            revision: 0,
            cycleCount: 0,
            lastSuccessAt: null,
            historyLimit: 5,
            writer: null,
            hasMirror: false,
          });
          return reply(200, { id: 'b' });
        }
      }
      const match = /^\/admin\/api\/datasets\/([^/]+)(.*)$/.exec(url.pathname);
      const dataset = datasets.find((d) => d.id === match?.[1]);
      if (!dataset) return reply(404, { error: 'not found' });
      if (match[2] === '/pair')
        return reply(200, { pairingCode: 'synthetic-code', expiresAt: Date.now() + 600000 });
      if (match[2] === '/revoke') {
        dataset.writer = null;
        return reply(200, {});
      }
      if (match[2] === '/history')
        return reply(200, {
          versions: dataset.hasMirror
            ? [{ revision: 1, createdAt: start - 1000, cycleCount: 1 }]
            : [],
        });
      if (match[2] === '/current' || match[2] === '/history/1') {
        if (!dataset.hasMirror) return reply(404, { error: 'no mirror' });
        if (url.search === '?download=1')
          res.setHeader('Content-Disposition', 'attachment; filename="synthetic.json"');
        return reply(
          200,
          match[2] === '/current'
            ? record
            : { ...record, cycles: [{ ...record.cycles[0], id: 'historical-cycle' }] },
        );
      }
      if (!match[2] && req.method === 'PATCH') {
        dataset.historyLimit = input.historyLimit;
        return reply(200, {});
      }
      if (!match[2] && req.method === 'DELETE') {
        datasets.splice(datasets.indexOf(dataset), 1);
        return reply(200, {});
      }
      return reply(404, { error: 'unexpected request' });
    } catch {
      res.writeHead(404);
      res.end('UI unavailable');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  return {
    page,
    calls,
    expire: () => {
      authenticated = false;
    },
    fail: () => {
      failNext = true;
    },
    open: () => page.goto(`http://127.0.0.1:${server.address().port}/`),
    close: async () => {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
async function visible(locator) {
  await locator.waitFor({ state: 'visible', timeout: 4000 });
}
async function login(page) {
  await visible(page.getByLabel('管理密码'));
  await page.getByLabel('管理密码').fill('synthetic');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await visible(page.getByText('<b>合成数据集</b>', { exact: true }).first());
}

test('same-origin management: records, downloads, explicit confirmations, settings and session expiry', async () => {
  const f = await fixture();
  const { page, calls } = f;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await f.open();
    await login(page);
    await visible(page.getByText('<b>合成活动备注</b>', { exact: true }));
    assert.equal(await page.locator('b').count(), 0, 'notes and names must remain literal text');
    await visible(page.getByText('开放段', { exact: true }));
    await visible(page.getByText(/开放段（未结束） · 通知栏/));
    await visible(page.getByText('测试手机', { exact: true }));
    await page.getByRole('link', { name: '配对与管理', exact: true }).click();
    assert.equal(new URL(page.url()).hash, '#settings-panel');
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    if (process.env.WAKETIME_UI_SCREENSHOTS) {
      await page.screenshot({
        path: `${process.env.WAKETIME_UI_SCREENSHOTS}/receiver-mobile.png`,
        fullPage: true,
      });
      await page.setViewportSize({ width: 1120, height: 900 });
      await page.screenshot({
        path: `${process.env.WAKETIME_UI_SCREENSHOTS}/receiver-desktop.png`,
        fullPage: true,
      });
      await page.setViewportSize({ width: 360, height: 800 });
    }

    await page.getByRole('button', { name: '查看版本 1' }).click();
    await visible(page.getByText('historical-cycle', { exact: true }));
    assert.equal(await page.evaluate(() => document.activeElement.id), 'records-panel');
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载版本 1 JSON' }).click();
    const download = await downloadPromise;
    const saved = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.equal(saved.cycles[0].id, 'historical-cycle');
    assert(
      calls.some((c) => c.path === '/admin/api/datasets/a/history/1' && c.query === '?download=1'),
    );
    const current = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载当前 JSON' }).click();
    assert.deepEqual(JSON.parse(await readFile(await (await current).path(), 'utf8')), record);

    for (const [button, path] of [
      ['生成转移配对码', '/pair'],
      ['撤销写入授权', '/revoke'],
      ['删除数据集', ''],
    ]) {
      const before = calls.length;
      page.once('dialog', (dialog) => dialog.dismiss());
      await page.getByRole('button', { name: button, exact: true }).click();
      assert.equal(
        calls
          .slice(before)
          .some((c) => c.path === `/admin/api/datasets/a${path}` && c.method !== 'GET'),
        false,
      );
    }
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '生成转移配对码' }).click();
    await visible(page.getByLabel('一次性配对码'));
    assert.equal(await page.getByLabel('一次性配对码').inputValue(), 'synthetic-code');
    assert(calls.some((c) => c.path.endsWith('/a/pair') && c.body.mode === 'transfer'));
    await visible(page.getByText(/有效至/));
    await page.getByLabel('历史保留份数').fill('0');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '保存保留设置' }).click();
    await visible(page.getByText('历史保留设置已保存。'));
    assert(calls.some((c) => c.method === 'PATCH' && c.body.historyLimit === 0));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '撤销写入授权' }).click();
    await visible(page.getByText('没有已授权手机', { exact: true }));
    assert.equal(await page.getByLabel('一次性配对码').count(), 0);

    await page.getByLabel('新数据集名称').fill('第二组');
    await page.getByRole('button', { name: '创建数据集' }).click();
    await visible(page.getByText('尚未收到镜像。', { exact: true }));
    await page.getByRole('button', { name: '生成新配对码' }).click();
    await visible(page.getByLabel('一次性配对码'));
    assert(calls.some((c) => c.path.endsWith('/b/pair') && c.body.mode === 'new'));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '删除数据集' }).click();
    await visible(page.getByText('数据集已删除。'));
    assert(calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/b')));
    f.fail();
    await page.getByRole('button', { name: '刷新' }).click();
    await visible(page.getByText(/合成错误/));
    f.expire();
    await page.getByRole('button', { name: '刷新' }).click();
    await visible(page.getByLabel('管理密码'));
    assert.equal(await page.getByText('<b>合成活动备注</b>', { exact: true }).count(), 0);
    assert.equal(await page.getByText('<b>合成数据集</b>', { exact: true }).count(), 0);
    await login(page);
    await page.getByRole('button', { name: '退出登录' }).click();
    await visible(page.getByLabel('管理密码'));
    assert.equal(await page.getByText('<b>合成数据集</b>', { exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await f.close();
  }
});
