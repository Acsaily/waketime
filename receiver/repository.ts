import type { DatabaseSync } from 'node:sqlite';
import {
  canonicalJson,
  cycleContent,
  serializeMirror,
  validateMirror,
  type Mirror,
} from '../src/application/syncProjection';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface SyncRequest {
  requestId: string;
  baseRevision: number;
  full: boolean;
  upserts: Mirror['cycles'];
  deletedIds: string[];
  categories?: Mirror['categories'];
  unknownIntervals?: Mirror['unknownIntervals'];
  dayResolutions?: Mirror['dayResolutions'];
}
interface Receipt {
  revision: number;
  changed: boolean;
  lastSuccessAt: number;
}
interface Dataset {
  id: string;
  name: string;
  revision: number;
  historyLimit: number;
  lastSuccessAt: number | null;
  mirror: string | null;
  committedAt: number | null;
  writerId: string | null;
  writerName: string | null;
  requiresFull: number;
  requestId: string | null;
  receipt: string | null;
}
interface StoredVersion {
  mirror: string;
  createdAt: number;
}

function content(mirror: Mirror): string {
  return canonicalJson({ ...mirror, cycles: mirror.cycles.map(cycleContent).sort() });
}

export class Repository {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS datasets (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
        historyLimit INTEGER NOT NULL DEFAULT 5, lastSuccessAt INTEGER,
        mirror TEXT, committedAt INTEGER, cycleCount INTEGER NOT NULL DEFAULT 0,
        writerId TEXT, writerName TEXT, tokenDigest TEXT UNIQUE,
        requiresFull INTEGER NOT NULL DEFAULT 1, requestId TEXT, receipt TEXT
      );
      CREATE TABLE IF NOT EXISTS pairing (
        datasetId TEXT PRIMARY KEY REFERENCES datasets(id) ON DELETE CASCADE,
        codeDigest TEXT NOT NULL UNIQUE, mode TEXT NOT NULL, expiresAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS history (
        datasetId TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, createdAt INTEGER NOT NULL, cycleCount INTEGER NOT NULL,
        mirror TEXT NOT NULL, PRIMARY KEY(datasetId, revision)
      );
    `);
  }
  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private dataset(id: string): Dataset {
    const row = this.db.prepare('SELECT * FROM datasets WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'Dataset not found');
    return row as unknown as Dataset;
  }
  private writer(tokenDigest: string): Dataset {
    const row = this.db.prepare('SELECT * FROM datasets WHERE tokenDigest = ?').get(tokenDigest);
    if (!row) throw new HttpError(401, 'Device authorization required');
    return row as unknown as Dataset;
  }
  list() {
    return this.db
      .prepare(
        'SELECT id, name, revision, cycleCount, lastSuccessAt, historyLimit, writerId, writerName, mirror IS NOT NULL AS hasMirror FROM datasets ORDER BY name, id',
      )
      .all()
      .map((row) => ({
        id: row.id,
        name: row.name,
        revision: row.revision,
        cycleCount: row.cycleCount,
        lastSuccessAt: row.lastSuccessAt,
        historyLimit: row.historyLimit,
        writer: row.writerId === null ? null : { id: row.writerId, name: row.writerName },
        hasMirror: Boolean(row.hasMirror),
      }));
  }
  create(id: string, name: string) {
    this.db.prepare('INSERT INTO datasets (id, name) VALUES (?, ?)').run(id, name);
  }
  delete(id: string) {
    this.transaction(() => {
      this.dataset(id);
      this.db.prepare('DELETE FROM datasets WHERE id = ?').run(id);
    });
  }
  private trimHistory(id: string, limit: number) {
    this.db
      .prepare(
        'DELETE FROM history WHERE datasetId = ? AND revision NOT IN (SELECT revision FROM history WHERE datasetId = ? ORDER BY revision DESC LIMIT ?)',
      )
      .run(id, id, limit);
  }
  setHistoryLimit(id: string, limit: number) {
    this.transaction(() => {
      this.dataset(id);
      this.db.prepare('UPDATE datasets SET historyLimit = ? WHERE id = ?').run(limit, id);
      this.trimHistory(id, limit);
    });
  }
  issueCode(id: string, mode: 'new' | 'transfer', codeDigest: string, expiresAt: number) {
    return this.transaction(() => {
      const dataset = this.dataset(id);
      if (mode === 'new' && (dataset.mirror !== null || dataset.writerId !== null))
        throw new HttpError(409, 'Transfer required');
      this.db
        .prepare(
          'INSERT INTO pairing(datasetId, codeDigest, mode, expiresAt) VALUES (?, ?, ?, ?) ON CONFLICT(datasetId) DO UPDATE SET codeDigest=excluded.codeDigest, mode=excluded.mode, expiresAt=excluded.expiresAt',
        )
        .run(id, codeDigest, mode, expiresAt);
      return dataset.name;
    });
  }
  pair(codeDigest: string, writerId: string, writerName: string, tokenDigest: string, now: number) {
    return this.transaction(() => {
      const code = this.db.prepare('SELECT * FROM pairing WHERE codeDigest = ?').get(codeDigest);
      if (!code || Number(code.expiresAt) <= now)
        throw new HttpError(400, 'Invalid or expired pairing code');
      const dataset = this.dataset(String(code.datasetId));
      if (code.mode === 'new' && (dataset.mirror !== null || dataset.writerId !== null))
        throw new HttpError(409, 'Transfer required');
      this.db.prepare('DELETE FROM pairing WHERE datasetId = ?').run(dataset.id);
      this.db
        .prepare(
          'UPDATE datasets SET writerId=?, writerName=?, tokenDigest=?, requiresFull=1, requestId=NULL, receipt=NULL WHERE id=?',
        )
        .run(writerId, writerName, tokenDigest, dataset.id);
      return {
        datasetId: dataset.id,
        datasetName: dataset.name,
        revision: dataset.revision,
        requiresFull: true,
      };
    });
  }
  private revokeWriter(id: string) {
    this.db
      .prepare(
        'UPDATE datasets SET writerId=NULL, writerName=NULL, tokenDigest=NULL, requiresFull=1, requestId=NULL, receipt=NULL WHERE id=?',
      )
      .run(id);
    this.db.prepare('DELETE FROM pairing WHERE datasetId = ?').run(id);
  }
  revoke(id: string) {
    this.transaction(() => {
      this.dataset(id);
      this.revokeWriter(id);
    });
  }
  unpair(tokenDigest: string) {
    this.transaction(() => this.revokeWriter(this.writer(tokenDigest).id));
  }
  status(tokenDigest: string) {
    const { revision, requiresFull, lastSuccessAt } = this.writer(tokenDigest);
    return { revision, requiresFull: Boolean(requiresFull), lastSuccessAt };
  }
  sync(tokenDigest: string, request: SyncRequest, now: number): Receipt {
    return this.transaction(() => {
      // Membership and the latest receipt are read under the same transaction
      // as the update: a previous writer cannot replay after transfer/revoke.
      const row = this.writer(tokenDigest);
      if (row.requestId === request.requestId && row.receipt !== null)
        return JSON.parse(row.receipt) as Receipt;
      if (request.baseRevision !== row.revision) throw new HttpError(409, 'Revision conflict');
      if (row.requiresFull && !request.full) throw new HttpError(409, 'Full snapshot required');
      const previous = row.mirror === null ? null : (JSON.parse(row.mirror) as Mirror);
      const cycles = new Map((request.full ? [] : (previous?.cycles ?? [])).map((c) => [c.id, c]));
      for (const id of request.deletedIds) cycles.delete(id);
      for (const cycle of request.upserts) cycles.set(cycle.id, cycle);
      let next: Mirror;
      try {
        next = validateMirror({
          schemaVersion: 4,
          cycles: [...cycles.values()],
          categories: request.categories ?? previous?.categories,
          unknownIntervals: request.unknownIntervals ?? previous?.unknownIntervals,
          dayResolutions: request.dayResolutions ?? previous?.dayResolutions,
        });
      } catch {
        throw new HttpError(400, 'Invalid business mirror');
      }
      next.cycles.sort(
        (a, b) => b.wakeAtMs - a.wakeAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
      const changed = previous === null || content(previous) !== content(next);
      const revision = row.revision + Number(changed);
      if (changed) {
        if (row.mirror !== null) {
          this.db
            .prepare(
              'INSERT INTO history (datasetId, revision, createdAt, cycleCount, mirror) VALUES (?, ?, ?, ?, ?)',
            )
            .run(row.id, row.revision, row.committedAt, previous!.cycles.length, row.mirror);
          this.trimHistory(row.id, row.historyLimit);
        }
        this.db
          .prepare(
            'UPDATE datasets SET revision=?, mirror=?, committedAt=?, cycleCount=? WHERE id=?',
          )
          .run(revision, JSON.stringify(next), now, next.cycles.length, row.id);
      }
      const receipt = { revision, changed, lastSuccessAt: now };
      this.db
        .prepare(
          'UPDATE datasets SET lastSuccessAt=?, requiresFull=0, requestId=?, receipt=? WHERE id=?',
        )
        .run(now, request.requestId, JSON.stringify(receipt), row.id);
      return receipt;
    });
  }
  current(id: string) {
    const row = this.dataset(id);
    if (row.mirror === null) throw new HttpError(404, 'Mirror not available');
    return serializeMirror(JSON.parse(row.mirror), row.committedAt!);
  }
  history(id: string) {
    this.dataset(id);
    return this.db
      .prepare(
        'SELECT revision, createdAt, cycleCount FROM history WHERE datasetId=? ORDER BY revision DESC',
      )
      .all(id);
  }
  previous(id: string, revision: number) {
    const row = this.db
      .prepare('SELECT mirror, createdAt FROM history WHERE datasetId=? AND revision=?')
      .get(id, revision) as unknown as StoredVersion | undefined;
    if (!row) throw new HttpError(404, 'Version not found');
    return serializeMirror(JSON.parse(row.mirror), row.createdAt);
  }
}
