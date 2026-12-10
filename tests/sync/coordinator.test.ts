import { describe, expect, it } from 'vitest';
import { parseDataText, projectMirror, type Mirror } from '../../src/application/index';
import fixture from '../fixtures/schema-3.json';
import {
  createSyncCoordinator,
  parsePairCode,
  type SyncPort,
  type WireRequest,
} from '../../src/sync/index';

const initial = projectMirror(parseDataText(JSON.stringify(fixture))!);
const code = {
  version: 1,
  url: 'https://receiver.test:8443',
  code: 'synthetic-once',
  datasetId: 'd',
  datasetName: '测试集',
  mode: 'new',
};
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function harness() {
  let persisted: string | null = null;
  const mirror = structuredClone(initial);
  let revision = 0;
  let lost = false;
  let revoked = false;
  let offline = false;
  let onUpload: (() => void) | undefined;
  let last: WireRequest | undefined;
  const sent: WireRequest[] = [];
  const port: SyncPort = {
    load: async () => persisted,
    save: async (text) => {
      persisted = text;
    },
    request: async (request) => {
      sent.push(structuredClone(request));
      if (offline) throw new Error('offline');
      if (request.path === 'pair')
        return {
          status: 200,
          body: {
            datasetId: 'd',
            datasetName: '测试集',
            token: 'synthetic-token',
            revision,
            requiresFull: true,
          },
        };
      if (revoked) return { status: 401, body: { error: 'revoked' } };
      if (request.path === 'unpair') {
        revoked = true;
        return { status: 200, body: {} };
      }
      if (request.body === undefined)
        return { status: 200, body: { revision, requiresFull: false, lastSuccessAt: 123 } };
      onUpload?.();
      onUpload = undefined;
      if (JSON.stringify(last?.body) !== JSON.stringify(request.body)) {
        revision++;
        last = request;
      }
      if (lost) {
        lost = false;
        throw new Error('lost reply');
      }
      return { status: 200, body: { revision, changed: true, lastSuccessAt: 123 } };
    },
  };
  let serial = 0;
  let readFails = false;
  const make = () =>
    createSyncCoordinator({
      port,
      readSnapshot: async () => {
        if (readFails) throw new Error('unsafe local capture');
        return structuredClone(mirror);
      },
      requestId: () => `request-${++serial}`,
    });
  const pair = async (c = make()) => {
    await c.initialize();
    await c.pair(parsePairCode(encode(code)), '测试手机', true);
    return c;
  };
  return {
    make,
    pair,
    sent,
    change: (edit: (m: Mirror) => void) => {
      edit(mirror);
    },
    loseReply: () => {
      lost = true;
    },
    setOffline: (value: boolean) => {
      offline = value;
    },
    onUpload: (action: () => void) => {
      onUpload = action;
    },
    revoke: () => {
      revoked = true;
    },
    failRead: () => {
      readFails = true;
    },
    allowRead: () => {
      readFails = false;
    },
  };
}
const uploads = (sent: WireRequest[]) =>
  sent.filter((r) => r.path === 'sync' && r.body !== undefined).map((r) => r.body);

describe('phone mirror coordinator', () => {
  it('sends a full first snapshot, then only changed cycles, removed IDs and changed catalogs', async () => {
    const h = harness();
    const c = await h.pair();
    await c.syncNow();
    expect(uploads(h.sent)[0]).toMatchObject({
      full: true,
      baseRevision: 0,
      upserts: initial.cycles,
      deletedIds: [],
      categories: initial.categories,
      unknownIntervals: initial.unknownIntervals,
      dayResolutions: initial.dayResolutions,
    });
    h.change((m) => {
      m.cycles[0].updatedAtMs++;
    });
    await c.syncNow();
    expect(uploads(h.sent)).toHaveLength(1);
    const removed = initial.cycles[1].id;
    h.change((m) => {
      m.cycles[0].sleepMetrics.note = '校正';
      m.cycles.splice(1, 1);
      m.categories[0].name = '新名称';
    });
    await c.syncNow();
    expect(uploads(h.sent)[1]).toMatchObject({
      full: false,
      baseRevision: 1,
      deletedIds: [removed],
      upserts: [{ id: initial.cycles[0].id, sleepMetrics: { note: '校正' } }],
      categories: [{ ...initial.categories[0], name: '新名称' }, ...initial.categories.slice(1)],
    });
    expect(uploads(h.sent)[1]).not.toHaveProperty('dayResolutions');
  });
  it('replays the exact pending body after a lost response and restart before newer edits', async () => {
    const h = harness();
    const c = await h.pair();
    h.loseReply();
    await c.syncNow();
    expect(c.getSnapshot().pending).toBe(true);
    h.change((m) => {
      m.cycles[0].sleepMetrics.note = '后续编辑';
    });
    const restarted = h.make();
    await restarted.initialize();
    // The app's durable recovery gate rejects the read, independently of the previous pending request.
    h.failRead();
    await restarted.syncNow();
    expect(uploads(h.sent)).toHaveLength(1);
    expect(restarted.getSnapshot().pending).toBe(true);
    h.allowRead();
    await restarted.syncNow();
    const [first, retry, next] = uploads(h.sent);
    expect(retry).toEqual(first);
    expect(next).toMatchObject({
      baseRevision: 1,
      full: false,
      upserts: [{ id: initial.cycles[0].id, sleepMetrics: { note: '后续编辑' } }],
    });
    expect(restarted.getSnapshot()).toMatchObject({
      pending: false,
      revision: 2,
      lastSuccessAt: 123,
    });
  });
  it('requires explicit confirmation before transfer and rejects non-origin HTTPS pairing targets', async () => {
    const h = harness();
    const c = h.make();
    await c.initialize();
    await expect(
      c.pair(parsePairCode(encode({ ...code, mode: 'transfer' })), '手机', false),
    ).rejects.toThrow();
    expect(h.sent).toEqual([]);
    for (const url of [
      'http://receiver.test',
      'https://receiver.test/path',
      'https://u:p@receiver.test',
      'https://receiver.test?x=1',
    ]) {
      expect(() => parsePairCode(encode({ ...code, url }))).toThrow();
    }
  });
  it('persists pause and unpairs only with server confirmation, retaining data on the phone', async () => {
    const h = harness();
    const c = await h.pair();
    await c.pause();
    const restarted = h.make();
    await restarted.initialize();
    await restarted.syncNow();
    expect(uploads(h.sent)).toHaveLength(0);
    await restarted.resume();
    await restarted.syncNow();
    expect(uploads(h.sent)).toHaveLength(1);
    await restarted.unpair();
    expect(restarted.getSnapshot().dataset).toBeNull();
    expect(h.sent.at(-1)?.path).toBe('unpair');
  });
  it('does not upload failed local snapshots and reports revoked authorization', async () => {
    const h = harness();
    const c = await h.pair();
    h.failRead();
    await c.syncNow();
    expect(uploads(h.sent)).toHaveLength(0);
    expect(c.getSnapshot().error).toBeTruthy();
    h.revoke();
    await c.unpair();
    expect(c.getSnapshot().dataset).toBeNull();
  });
  it('retains edits made during a flight for the next revision', async () => {
    const h = harness();
    const c = await h.pair();
    h.onUpload(() => {
      h.change((m) => {
        m.cycles[0].sleepMetrics.note = '同步期间修改';
      });
      c.markDirty();
    });
    await c.syncNow();
    expect(c.getSnapshot().pending).toBe(true);
    await c.syncNow();
    expect(uploads(h.sent)[1]).toMatchObject({
      full: false,
      baseRevision: 1,
      upserts: [{ sleepMetrics: { note: '同步期间修改' } }],
    });
    expect(c.getSnapshot().pending).toBe(false);
  });
  it('persists offline unpair intent across restart and never uploads again', async () => {
    const h = harness();
    const c = await h.pair();
    h.setOffline(true);
    await c.unpair();
    expect(c.getSnapshot()).toMatchObject({ unpairing: true, paused: true });
    const restarted = h.make();
    await restarted.initialize();
    h.setOffline(false);
    await restarted.syncNow();
    expect(restarted.getSnapshot().dataset).toBeNull();
    expect(uploads(h.sent)).toHaveLength(0);
  });
  it('holds complete deletion for explicit confirmation', async () => {
    const h = harness();
    const c = await h.pair();
    await c.syncNow();
    h.change((m) => {
      m.cycles = [];
    });
    await c.syncNow();
    expect(uploads(h.sent)).toHaveLength(1);
    expect(c.getSnapshot().emptyConfirmationRequired).toBe(true);
    await c.syncNow(true);
    expect(uploads(h.sent)[1]).toMatchObject({
      deletedIds: initial.cycles.map((c) => c.id),
      upserts: [],
    });
  });
  it('checks authorization on a no-change foreground sync', async () => {
    const h = harness();
    const c = await h.pair();
    await c.syncNow();
    h.revoke();
    await c.syncNow();
    expect(c.getSnapshot().blocked).toBe(true);
    expect(uploads(h.sent)).toHaveLength(1);
  });
  it('shares a single flight across overlapping manual triggers', async () => {
    const h = harness();
    const c = await h.pair();
    await Promise.all([c.syncNow(), c.syncNow(), c.syncNow()]);
    expect(uploads(h.sent)).toHaveLength(1);
    expect(h.sent.filter((r) => r.path === 'sync')).toHaveLength(1);
  });
});
