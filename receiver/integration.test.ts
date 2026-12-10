import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import { X509Certificate, createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { openReceiver } from './server';
import { createSyncCoordinator, parsePairCode, type SyncPort } from '../src/sync/index';
import { defaultData, projectMirror, readRestoreBackup } from '../src/application/index';
import { cycle, segment, T, H } from '../tests/fixtures';

// Actual browser management + actual phone sync coordinator + actual SQLite over HTTPS.
// Only synthetic records and the temporary local TLS identity are used.
test('phone coordinator survives disconnect and acknowledgement loss, then browser downloads committed history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'waketime-integrated-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  const gitOpenSsl = join(
    process.env.ProgramFiles || 'C:/Program Files',
    'Git',
    'usr',
    'bin',
    'openssl.exe',
  );
  const openssl =
    process.env.OPENSSL_BIN ||
    (process.platform === 'win32' && existsSync(gitOpenSsl) ? gitOpenSsl : 'openssl');
  let server: ReturnType<typeof openReceiver> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    execFileSync(
      openssl,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        keyPath,
        '-out',
        certPath,
      ],
      { stdio: 'ignore' },
    );
    const cert = readFileSync(certPath, 'utf8');
    const key = readFileSync(keyPath);
    server = openReceiver({
      databasePath: join(dir, 'test.sqlite'),
      password: 'synthetic-integration-only',
      origin: 'https://127.0.0.1:0',
      cert,
      key,
      certificatePem: cert,
      now: Date.now,
    });
    await new Promise<void>((resolve) => server!.server.listen(0, '127.0.0.1', resolve));
    const origin = `https://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
    // Chromium process only: recognize this ephemeral certificate's public key.
    // The sync HTTP adapter below uses standard CA and hostname verification.
    const spki = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
    const pin = createHash('sha256').update(spki).digest('base64');
    browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${pin}`] });
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(origin);
    await page.getByLabel('管理密码').fill('synthetic-integration-only');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByLabel('新数据集名称').fill('合成联调');
    await page.getByRole('button', { name: '创建数据集' }).click();
    await page.getByRole('button', { name: '生成新配对码' }).click();
    const pairingText = await page.getByLabel('一次性配对码').inputValue();
    const pairing = parsePairCode(pairingText);
    assert.equal(pairing.url, origin);
    const data = defaultData();
    data.cycles = [cycle([segment('lap-1', T, T + H, 'work', '初始合成记录')], 'cycle-a')];
    let durable: string | null = null;
    let offline = false;
    let loseAck = false;
    const port: SyncPort = {
      async load() {
        return durable;
      },
      async save(text) {
        durable = text;
      },
      async request(input) {
        if (offline) throw new Error('synthetic network offline');
        const result = await new Promise<{ status: number; body: unknown }>((resolve, reject) => {
          const req = request(
            `${input.url}/api/v1/${input.path}`,
            {
              method: input.body === undefined ? 'GET' : 'POST',
              ca: input.certificatePem,
              headers: {
                ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}),
                'Content-Type': 'application/json',
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (chunk: Buffer) => chunks.push(chunk));
              res.on('end', () =>
                resolve({
                  status: res.statusCode!,
                  body: JSON.parse(Buffer.concat(chunks).toString()),
                }),
              );
            },
          );
          req.on('error', reject);
          req.end(input.body === undefined ? undefined : JSON.stringify(input.body));
        });
        if (loseAck && input.path === 'sync' && input.body !== undefined) {
          loseAck = false;
          throw new Error('synthetic lost acknowledgement');
        }
        return result;
      },
    };
    const newClient = () =>
      createSyncCoordinator({
        port,
        readSnapshot: async () => projectMirror(data),
        requestId: randomUUID,
      });
    let phone = newClient();
    await phone.initialize();
    await phone.pair(pairing, '合成手机', true);
    await phone.syncNow();
    assert.equal(phone.getSnapshot().revision, 1);
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.getByText('初始合成记录', { exact: true }).waitFor();
    offline = true;
    data.cycles[0].session!.segments[0].note = '离线修改';
    phone.markDirty();
    await phone.syncNow();
    assert.equal(phone.getSnapshot().revision, 1);
    assert.equal(phone.getSnapshot().pending, true);
    offline = false;
    loseAck = true;
    await phone.syncNow();
    assert.equal(phone.getSnapshot().revision, 1);
    // A later edit must not mutate the in-flight durable request.
    data.cycles[0].session!.segments[0].note = '后续修改';
    phone = newClient();
    await phone.initialize();
    await phone.syncNow();
    assert.equal(phone.getSnapshot().revision, 3);
    assert.equal(phone.getSnapshot().pending, false);
    await phone.syncNow();
    assert.equal(phone.getSnapshot().revision, 3);
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.getByText('后续修改', { exact: true }).waitFor();
    await page.getByRole('button', { name: '查看版本 2', exact: true }).click();
    await page.getByText('离线修改', { exact: true }).waitFor();
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载版本 2 JSON', exact: true }).click();
    const download = await downloaded;
    const path = await download.path();
    assert.ok(path);
    const json = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(json.exportScope, 'history');
    assert.equal(json.timerState, undefined);
    assert.equal(
      readRestoreBackup(json, () => T + 4 * H).cycles[0].session!.segments[0].note,
      '离线修改',
    );
    await phone.unpair();
    assert.equal(phone.getSnapshot().dataset, null);
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await page.getByText('没有已授权手机', { exact: true }).waitFor();
  } finally {
    await browser?.close();
    if (server) {
      await new Promise<void>((resolve) => server!.server.close(() => resolve()));
      server.close();
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
