import { canonicalJson, cycleContent, validateMirror, type Mirror } from '../application/index';

export interface PairCode {
  version: 1;
  url: string;
  code: string;
  datasetId: string;
  datasetName: string;
  mode: 'new' | 'transfer';
  certificatePem?: string;
}

type Connection = Pick<PairCode, 'url' | 'certificatePem'>;
type Pairing = Connection & { datasetId: string; datasetName: string; token: string };
type Upload = {
  requestId: string;
  baseRevision: number;
  full: boolean;
  upserts: Mirror['cycles'];
  deletedIds: string[];
  categories?: Mirror['categories'];
  unknownIntervals?: Mirror['unknownIntervals'];
  dayResolutions?: Mirror['dayResolutions'];
};
export type WireRequest = Connection & {
  path: 'pair' | 'sync' | 'unpair';
  token?: string;
  body?: Upload | { code: string; deviceName: string } | Record<string, never>;
};
export interface SyncPort {
  load(): Promise<string | null>;
  save(text: string): Promise<void>;
  request(request: WireRequest): Promise<{ status: number; body: unknown }>;
}
interface DurableState {
  pairing: Pairing | null;
  paused: boolean;
  unpairing: boolean;
  blocked: boolean;
  revision: number;
  lastSuccessAt: number | null;
  confirmed: Mirror | null;
  pending: { body: Upload; mirror: Mirror } | null;
}
export interface SyncStatus {
  ready: boolean;
  dataset: { id: string; name: string; url: string } | null;
  paused: boolean;
  busy: boolean;
  unpairing: boolean;
  blocked: boolean;
  pending: boolean;
  emptyConfirmationRequired: boolean;
  revision: number;
  lastSuccessAt: number | null;
  error: string | null;
}
const emptyState = (): DurableState => ({
  pairing: null,
  paused: false,
  unpairing: false,
  blocked: false,
  revision: 0,
  lastSuccessAt: null,
  confirmed: null,
  pending: null,
});
const asRecord = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('响应或配对内容无效');
  return v as Record<string, unknown>;
};
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const revisionNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
function httpsOrigin(v: unknown): string {
  if (typeof v !== 'string' || !/^https:\/\//i.test(v)) throw new Error('接收端必须使用 HTTPS');
  const u = new URL(v);
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.pathname !== '/' ||
    u.search ||
    u.hash ||
    /[?#\\\s]/.test(v)
  )
    throw new Error('接收端必须是 HTTPS 地址，不含路径、用户名或参数');
  return u.origin;
}
export function parsePairCode(code: string): PairCode {
  try {
    const text = code.trim();
    if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length > 100_000) throw new Error();
    const bytes = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
      c.charCodeAt(0),
    );
    const data = asRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    if (
      data.version !== 1 ||
      !nonempty(data.code) ||
      !nonempty(data.datasetId) ||
      !nonempty(data.datasetName) ||
      (data.mode !== 'new' && data.mode !== 'transfer') ||
      (data.certificatePem !== undefined && !nonempty(data.certificatePem))
    )
      throw new Error();
    return {
      version: 1,
      url: httpsOrigin(data.url),
      code: data.code,
      datasetId: data.datasetId,
      datasetName: data.datasetName,
      mode: data.mode,
      ...(data.certificatePem === undefined ? {} : { certificatePem: data.certificatePem }),
    };
  } catch {
    throw new Error('配对码无效（需要有效的 HTTPS 接收端地址）');
  }
}

function diff(
  mirror: Mirror,
  previous: Mirror | null,
  baseRevision: number,
  requestId: string,
): Upload | null {
  const full = previous === null;
  const old = new Map(previous?.cycles.map((c) => [c.id, cycleContent(c)]));
  const next = new Set(mirror.cycles.map((c) => c.id));
  const upserts = mirror.cycles.filter((c) => old.get(c.id) !== cycleContent(c));
  const deletedIds = [...old.keys()].filter((id) => !next.has(id));
  const body: Upload = { requestId, baseRevision, full, upserts, deletedIds };
  for (const key of ['categories', 'unknownIntervals', 'dayResolutions'] as const) {
    if (!previous || canonicalJson(mirror[key]) !== canonicalJson(previous[key])) {
      // The three independent fields have different array element types.
      Object.assign(body, { [key]: mirror[key] });
    }
  }
  return full ||
    upserts.length ||
    deletedIds.length ||
    body.categories ||
    body.unknownIntervals ||
    body.dayResolutions
    ? body
    : null;
}

class SyncHttpError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401 || status === 403
        ? '配对授权已撤销，请解除配对后重新配对'
        : status === 409
          ? '接收端版本不一致，请在管理端核对并重新配对'
          : `接收端请求失败（HTTP ${status}）`,
    );
  }
}
const requireSuccess = (r: { status: number; body: unknown }) => {
  if (r.status < 200 || r.status >= 300) throw new SyncHttpError(r.status);
  return r.body;
};

/** Synchronization changes only the separate durable queue, never business records. */
export function createSyncCoordinator({
  port,
  readSnapshot,
  requestId,
}: {
  port: SyncPort;
  readSnapshot: () => Promise<Mirror>;
  requestId: () => string;
}) {
  let state = emptyState();
  let status: SyncStatus = {
    ready: false,
    dataset: null,
    paused: false,
    busy: false,
    unpairing: false,
    blocked: false,
    pending: false,
    emptyConfirmationRequired: false,
    revision: 0,
    lastSuccessAt: null,
    error: null,
  };
  let dirty = false;
  let generation = 0;
  let queue = Promise.resolve();
  let initialization: Promise<void> | undefined;
  let flight: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const getSnapshot = () => status;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const publish = (patch: Partial<SyncStatus> = {}) => {
    status = {
      ...status,
      dataset: state.pairing
        ? { id: state.pairing.datasetId, name: state.pairing.datasetName, url: state.pairing.url }
        : null,
      paused: state.paused,
      unpairing: state.unpairing,
      blocked: state.blocked,
      pending:
        state.pairing !== null && (dirty || state.pending !== null || state.confirmed === null),
      revision: state.revision,
      lastSuccessAt: state.lastSuccessAt,
      ...patch,
    };
    listeners.forEach((fn) => fn());
  };
  const persist = async (next: DurableState) => {
    await port.save(JSON.stringify(next));
    state = next;
    publish();
  };
  const serial = <T>(action: () => Promise<T>): Promise<T> => {
    const result = queue.then(action);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const requireReady = () => {
    if (!status.ready) throw new Error('同步状态未能安全读取');
  };
  const markDirty = () => {
    generation++;
    dirty = true;
    if (state.pairing) publish();
  };
  const initialize = () =>
    (initialization ??= serial(async () => {
      try {
        const text = await port.load();
        if (text !== null) {
          const restored = JSON.parse(text) as DurableState;
          // Storage is authenticated by the platform; never treat unreadable state as unpaired.
          if (
            !restored ||
            !revisionNumber(restored.revision) ||
            typeof restored.paused !== 'boolean' ||
            typeof restored.unpairing !== 'boolean' ||
            typeof restored.blocked !== 'boolean'
          )
            throw new Error();
          if (restored.pairing) {
            httpsOrigin(restored.pairing.url);
            if (
              !nonempty(restored.pairing.token) ||
              !nonempty(restored.pairing.datasetId) ||
              !nonempty(restored.pairing.datasetName)
            )
              throw new Error();
            if (restored.confirmed) validateMirror(restored.confirmed);
            if (restored.pending) validateMirror(restored.pending.mirror);
          }
          state = restored;
          dirty = !!state.pairing;
        }
        publish({ ready: true, error: null });
      } catch {
        publish({ error: '同步状态读取失败，请勿重新配对或覆盖数据' });
      }
    }));
  const pair = (input: PairCode, deviceName: string, confirmed: boolean) =>
    serial(async () => {
      requireReady();
      if (!confirmed) throw new Error('请先确认接收端、数据范围及写权转移');
      if (state.pairing) throw new Error('请先解除现有配对');
      if (!nonempty(deviceName)) throw new Error('请输入设备名称');
      const connection: Connection = {
        url: httpsOrigin(input.url),
        certificatePem: input.certificatePem,
      };
      publish({ busy: true, error: null });
      try {
        // Pairing (especially transfer) changes receiver authority. Refuse before
        // consuming the one-time code if local recovery/capture is not safe.
        validateMirror(await readSnapshot());
        const data = asRecord(
          requireSuccess(
            await port.request({
              ...connection,
              path: 'pair',
              body: { code: input.code, deviceName: deviceName.trim() },
            }),
          ),
        );
        if (
          data.datasetId !== input.datasetId ||
          data.datasetName !== input.datasetName ||
          !nonempty(data.token) ||
          !revisionNumber(data.revision) ||
          data.requiresFull !== true
        )
          throw new Error();
        await persist({
          ...emptyState(),
          pairing: {
            ...connection,
            datasetId: input.datasetId,
            datasetName: input.datasetName,
            token: data.token,
          },
          revision: data.revision,
        });
        markDirty();
      } catch (e) {
        const message =
          e instanceof SyncHttpError
            ? e.message
            : '配对未确认成功；请检查 HTTPS 连接和管理端授权状态，再申请新配对码';
        publish({ error: message });
        throw new Error(message, { cause: e });
      } finally {
        publish({ busy: false });
      }
    });
  const pause = () =>
    serial(async () => {
      requireReady();
      if (state.pairing) await persist({ ...state, paused: true });
    });
  const resume = () =>
    serial(async () => {
      requireReady();
      if (state.pairing && !state.unpairing && !state.blocked) {
        await persist({ ...state, paused: false });
        markDirty();
      }
    });
  const finishUnpair = async () => {
    if (!state.pairing) return;
    const result = await port.request({ ...state.pairing, path: 'unpair', body: {} });
    if (result.status !== 401 && result.status !== 403) requireSuccess(result);
    await persist(emptyState());
    dirty = false;
    publish({ error: null });
  };
  const unpair = () =>
    serial(async () => {
      requireReady();
      if (!state.pairing) return;
      publish({ busy: true, error: null });
      try {
        await persist({ ...state, unpairing: true, paused: true });
        await finishUnpair();
      } catch {
        publish({ error: '解除配对尚未确认，将在连接恢复后重试；期间停止上传' });
      } finally {
        publish({ busy: false });
      }
    });
  const sendPending = async () => {
    const pending = state.pending;
    if (!pending || !state.pairing) return;
    const data = asRecord(
      requireSuccess(await port.request({ ...state.pairing, path: 'sync', body: pending.body })),
    );
    if (
      !revisionNumber(data.revision) ||
      typeof data.changed !== 'boolean' ||
      data.revision !== pending.body.baseRevision + (data.changed ? 1 : 0) ||
      !revisionNumber(data.lastSuccessAt)
    )
      throw new Error('接收回执无效');
    await persist({
      ...state,
      confirmed: pending.mirror,
      pending: null,
      revision: data.revision,
      lastSuccessAt: data.lastSuccessAt,
    });
  };
  const syncNow = (confirmEmpty = false): Promise<void> => {
    if (flight) return flight;
    const run = serial(async () => {
      if (!status.ready || !state.pairing) return;
      if (state.unpairing) {
        publish({ busy: true });
        try {
          await finishUnpair();
        } catch {
          publish({ error: '解除配对尚未确认，将在连接恢复后重试' });
        } finally {
          publish({ busy: false });
        }
        return;
      }
      if (state.paused || state.blocked) return;
      publish({ busy: true, error: null });
      try {
        // Even a replay waits for a safe local read; capture again after the ack.
        let mirror = validateMirror(await readSnapshot());
        if (state.pending) {
          await sendPending();
          mirror = validateMirror(await readSnapshot());
        }
        const capturedGeneration = generation;
        if (!confirmEmpty && state.confirmed?.cycles.length && !mirror.cycles.length) {
          dirty = true;
          publish({
            emptyConfirmationRequired: true,
            error: '本机记录为空，请确认是否同步全部删除',
          });
          return;
        }
        publish({ emptyConfirmationRequired: false });
        const body = diff(mirror, state.confirmed, state.revision, requestId());
        if (body) {
          await persist({ ...state, pending: { body, mirror } });
          await sendPending();
        } else if (state.pairing) {
          const remote = asRecord(
            requireSuccess(await port.request({ ...state.pairing, path: 'sync' })),
          );
          if (remote.revision !== state.revision || remote.requiresFull !== false)
            throw new SyncHttpError(409);
          if (remote.lastSuccessAt !== null && !revisionNumber(remote.lastSuccessAt))
            throw new Error('接收端状态无效');
          if (remote.lastSuccessAt !== state.lastSuccessAt)
            await persist({ ...state, lastSuccessAt: remote.lastSuccessAt });
        }
        dirty = generation !== capturedGeneration;
      } catch (e) {
        dirty = true;
        if (e instanceof SyncHttpError && [401, 403, 409].includes(e.status)) {
          try {
            await persist({ ...state, blocked: true });
          } catch {
            /* Keep prior durable pending; do not claim acknowledgement. */
          }
        }
        publish({
          error:
            e instanceof SyncHttpError
              ? e.message
              : '同步未确认：请检查本地记录状态、HTTPS 证书或网络连接，待传记录保留',
        });
      } finally {
        publish({ busy: false });
      }
    });
    flight = run.finally(() => {
      flight = undefined;
    });
    return flight;
  };
  return { getSnapshot, subscribe, initialize, pair, pause, resume, unpair, markDirty, syncNow };
}
export type SyncCoordinator = ReturnType<typeof createSyncCoordinator>;
