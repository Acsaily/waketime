import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { defaultCategories } from '../src/modules/classification/index';
import { readRestoreBackup } from '../src/application/restore';
import type { Cycle } from '../src/modules/time-tracking/index';
import { openReceiver } from './server';

const password = 'synthetic test admin password';
const at = Date.UTC(2026, 0, 1, 8);
function cycle(id: string, day = 0): Cycle {
  const wake = at + day * 86400000;
  return {
    id,
    timeZone: 'UTC',
    sleepAtMs: wake - 28800000,
    wakeAtMs: wake,
    sleepDurationMs: 28800000,
    awakeBudgetMs: 57600000,
    targetAtMs: wake + 57600000,
    sleepMetrics: { score: 85, reportedTotalMs: 28800000, note: null },
    screenshotPath: null,
    source: 'manual',
    lifecycle: 'closed',
    session: null,
    closedAtMs: wake + 57600000,
    flags: [],
    createdAtMs: wake,
    updatedAtMs: wake,
  };
}
const catalog = defaultCategories();
const full = (requestId: string, baseRevision: number, upserts: Cycle[]) => ({
  requestId,
  baseRevision,
  full: true,
  upserts,
  deletedIds: [],
  categories: catalog,
  unknownIntervals: [],
  dayResolutions: [],
});
const delta = (
  requestId: string,
  baseRevision: number,
  upserts: Cycle[] = [],
  deletedIds: string[] = [],
) => ({
  requestId,
  baseRevision,
  full: false,
  upserts,
  deletedIds,
});

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'waketime-receiver-test-'));
  const keyPath = join(directory, 'key.pem');
  const certPath = join(directory, 'cert.pem');
  try {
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
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const key = readFileSync(keyPath);
  const cert = readFileSync(certPath, 'utf8');
  let now = at;
  const dbPath = join(directory, 'test.sqlite');
  // Reserve the actual ephemeral port for the advertised origin through the
  // local listener result; the application permits port 0 only in test setup.
  const options = {
    databasePath: dbPath,
    password,
    origin: 'https://127.0.0.1:0',
    certificatePem: cert,
    key,
    cert,
    now: () => now,
  };
  let receiver = openReceiver(options);
  await new Promise<void>((resolve) => receiver.server.listen(0, '127.0.0.1', resolve));
  let origin = `https://127.0.0.1:${(receiver.server.address() as AddressInfo).port}`;
  let cookie = '';
  async function call(
    path: string,
    method = 'GET',
    body?: unknown,
    token?: string,
    admin = false,
    options: { sendOrigin?: boolean } = {},
  ) {
    return new Promise<{
      status: number;
      json: Record<string, unknown>;
      headers: Record<string, unknown>;
    }>((resolve, reject) => {
      const req = request(
        origin + path,
        {
          method,
          ca: cert,
          headers: {
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(admin && cookie ? { Cookie: cookie } : {}),
            ...(options.sendOrigin === false ? {} : { Origin: origin }),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString();
            resolve({
              status: res.statusCode!,
              json: text ? JSON.parse(text) : {},
              headers: res.headers,
            });
          });
        },
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  async function login() {
    const result = await call('/admin/login', 'POST', { password });
    assert.equal(result.status, 200);
    const cookies = result.headers['set-cookie'] as string[];
    assert.match(cookies[0], /HttpOnly/);
    assert.match(cookies[0], /Secure/);
    assert.match(cookies[0], /SameSite=Strict/);
    cookie = cookies[0].split(';')[0];
  }
  async function admin(path: string, method = 'GET', body?: unknown) {
    return call('/admin/api/datasets' + path, method, body, undefined, true);
  }
  async function dataset(name: string) {
    const result = await admin('', 'POST', { name });
    assert.equal(result.status, 200);
    return result.json.id as string;
  }
  async function code(id: string, mode: 'new' | 'transfer' = 'new') {
    const result = await admin(`/${id}/pair`, 'POST', { mode });
    assert.equal(result.status, 200);
    const decoded = JSON.parse(
      Buffer.from(result.json.pairingCode as string, 'base64url').toString('utf8'),
    );
    assert.deepEqual(decoded, {
      version: 1,
      url: origin,
      code: decoded.code,
      datasetId: id,
      datasetName: decoded.datasetName,
      mode,
      certificatePem: cert,
    });
    assert.equal(result.json.expiresAt, now + 600000);
    return decoded.code as string;
  }
  async function pair(code: string, deviceName = 'Synthetic phone') {
    return call('/api/v1/pair', 'POST', { code, deviceName });
  }
  async function sync(token: string, body: unknown) {
    return call('/api/v1/sync', 'POST', body, token);
  }
  async function stop() {
    await new Promise<void>((resolve, reject) =>
      receiver.server.close((err) => (err ? reject(err) : resolve())),
    );
    receiver.close();
  }
  async function restart() {
    await stop();
    receiver = openReceiver(options);
    await new Promise<void>((resolve) => receiver.server.listen(0, '127.0.0.1', resolve));
    origin = `https://127.0.0.1:${(receiver.server.address() as AddressInfo).port}`;
  }
  async function close() {
    await stop();
    rmSync(directory, { recursive: true, force: true });
  }
  return {
    call,
    login,
    admin,
    dataset,
    code,
    pair,
    sync,
    close,
    restart,
    tick: (ms = 1000) => {
      now += ms;
    },
    dbPath,
  };
}

test('HTTPS full, incremental and directory updates are atomic, with stable retries and complete history', async () => {
  const s = await setup();
  try {
    await s.login();
    const id = await s.dataset('Synthetic A');
    assert.equal((await s.admin(`/${id}/current`)).status, 404);
    assert.equal((await s.call('/management.test.mjs')).status, 404);
    const paired = await s.pair(await s.code(id));
    assert.equal(paired.status, 200);
    const token = paired.json.token as string;
    assert.deepEqual(await s.call('/api/v1/sync', 'GET', undefined, token).then((r) => r.json), {
      revision: 0,
      requiresFull: true,
      lastSuccessAt: null,
    });
    assert.equal((await s.sync(token, delta('before-full', 0))).status, 409);
    const first = full('first', 0, [cycle('2026-01-01')]);
    assert.deepEqual((await s.sync(token, first)).json, {
      revision: 1,
      changed: true,
      lastSuccessAt: at,
    });
    assert.deepEqual((await s.admin(`/${id}/history`)).json, { versions: [] });
    s.tick();
    const edit = {
      ...cycle('2026-01-01'),
      sleepMetrics: { score: 95, reportedTotalMs: 28800000, note: 'synthetic edit' },
    };
    // Simulate a lost acknowledgement by discarding the first response.
    const second = delta('second', 1, [edit, cycle('2026-01-02', 1)]);
    await s.sync(token, second);
    await s.restart();
    await s.login();
    s.tick();
    assert.deepEqual((await s.sync(token, second)).json, {
      revision: 2,
      changed: true,
      lastSuccessAt: at + 1000,
    });
    assert.equal((await s.sync(token, delta('stale', 1, [], ['2026-01-01']))).status, 409);
    const invalid = await s.sync(token, {
      ...delta('invalid', 2, [], ['2026-01-02']),
      categories: [],
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual((await s.call('/api/v1/sync', 'GET', undefined, token)).json, {
      revision: 2,
      requiresFull: false,
      lastSuccessAt: at + 1000,
    });
    const beforeDeletion = await s.admin(`/${id}/current`);
    assert.deepEqual(
      (beforeDeletion.json.cycles as Cycle[]).map((c) => c.id),
      ['2026-01-02', '2026-01-01'],
    );
    const restored = readRestoreBackup(beforeDeletion.json, () => at + 1000);
    assert.notEqual(restored.complete, true);
    assert.deepEqual(
      restored.cycles.map((c) => c.id),
      ['2026-01-02', '2026-01-01'],
    );
    assert.equal((await s.sync(token, delta('third', 2, [], ['2026-01-02']))).json.revision, 3);
    const changedCatalog = catalog.map((c) => (c.id === 'work' ? { ...c, name: 'Work edit' } : c));
    const directoryChange = await s.sync(token, {
      ...delta('directory', 3),
      categories: changedCatalog,
    });
    assert.equal(directoryChange.status, 200, JSON.stringify(directoryChange.json));
    assert.equal(directoryChange.json.revision, 4);
    s.tick();
    assert.deepEqual(
      (await s.sync(token, delta('refresh', 4, [{ ...edit, updatedAtMs: at + 3000 }]))).json,
      { revision: 4, changed: false, lastSuccessAt: at + 3000 },
    );
    assert.deepEqual((await s.sync(token, delta('empty', 4))).json, {
      revision: 4,
      changed: false,
      lastSuccessAt: at + 3000,
    });
    const current = await s.admin(`/${id}/current?download=1`);
    assert.match(current.headers['content-disposition'] as string, /attachment/);
    assert.equal(current.json.schemaVersion, 4);
    assert.equal(current.json.exportScope, 'history');
    assert.deepEqual(current.json.settings, { categories: changedCatalog });
    assert.deepEqual(
      (current.json.cycles as Cycle[]).map((c) => c.id),
      ['2026-01-01'],
    );
    const previous = await s.admin(`/${id}/history/1`);
    assert.equal((previous.json.cycles as Cycle[])[0].sleepMetrics.score, 85);
    assert.equal((previous.json.cycles as Cycle[])[0].screenshotPath, null);
    assert.equal(readRestoreBackup(previous.json).cycles[0].sleepMetrics.score, 85);
    let revision = 4;
    for (let i = 0; i < 5; i++) {
      s.tick();
      const response = await s.sync(
        token,
        delta(`later-${i}`, revision, [
          { ...edit, sleepMetrics: { ...edit.sleepMetrics, score: 70 + i } },
        ]),
      );
      assert.equal(response.status, 200);
      revision++;
    }
    assert.deepEqual(
      ((await s.admin(`/${id}/history`)).json.versions as { revision: number }[]).map(
        (v) => v.revision,
      ),
      [8, 7, 6, 5, 4],
    );
    assert.equal((await s.admin(`/${id}`, 'PATCH', { historyLimit: 2 })).status, 200);
    assert.deepEqual(
      ((await s.admin(`/${id}/history`)).json.versions as { revision: number }[]).map(
        (v) => v.revision,
      ),
      [8, 7],
    );
    assert.equal((await s.admin(`/${id}/history/6`)).status, 404);
  } finally {
    await s.close();
  }
});

test('writer transfer, expiry, revoke, distinct datasets and browser session boundaries', async () => {
  const s = await setup();
  try {
    assert.equal((await s.admin('')).status, 401);
    await s.login();
    assert.equal(
      (
        await s.call('/admin/api/datasets', 'POST', { name: 'Synthetic' }, undefined, true, {
          sendOrigin: false,
        })
      ).status,
      403,
    );
    const a = await s.dataset('Synthetic A');
    const b = await s.dataset('Synthetic B');
    const code = await s.code(a);
    const first = await s.pair(code);
    assert.equal(first.status, 200);
    assert.equal((await s.pair(code)).status, 400);
    const token = first.json.token as string;
    assert.equal((await s.sync(token, full('initial', 0, [cycle('2026-01-01')]))).status, 200);
    assert.equal((await s.admin(`/${a}/pair`, 'POST', { mode: 'new' })).status, 409);
    const bToken = (await s.pair(await s.code(b))).json.token as string;
    assert.equal((await s.sync(bToken, full('initial', 0, []))).status, 200);
    assert.equal((await s.call('/admin/api/datasets', 'GET', undefined, token)).status, 401);
    assert.equal((await s.call('/api/v1/sync', 'GET', undefined, undefined, true)).status, 401);
    const expired = await s.code(a, 'transfer');
    s.tick(600000);
    assert.equal((await s.pair(expired)).status, 400);
    assert.equal((await s.call('/api/v1/sync', 'GET', undefined, token)).status, 200);
    const transfer = await s.code(a, 'transfer');
    const next = await s.pair(transfer, 'Synthetic replacement');
    assert.equal(next.status, 200);
    assert.equal(next.json.revision, 1);
    assert.equal(next.json.requiresFull, true);
    const nextToken = next.json.token as string;
    assert.equal((await s.sync(token, delta('late', 1))).status, 401);
    assert.equal((await s.sync(nextToken, delta('not-full', 1))).status, 409);
    assert.equal((await s.sync(nextToken, full('replacement', 1, []))).json.revision, 2);
    assert.equal(((await s.admin(`/${a}/history/1`)).json.cycles as Cycle[]).length, 1);
    assert.equal(((await s.admin(`/${b}/current`)).json.cycles as Cycle[]).length, 0);
    const pending = await s.code(a, 'transfer');
    assert.equal((await s.admin(`/${a}/revoke`, 'POST')).status, 200);
    assert.equal((await s.pair(pending)).status, 400);
    assert.equal((await s.call('/api/v1/sync', 'GET', undefined, nextToken)).status, 401);
    assert.equal((await s.call('/api/v1/unpair', 'POST', undefined, bToken)).status, 200);
    assert.equal((await s.call('/api/v1/sync', 'GET', undefined, bToken)).status, 401);
    assert.equal((await s.admin(`/${b}/current`)).status, 200);
    assert.equal((await s.admin(`/${b}`, 'DELETE')).status, 200);
    assert.equal((await s.admin(`/${b}/current`)).status, 404);
    assert.equal((await s.call('/admin/logout', 'POST', undefined, undefined, true)).status, 200);
    assert.equal((await s.admin('')).status, 401);
  } finally {
    await s.close();
  }
});
