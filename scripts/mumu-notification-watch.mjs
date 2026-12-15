// Read only. Start in the preview app BEFORE the operator opens the shade.
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgv } from './mumu-args.mjs';
import { parsePackageInfo } from './mumu-data.mjs';
import { createMumuDevice, resolveEvidenceDir, sleepMs } from './mumu-guard.mjs';

const preview = 'com.personal.waketime.offline.cyclepreview';
// Android threadtime. Never copy a whole log line, time, PID, tag or exception to evidence.
const threadtime = /^\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s+\d+\s+\d+\s+/;
const eventPattern =
  /^I WakePreviewAction\s*:\s+(LAP|END_NAP|END|REFRESH) (RECEIVED|READY|REJECTED|UNCHANGED|COMMITTED|WRITE_UNCERTAIN|READ_FAILED|NOTIFY_FAILED) rev=(-1|\d+)$/;

function readWindow(device) {
  device.verifyIdentity();
  const result = device.logcat(500);
  if (result.status !== 0) throw new Error('logcat unavailable');
  const lines = result.stdout
    .toString()
    .split(/\r?\n/)
    .filter((line) => threadtime.test(line));
  if (!lines.length) throw new Error('expected non-empty threadtime logcat window');
  return lines;
}

// Also usable by a single-handle guarded notification test between observations.
export function arm(device, emit) {
  device.verifyIdentity();
  device.assertForeground();
  const result = device.dumpsysPackage();
  const pkg = parsePackageInfo(result.stdout);
  if (
    result.status !== 0 ||
    pkg.packageName !== preview ||
    ![18, 19, 20, 21, 22, 23].includes(pkg.versionCode) ||
    !pkg.debuggable
  ) {
    throw new Error('expected debug cycle preview 18 through 23');
  }
  let previous = readWindow(device);
  emit('ARMED');
  return () => {
    const lines = readWindow(device);
    // Match the longest suffix/prefix overlap. Raw lines never leave this process.
    let overlap = Math.min(previous.length, lines.length);
    while (overlap && !previous.slice(-overlap).every((line, i) => line === lines[i])) overlap--;
    if (!overlap && previous.length) emit('GAP');
    for (const line of lines.slice(overlap)) {
      const match = eventPattern.exec(line.replace(threadtime, ''));
      if (match) emit(`${match[1]} ${match[2]} rev=${match[3]}`);
    }
    previous = lines;
  };
}

export function watch(device, emit, now, wait, duration) {
  const sample = arm(device, emit);
  const end = now() + duration;
  while (now() < end) {
    wait(1000);
    sample();
  }
  emit('DONE');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { options } = parseArgv(['watch', ...process.argv.slice(2)]);
  const seconds = Number(options.seconds ?? 180);
  if (
    options.execute !== true ||
    typeof options.adb !== 'string' ||
    typeof options.instance !== 'string' ||
    !/^\d+$/.test(options.instance) ||
    typeof options.serial !== 'string' ||
    (options.package !== undefined && options.package !== preview) ||
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 1800
  ) {
    throw new Error(
      'pass --adb <path> --instance <index> --serial <serial> --execute [--seconds 1..1800]',
    );
  }
  const device = createMumuDevice({
    adbPath: options.adb,
    instance: Number(options.instance),
    serial: options.serial,
    instanceName: options['instance-name'],
    packageName: preview,
  });
  const file = path.join(resolveEvidenceDir(), 'preview-actions.txt');
  console.log(file);
  watch(
    device,
    (event) => {
      appendFileSync(file, `${event}\n`);
      console.log(event);
    },
    Date.now,
    sleepMs,
    seconds * 1000,
  );
}
