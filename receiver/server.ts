import express from 'express';
import { randomBytes, randomUUID, createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import { createServer, type ServerOptions } from 'node:https';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Repository, HttpError, type SyncRequest } from './repository';

const SESSION_COOKIE = '__Host-waketime-admin';
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 60 * 1000;
const MAX_LOGIN_FAILURES = 5;
const MAX_SESSIONS = 32;
const secret = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export interface ReceiverOptions extends ServerOptions {
  databasePath: string;
  password: string;
  origin: string;
  certificatePem?: string;
  now?: () => number;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new HttpError(400, 'Invalid request');
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new HttpError(400, 'Invalid request');
  return value;
}
function exact(body: Record<string, unknown>, keys: string[]) {
  if (Object.keys(body).some((k) => !keys.includes(k))) throw new HttpError(400, 'Invalid request');
}
function syncRequest(value: unknown): SyncRequest {
  const body = object(value);
  exact(body, [
    'requestId',
    'baseRevision',
    'full',
    'upserts',
    'deletedIds',
    'categories',
    'unknownIntervals',
    'dayResolutions',
  ]);
  const { baseRevision, full, upserts, deletedIds } = body;
  if (
    typeof baseRevision !== 'number' ||
    !Number.isSafeInteger(baseRevision) ||
    baseRevision < 0 ||
    typeof full !== 'boolean' ||
    !Array.isArray(upserts) ||
    !Array.isArray(deletedIds)
  )
    throw new HttpError(400, 'Invalid request');
  const ids = new Set<string>();
  for (const cycle of upserts) {
    const id = text(object(cycle).id, 1024);
    if (ids.has(id)) throw new HttpError(400, 'Invalid request');
    ids.add(id);
  }
  for (const raw of deletedIds) {
    const id = text(raw, 1024);
    if (ids.has(id)) throw new HttpError(400, 'Invalid request');
    ids.add(id);
  }
  if (
    full &&
    (deletedIds.length > 0 ||
      !Array.isArray(body.categories) ||
      !Array.isArray(body.unknownIntervals) ||
      !Array.isArray(body.dayResolutions))
  )
    throw new HttpError(400, 'Invalid full snapshot');
  for (const k of ['categories', 'unknownIntervals', 'dayResolutions']) {
    if (k in body && !Array.isArray(body[k])) throw new HttpError(400, 'Invalid request');
  }
  return {
    ...body,
    requestId: text(body.requestId),
    baseRevision,
    full,
    upserts,
    deletedIds,
  } as SyncRequest;
}

export function openReceiver(options: ReceiverOptions) {
  const {
    databasePath,
    password,
    origin: advertisedOrigin,
    certificatePem,
    now = Date.now,
    ...tlsOptions
  } = options;
  const url = new URL(advertisedOrigin);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Configure an HTTPS origin without a path');
  if (!password.trim() || password.length > 1024) throw new Error('Configure an admin password');
  const salt = randomBytes(16);
  const passwordHash = scryptSync(password, salt, 64);
  const sessions = new Map<string, number>();
  let failures = 0;
  let windowStart = now();
  const database = new DatabaseSync(databasePath);
  const repo = new Repository(database);
  const app = express();
  const server = createServer({ minVersion: 'TLSv1.2', ...tlsOptions }, app);
  const origin = () =>
    url.port === '0'
      ? `https://${url.hostname}:${(server.address() as AddressInfo).port}`
      : url.origin;
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    next();
  });
  app.use(express.json({ limit: '32mb' }));

  const sameOrigin: express.RequestHandler = (req, _res, next) => {
    if (req.get('origin') !== origin()) throw new HttpError(403, 'Origin not allowed');
    next();
  };
  function sessionKey(req: express.Request) {
    const value = req
      .get('cookie')
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1);
    return value ? digest(value) : '';
  }
  const authenticated: express.RequestHandler = (req, _res, next) => {
    const key = sessionKey(req);
    if ((sessions.get(key) ?? 0) <= now()) {
      sessions.delete(key);
      throw new HttpError(401, 'Admin login required');
    }
    next();
  };
  const cookieOptions = { httpOnly: true, secure: true, sameSite: 'strict' as const, path: '/' };
  app.post('/admin/login', sameOrigin, (req, res) => {
    const time = now();
    if (time - windowStart >= LOGIN_WINDOW_MS) {
      windowStart = time;
      failures = 0;
    }
    if (failures >= MAX_LOGIN_FAILURES) throw new HttpError(429, 'Login temporarily limited');
    const body = object(req.body);
    exact(body, ['password']);
    const supplied = text(body.password, 1024);
    if (!timingSafeEqual(scryptSync(supplied, salt, 64), passwordHash)) {
      failures++;
      throw new HttpError(401, 'Incorrect password');
    }
    failures = 0;
    for (const [key, expires] of sessions) if (expires <= time) sessions.delete(key);
    sessions.delete(sessionKey(req));
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
    const token = secret();
    sessions.set(digest(token), time + SESSION_MS);
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS }).json({});
  });
  app.post('/admin/logout', sameOrigin, authenticated, (req, res) => {
    sessions.delete(sessionKey(req));
    res.clearCookie(SESSION_COOKIE, cookieOptions).json({});
  });
  app.use('/admin/api', authenticated, (req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) return sameOrigin(req, res, next);
    next();
  });
  app.get('/admin/api/datasets', (_req, res) => res.json({ datasets: repo.list() }));
  app.post('/admin/api/datasets', (req, res) => {
    const body = object(req.body);
    exact(body, ['name']);
    const id = randomUUID();
    repo.create(id, text(body.name).trim());
    res.json({ id });
  });
  const base = '/admin/api/datasets/:id';
  app.patch(base, (req, res) => {
    const body = object(req.body);
    exact(body, ['historyLimit']);
    const limit = body.historyLimit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0 || limit > 100)
      throw new HttpError(400, 'Invalid history limit');
    repo.setHistoryLimit(req.params.id, limit);
    res.json({});
  });
  app.delete(base, (req, res) => {
    repo.delete(req.params.id);
    res.json({});
  });
  app.post(`${base}/pair`, (req, res) => {
    const body = object(req.body);
    exact(body, ['mode']);
    const mode = body.mode;
    if (mode !== 'new' && mode !== 'transfer') throw new HttpError(400, 'Invalid pairing mode');
    const code = secret();
    const expiresAt = now() + 600000;
    const datasetName = repo.issueCode(req.params.id, mode, digest(code), expiresAt);
    const pairingCode = Buffer.from(
      JSON.stringify({
        version: 1,
        url: origin(),
        code,
        datasetId: req.params.id,
        datasetName,
        mode,
        ...(certificatePem ? { certificatePem } : {}),
      }),
      'utf8',
    ).toString('base64url');
    res.json({ pairingCode, expiresAt });
  });
  app.post(`${base}/revoke`, (req, res) => {
    repo.revoke(req.params.id);
    res.json({});
  });
  function sendSnapshot(
    req: express.Request,
    res: express.Response,
    json: string,
    revision?: number,
  ) {
    if (req.query.download === '1')
      res.attachment(
        `waketime-${revision === undefined ? 'current' : `revision-${revision}`}.json`,
      );
    res.type('application/json').send(json);
  }
  app.get(`${base}/current`, (req, res) => sendSnapshot(req, res, repo.current(req.params.id)));
  app.get(`${base}/history`, (req, res) => res.json({ versions: repo.history(req.params.id) }));
  app.get(`${base}/history/:revision`, (req, res) => {
    const revision = Number(req.params.revision);
    if (!Number.isSafeInteger(revision) || revision < 1)
      throw new HttpError(404, 'Version not found');
    sendSnapshot(req, res, repo.previous(req.params.id, revision), revision);
  });
  function bearer(req: express.Request) {
    const token = req.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
    if (!token) throw new HttpError(401, 'Device authorization required');
    return digest(token);
  }
  app.post('/api/v1/pair', (req, res) => {
    const body = object(req.body);
    exact(body, ['code', 'deviceName']);
    const code = text(body.code);
    const deviceName = text(body.deviceName).trim();
    const token = secret();
    const receipt = repo.pair(digest(code), randomUUID(), deviceName, digest(token), now());
    res.json({ ...receipt, token });
  });
  app.get('/api/v1/sync', (req, res) => res.json(repo.status(bearer(req))));
  app.post('/api/v1/sync', (req, res) =>
    res.json(repo.sync(bearer(req), syncRequest(req.body), now())),
  );
  app.post('/api/v1/unpair', (req, res) => {
    repo.unpair(bearer(req));
    res.json({});
  });
  app.use(['/api', '/admin/api'], (_req, _res, next) => next(new HttpError(404, 'Not found')));
  const publicPath = fileURLToPath(new URL('./public/', import.meta.url));
  app.get(['/', '/index.html', '/app.js', '/styles.css'], (req, res) => {
    const name = req.path === '/' ? 'index.html' : req.path.slice(1);
    res.sendFile(name, { root: publicPath });
  });
  app.use((_req, _res, next) => next(new HttpError(404, 'Not found')));
  const onError: express.ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    const status = error?.status;
    if (status === 400 || status === 413 || status === 415) {
      res.status(status).json({ error: 'Invalid request body' });
      return;
    }
    res.status(500).json({ error: 'Receiver operation failed' });
  };
  app.use(onError);
  return { server, close: () => database.close() };
}
