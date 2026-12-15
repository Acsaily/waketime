// Evidence and proofs only. All three physical operations remain inside mumu-guard.
import { appendFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { parseArgv } from './mumu-args.mjs';
import { createMumuDevice, resolveEvidenceDir } from './mumu-guard.mjs';
import { arm } from './mumu-notification-watch.mjs';
import {
  compareSnapshots,
  loadSnapshotFile,
  parseNativePrefs,
  parsePackageInfo,
  readSnapshot,
} from './mumu-data.mjs';
import { pngSize } from './mumu-observe.mjs';
import {
  cardProof,
  previewPackage,
  requireProof as check,
  windowProof,
} from './mumu-preview-proof.mjs';

function tree(device) {
  const remote = `/data/local/tmp/waketime-mumu-${randomUUID()}.xml`;
  try {
    const dump = device.shell(['uiautomator', 'dump', '--compressed', remote], {
      tolerateFailure: true,
    });
    // This MuMu build sometimes exits 139 *after* writing the complete fresh XML.
    check([0, 139].includes(dump.status), 'UIAutomator failed');
    return device.execOut(['cat', remote]).stdout.toString();
  } finally {
    device.shell(['rm', '-f', remote], { allowInternalRm: true });
  }
}

function verifyRecords(before, after, events) {
  const old = before.native.state,
    next = after.native.state;
  if (!next || !compareSnapshots(before, after).mirrorConsistent) return false;
  const closed = next.segments.at(-2),
    tail = next.segments.at(-1),
    original = old.segments.at(-1);
  const history = (snapshot) => snapshot.app.data.cycles.filter((c) => c.id !== old.cycleId);
  const pending = (snapshot) =>
    snapshot.app.data.cycles.find((c) => c.id === old.cycleId)?.unknownIntervals;
  return (
    equal(events, [
      'ARMED',
      'LAP RECEIVED rev=-1',
      `LAP READY rev=${old.revision}`,
      `LAP COMMITTED rev=${old.revision + 1}`,
      'DONE',
    ]) &&
    next.status === 'running' &&
    next.revision === old.revision + 1 &&
    next.cycleId === old.cycleId &&
    next.sessionId === old.sessionId &&
    next.segments.length === old.segments.length + 1 &&
    equal(old.segments.slice(0, -1), next.segments.slice(0, -2)) &&
    closed.id === original.id &&
    closed.startAtMs === original.startAtMs &&
    closed.source === 'notification' &&
    closed.endAtMs > closed.startAtMs &&
    tail.startAtMs === closed.endAtMs &&
    tail.endAtMs === 0 &&
    new Set(next.segments.map((s) => s.id)).size === next.segments.length &&
    next.segments.filter((s) => s.endAtMs === 0).length === 1 &&
    equal(history(before), history(after)) &&
    equal(pending(before), pending(after)) &&
    equal(old.unknownIntervals, next.unknownIntervals)
  );
}

function previewVersion(snapshot) {
  const { packageName, versionCode } = snapshot.packageInfo;
  check(
    packageName === previewPackage && [20, 21, 22, 23].includes(versionCode),
    'unsupported preview',
  );
  return versionCode;
}

export function prepareLap(device, { evidenceDir, baseline, clock, sleep }) {
  const expected = loadSnapshotFile(baseline);
  const version = previewVersion(expected);
  const file = (name) => path.join(evidenceDir, name);
  const record = (name, value) =>
    writeFileSync(file(name), JSON.stringify(value, null, 2), { flag: 'wx' });
  const id = device.verifyIdentity();
  check(
    id.androidSdk === '35' &&
      id.serial === expected.identity.serial &&
      id.instance === expected.identity.instance &&
      expected.identity.packageName === previewPackage,
    'baseline identity',
  );
  device.assertForeground();
  const state = expected.native.state;
  const eligible = () =>
    check(
      state.status === 'running' &&
        state.lifecycle === 'active' &&
        state.notificationsEnabled === true &&
        state.clockAnomaly === false &&
        !state.maintenanceOperationId &&
        clock() < state.limitAtMs &&
        state.segments.filter((s) => s.endAtMs === 0).length === 1 &&
        state.segments.at(-1).endAtMs === 0 &&
        state.segments.at(-1).category !== 'sleep',
      'not eligible',
    );
  const verifyState = () => {
    eligible();
    const native = device.readFileRaw('shared_prefs/waketime_timer.xml');
    const history = device.readFileRaw('files/waketime/data.json');
    check(
      native.exists &&
        history.exists &&
        equal(parseNativePrefs(native.data.toString()).state, state) &&
        equal(JSON.parse(history.data.toString()), expected.app.data),
      'baseline changed',
    );
  };
  const packageUid = () => {
    const status = device.dumpsysPackage();
    const pkg = parsePackageInfo(status.stdout);
    const uid = [...status.stdout.toString().matchAll(/^\s*appId=(\d+)\b/gm)];
    check(
      status.status === 0 &&
        pkg.debuggable &&
        pkg.packageName === previewPackage &&
        pkg.versionCode === version &&
        uid.length === 1,
      'preview installation',
    );
    return uid[0][1];
  };
  const uid = packageUid();
  const screen = () => windowProof(device.shell(['dumpsys', 'window']).stdout, uid);
  const origin = screen();
  check(!origin.open, 'must begin in preview');
  const marker = () => {
    const value = device.readFile('cache/exports/preview-notification-proof.txt');
    const parts = /^(\d+) (WT(20|21|22|23)-[a-f0-9]{24})$/.exec(value.text ?? '');
    check(
      value.exists && parts && parts[1] === origin.appPid && parts[3] === String(version),
      'no proof for current preview process',
    );
    return parts[2];
  };
  const token = marker();
  const requireWindow = (open) => {
    const current = screen();
    check(equal(current, { ...origin, open }), 'window or focus changed');
  };
  const capture = (label) => {
    requireWindow(false);
    const png = device.execOut(['screencap', '-p']).stdout;
    requireWindow(false);
    const size = pngSize(png);
    check(size.width === origin.width && size.height === origin.height, 'screen changed');
    writeFileSync(file(`${label}.png`), png, { flag: 'wx' });
  };
  const snapshot = (label) =>
    readSnapshot(device, { evidenceDir, label, allowRawData: 'synthetic', clock }).snapshot;
  verifyState();
  // Reserve before expansion. A new handle, lost ACK or crashed client may not reuse this run.
  record('reserved.json', { version, revision: state.revision });
  const before = snapshot('before');
  check(
    equal(before.native.state, state) && equal(before.app.data, expected.app.data),
    'before snapshot changed',
  );
  capture('before');
  const events = [];
  const emit = (value) => {
    events.push(value);
    appendFileSync(file('preview-actions.txt'), `${value}\n`);
  };
  const sample = arm(device, emit);
  const started = clock();
  function stillArmed() {
    sample();
    check(
      equal(events, ['ARMED']) && clock() - started < 60000,
      'observer interrupted or prior event',
    );
  }
  function readCard() {
    device.verifyIdentity();
    requireWindow(true);
    const start = clock();
    const xml = tree(device);
    const captured = clock();
    check(captured >= start && captured - start < 15000, 'tree expired');
    const card = cardProof(xml, origin, token, state, captured);
    requireWindow(true);
    return { card, captured };
  }
  return {
    beforeExpand() {
      stillArmed();
      requireWindow(false);
    },
    acquire() {
      sleep(1000);
      requireWindow(true);
    },
    point() {
      const first = readCard();
      stillArmed();
      const last = readCard();
      check(equal(first.card, last.card), 'unstable card geometry');
      check(packageUid() === uid && marker() === token, 'changed app or process');
      verifyState();
      stillArmed();
      device.verifyIdentity();
      requireWindow(true);
      eligible();
      check(clock() >= last.captured && clock() - last.captured < 2500, 'last sample stale');
      const { centerX: x, centerY: y } = last.card.point;
      record('input-claimed.json', {
        stage: 'attempted, do not retry',
        revision: state.revision,
        stableSamples: 2,
      });
      return { x, y };
    },
    needsCollapse() {
      sleep(500);
      device.verifyIdentity();
      const current = screen();
      check(equal(current, { ...origin, open: current.open }), 'unowned surface after tap');
      return current.open;
    },
    finish() {
      sleep(750);
      device.verifyIdentity();
      device.assertForeground();
      capture('returned');
      sample();
      const after = snapshot('after');
      sample();
      emit('DONE');
      const result = {
        events,
        revision: after.native.state?.revision,
        segments: after.native.state?.segments.length,
        recordsVerified: verifyRecords(before, after, events),
      };
      record('result.json', result);
      return result;
    },
    stopped() {
      sample();
      emit('STOPPED');
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { options: o } = parseArgv(['lap', ...process.argv.slice(2)]);
  check(
    o.execute === true &&
      o['allow-raw-data'] === 'synthetic' &&
      o.package === previewPackage &&
      o.instance === '2' &&
      o['instance-name'] === 'Android Device-2' &&
      typeof o.adb === 'string' &&
      typeof o.serial === 'string' &&
      typeof o.baseline === 'string',
    'explicit preview flags, synthetic baseline and --execute required',
  );
  const version = previewVersion(loadSnapshotFile(o.baseline));
  const evidenceDir = resolveEvidenceDir({
    dir: `test-results/mumu-e2e/preview${version}-automatic-lap`,
  });
  const device = createMumuDevice({
    adbPath: o.adb,
    serial: o.serial,
    instance: 2,
    instanceName: o['instance-name'],
    packageName: previewPackage,
    activity: 'com.personal.waketime.MainActivity',
    evidenceDir,
  });
  console.log(evidenceDir);
  // The guard lazily imports this module. Let module evaluation finish before
  // waiting for the guarded session, including when invoked as the CLI.
  device
    .previewNotificationLap({
      baseline: o.baseline,
      allowRawData: o['allow-raw-data'],
      execute: o.execute,
    })
    .then((result) => {
      console.log(result);
      if (!result.recordsVerified) process.exitCode = 9;
    });
}
