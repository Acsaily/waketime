import { describe, expect, it } from 'vitest';
import {
  defaultData,
  type LiveState,
  type RecoveryOperation,
  type TimerPort,
} from '../../src/application/index';
import { commitRecovery, recoverPendingOperation } from '../../src/application/crossStoreRecovery';
import { createRecordStore, type RecordFileSystem } from '../../src/infrastructure/recordStore';
import { cycle, T } from '../fixtures';

function setup() {
  const files = new Map<string, string>();
  const before = defaultData();
  const candidate = { ...before, cycles: [cycle([])] };
  const idle: LiveState = {
    status: 'idle',
    cycleId: '',
    sessionId: '',
    sleepAtMs: 0,
    wakeAtMs: 0,
    targetAtMs: 0,
    sessionStartedAtMs: 0,
    segments: [],
    clockAnomaly: false,
    notificationsEnabled: true,
    revision: 1,
  };
  let state = idle;
  let failHistory = false;
  let failCleanup = false;
  let tearMarker = false;
  const fs: RecordFileSystem = {
    async read(path) {
      return files.get(path) ?? null;
    },
    async write(path, text) {
      if (failHistory && path === 'waketime/data.json') throw new Error('disk failure');
      if (tearMarker && path.includes('recovery-') && text.includes('history-verified')) {
        files.set(path, '{');
        throw new Error('torn marker');
      }
      files.set(path, text);
    },
    async mkdir() {},
    async list() {
      return [];
    },
    async remove(path) {
      if (failCleanup) throw new Error('cleanup failure');
      files.delete(path);
    },
  };
  const timer = {
    isNativePlatform: true,
    async getState() {
      return structuredClone(state);
    },
    async replaceStateIfUnchanged({ expectedRevision, candidate, operationId }) {
      if (state.revision !== expectedRevision) throw new Error('stale');
      state = { ...candidate, revision: expectedRevision + 1, maintenanceOperationId: operationId };
      return structuredClone(state);
    },
    async finishMaintenance({ operationId }) {
      if (state.maintenanceOperationId !== operationId) throw new Error('bad marker');
      state = {
        ...state,
        maintenanceOperationId: '',
        completedOperationId: operationId,
        revision: state.revision! + 1,
      };
      return structuredClone(state);
    },
  } satisfies Pick<
    TimerPort,
    'isNativePlatform' | 'getState' | 'replaceStateIfUnchanged' | 'finishMaintenance'
  >;
  const op: RecoveryOperation = {
    operationId: 'operation-1',
    expectedRevision: 1,
    before,
    candidate,
    nativeCandidate: idle,
    phase: 'prepared',
  };
  const open = () => createRecordStore(fs, () => T);
  return {
    open,
    files,
    op,
    timer: timer as TimerPort,
    failHistory: (v: boolean) => {
      failHistory = v;
    },
    tearMarker: (v: boolean) => {
      tearMarker = v;
    },
    failCleanup: (v: boolean) => {
      failCleanup = v;
    },
    modifyNative: () => {
      state = { ...state, revision: 9 };
    },
  };
}

describe('recovery protocol with real file adapter', () => {
  it('resumes history commit after native succeeds and file write fails', async () => {
    const f = setup();
    await f.open().save(f.op.before);
    f.failHistory(true);
    await expect(commitRecovery(f.open(), f.timer, f.op)).rejects.toThrow('disk failure');
    expect((await f.timer.getState()).maintenanceOperationId).toBe(f.op.operationId);
    expect(await f.open().loadRecovery!()).toEqual(f.op);
    f.failHistory(false);
    await recoverPendingOperation(f.open(), f.timer);
    expect((await f.open().load()).data).toEqual(f.op.candidate);
    expect(await f.open().loadRecovery!()).toBeNull();
    expect(JSON.parse(f.files.get('waketime/backups/recovery-operation-1.json')!)).toEqual(
      f.op.before,
    );
    expect((await f.timer.getState()).completedOperationId).toBe(f.op.operationId);
  });
  it('keeps the gate if normalization changes the candidate business data', async () => {
    const f = setup();
    f.op.candidate.cycles[0].flags = [];
    f.op.candidate.cycles[0].closedAtMs = f.op.candidate.cycles[0].wakeAtMs + 26 * 3_600_000;
    await expect(commitRecovery(f.open(), f.timer, f.op)).rejects.toThrow('业务回读不一致');
    expect((await f.timer.getState()).maintenanceOperationId).toBe(f.op.operationId);
    expect((await f.open().loadRecovery!())?.phase).toBe('prepared');
  });
  it('retains the immutable checkpoint when the history-verified marker tears', async () => {
    const f = setup();
    f.tearMarker(true);
    await expect(commitRecovery(f.open(), f.timer, f.op)).rejects.toThrow('torn marker');
    expect(await f.open().loadRecovery!()).toEqual(f.op);
    expect((await f.timer.getState()).maintenanceOperationId).toBe(f.op.operationId);
    f.tearMarker(false);
    await recoverPendingOperation(f.open(), f.timer);
    expect((await f.open().load()).data).toEqual(f.op.candidate);
    expect(await f.open().loadRecovery!()).toBeNull();
  });
  it('never replays old history after finalize and a later write', async () => {
    const f = setup();
    f.failCleanup(true);
    await expect(commitRecovery(f.open(), f.timer, f.op)).rejects.toThrow('cleanup failure');
    expect((await f.timer.getState()).completedOperationId).toBe(f.op.operationId);
    const later = { ...f.op.candidate, cycles: [cycle([], 'later')] };
    await f.open().save(later);
    f.modifyNative();
    f.failCleanup(false);
    await recoverPendingOperation(f.open(), f.timer);
    expect((await f.open().load()).data).toEqual(later);
    expect((await f.timer.getState()).revision).toBe(9);
  });
});
