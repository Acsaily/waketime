import assert from 'node:assert/strict';
import test from 'node:test';
import { watch } from './mumu-notification-watch.mjs';

const pkg = 'com.personal.waketime.offline.cyclepreview';
const prefix = '12-13 14:23:53.577  1012  1012 I WakePreviewAction: ';
function capture(windows, packageName = pkg, version = 18) {
  const events = [];
  let now = 0;
  const device = {
    verifyIdentity() {},
    assertForeground: () => pkg,
    dumpsysPackage: () => ({
      status: 0,
      stdout: `Package [${packageName}] versionCode=${version} flags=[ DEBUGGABLE ]`,
    }),
    logcat: () => ({ status: 0, stdout: windows.shift().join('\n') }),
  };
  watch(
    device,
    (event) => events.push(event),
    () => now,
    () => {
      now += 1000;
    },
    (windows.length - 1) * 1000,
  );
  return events;
}

test('discards baseline, deduplicates overlap and emits only finite action results', () => {
  const prior = prefix + 'LAP COMMITTED rev=7';
  const received = prefix + 'LAP RECEIVED rev=-1';
  const ready = prefix + 'LAP READY rev=7';
  const saved = prefix + 'LAP COMMITTED rev=8';
  const events = capture([
    [prior],
    [prior, received, ready, prefix + 'LAP REJECTED rev=7 private data'],
    [received, ready, prefix + 'LAP REJECTED rev=7 private data', saved, 'other: ' + saved],
  ]);
  assert.deepEqual(events, [
    'ARMED',
    'LAP RECEIVED rev=-1',
    'LAP READY rev=7',
    'LAP COMMITTED rev=8',
    'DONE',
  ]);
});

test('supports only the verified notification previews 18 through 23', () => {
  for (const version of [18, 19, 20, 21, 22, 23]) {
    assert.deepEqual(capture([[prefix + 'baseline']], pkg, version), ['ARMED', 'DONE']);
  }
  for (const version of [17, 24]) {
    assert.throws(() => capture([[prefix + 'baseline']], pkg, version), /preview/);
  }
});

test('marks loss of overlap, even when no matching event remains', () => {
  assert.deepEqual(capture([[prefix + 'unrelated'], [prefix + 'another']]), [
    'ARMED',
    'GAP',
    'DONE',
  ]);
  assert.throws(() => capture([['unsupported format'], ['unrelated']]), /threadtime/);
  assert.throws(() => capture([['first'], ['second']], 'another.package'), /preview/);
});
