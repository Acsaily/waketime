import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMumuDevice } from './mumu-guard.mjs';

const pkg = 'com.personal.waketime.offline.cyclepreview';
const sys = 'com.android.systemui';
const serial = '127.0.0.1:16448';
const title = `${pkg}/com.personal.waketime.MainActivity`;
const token = 'WT20-0123456789abcdef01234567';
const now = Date.parse('2026-12-13T12:00:00+08:00');
const appName = '清醒时光单机版';
const lap = '计次';
function windowBlock(index, name, type, visible, owner = sys, uid = 10038, pid = 1100) {
  return `  Window #${index} Window{abc${index} u0 ${name}}:
    mDisplayId=0 mSession=Session{fff${pid} ${pid}:u0a${uid}} mClient=android.os.BinderProxy@0
    mOwnerUid=${uid} showForAllUsers=true package=${owner} appop=NONE
    mAttrs={(0,0)(fillxfill) ty=${type} fmt=TRANSLUCENT
      fl=LAYOUT_IN_SCREEN
    mHasSurface=${visible} isReadyForDisplay()=${visible} mWindowRemovalAllowed=false
    isOnScreen=${visible}
    isVisible=${visible}\n`;
}
function wm(open) {
  return (
    `  mCurrentUserId=0
  mTopFocusedDisplayId=0
  mRotation=1
 cur=1920x1080 app=1920x1080
  mCurrentFocus=Window{${open ? 'abc0 u0 NotificationShade' : `abc2 u0 ${title}`}}
  mFocusedApp=ActivityRecord{abc u0 ${title}}
WINDOW MANAGER WINDOWS (dumpsys window windows)
` +
    windowBlock(0, 'NotificationShade', 'NOTIFICATION_SHADE', open) +
    windowBlock(1, 'StatusBar', 'STATUS_BAR', true) +
    windowBlock(2, title, 'BASE_APPLICATION', true, pkg, 10058, 2200) +
    'WINDOW MANAGER TRACE (dumpsys window trace)\n'
  );
}
function node(id, text, bounds, children = '', cls = 'android.widget.TextView') {
  return `<node package="${sys}" class="${cls}" resource-id="${id}" text="${text}" enabled="true" clickable="${cls === 'android.widget.Button'}" bounds="${bounds}">${children}</node>`;
}
const button = (text, bounds = '[1058,461][1150,545]') =>
  node('android:id/action0', text, bounds, '', 'android.widget.Button');
const row = node(
  `${sys}:id/expandableNotificationRow`,
  '',
  '[988,190][1850,556]',
  node('android:id/app_name_text', appName, '[1079,223][1226,255]') +
    node('android:id/title', `已清醒 01:00:00 · ${token}`, '[1079,278][1822,320]') +
    node(
      'android:id/big_text',
      '已完成清醒段 0 段 · 参考剩余 15:00:00 · 参考截止 03:00&#10;实际清醒 01:00:00 · 距起床 01:00:00&#10;点「计次」切一段，分类与备注回 App 补',
      '[1079,331][1822,451]',
    ) +
    button(lap) +
    button('结束计时', '[1157,461][1299,545]'),
  'android.widget.FrameLayout',
);
const tree = (rows = row) =>
  `<hierarchy rotation="1">${node(`${sys}:id/legacy_window_root`, '', '[0,0][1920,1080]', node(`${sys}:id/notification_stack_scroller`, '', '[960,74][1878,996]', rows, 'android.widget.ScrollView'), 'android.widget.FrameLayout')}</hierarchy>`;

function fixture(t, overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wake-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = {
    cycleId: 'synthetic',
    sessionId: 'session',
    revision: 25,
    status: 'running',
    lifecycle: 'active',
    notificationsEnabled: true,
    clockAnomaly: false,
    maintenanceOperationId: '',
    wakeAtMs: now - 3600000,
    targetAtMs: now + 54000000,
    limitAtMs: now + 82800000,
    unknownIntervals: [],
    segments: [
      {
        id: 'a',
        seq: 1,
        note: '',
        source: 'app',
        category: 'unclassified',
        startAtMs: now - 3600000,
        endAtMs: 0,
      },
    ],
    ...overrides.state,
  };
  const app = {
    cycles: [
      {
        id: state.cycleId,
        session: { id: 'session', status: 'running', segments: state.segments },
      },
    ],
  };
  const baseline = path.join(dir, 'baseline.json');
  writeFileSync(
    baseline,
    JSON.stringify({
      schema: 'mumu-e2e-snapshot/v1',
      identity: { instance: 2, serial, packageName: pkg },
      packageInfo: { packageName: pkg, versionCode: overrides.baselineVersion ?? 20 },
      app: { data: app },
      native: { state },
    }),
  );
  let open = false,
    dumps = 0,
    armed = false,
    time = now;
  const taps = [];
  const dismissals = [];
  const ok = (stdout) => ({ status: 0, stdout });
  const runner = (_, argv) => {
    if (argv[0] === 'info')
      return ok(
        JSON.stringify({
          2: {
            name: 'Android Device-2',
            player_state: 'start_finished',
            adb_host_ip: '127.0.0.1',
            adb_port: 16448,
          },
        }),
      );
    assert.deepEqual(argv.slice(0, 2), ['-s', serial]);
    const args = argv.slice(2),
      cmd = args.join(' ');
    if (cmd === 'get-state') return ok('device');
    if (cmd === 'exec-out screencap -p')
      return ok(Buffer.from('89504e470d0a1a0a0000000d494844520000078000000438', 'hex'));
    if (cmd === 'shell getprop ro.build.version.sdk') return ok('35');
    if (cmd === 'shell dumpsys window')
      return ok(open ? (overrides.focus?.(wm(true), dumps, taps.length) ?? wm(true)) : wm(false));
    if (cmd === `shell dumpsys package ${pkg}`)
      return ok(
        `Package [${pkg}] versionCode=${overrides.installedVersion ?? 20} flags=[ DEBUGGABLE ]\n    appId=10058`,
      );
    if (cmd === 'logcat -d -t 500') {
      armed = true;
      const prefix = '12-13 12:00:00.000  123  123 I ';
      const events =
        taps.length && !overrides.noEvent
          ? ['RECEIVED rev=-1', 'READY rev=25', 'COMMITTED rev=26']
          : [];
      return ok(
        [prefix + 'Log: base', ...events.map((v) => prefix + 'WakePreviewAction: LAP ' + v)].join(
          '\n',
        ),
      );
    }
    if (cmd.includes(`run-as ${pkg} cat `)) {
      if (cmd.endsWith('waketime_timer.xml'))
        return ok(`<map><string name="timer_state_v1">${JSON.stringify(state)}</string></map>`);
      if (cmd.endsWith('data.json')) return ok(JSON.stringify(app));
      if (cmd.endsWith('preview-notification-proof.txt'))
        return ok(overrides.proof ?? `2200 ${token}`);
    }
    if (cmd === 'shell cmd statusbar expand-notifications') {
      assert(armed);
      open = true;
      return ok('');
    }
    if (cmd === 'shell input keyevent KEYCODE_BACK') {
      assert(open && taps.length === 1);
      dismissals.push(cmd);
      open = false;
      return ok('');
    }
    if (cmd.startsWith('shell uiautomator dump')) {
      dumps++;
      return ok('');
    }
    if (cmd.startsWith('exec-out cat /data/local/tmp/')) {
      time += overrides.delay ?? 0;
      return ok(overrides.xml?.(tree(), dumps) ?? tree());
    }
    if (cmd.startsWith('shell rm -f /data/local/tmp/')) return ok('');
    if (cmd.startsWith('shell input tap ')) {
      assert(open && armed && dumps === 2);
      taps.push(args.slice(3));
      if (overrides.uncertain) return { status: 1, stderr: 'transport failed' };
      const previous = state.segments[0];
      state.revision++;
      previous.endAtMs = time;
      previous.source = 'notification';
      state.segments.push({
        ...previous,
        id: 'b',
        seq: 2,
        startAtMs: time,
        endAtMs: 0,
        source: 'app',
      });
      return ok('');
    }
    throw Error('unexpected fake command: ' + cmd);
  };
  const create = () =>
    createMumuDevice({
      adbPath: process.execPath,
      managerPath: process.execPath,
      instance: 2,
      serial,
      instanceName: 'Android Device-2',
      packageName: pkg,
      activity: 'com.personal.waketime.MainActivity',
      runner,
      evidenceDir: dir,
      clock: () => time,
      sleep: (ms) => {
        time += ms;
      },
    });
  return {
    create,
    taps,
    dismissals,
    request: { execute: true, allowRawData: 'synthetic', baseline },
  };
}

test('verified shade and preview row issue one action, never a retry', async (t) => {
  const { create, taps, request } = fixture(t);
  const d = create();
  const result = await d.previewNotificationLap(request);
  assert.equal(result.recordsVerified, true);
  assert.deepEqual(taps, [['1104', '503']]);
  await assert.rejects(d.previewNotificationLap(request));
  await assert.rejects(create().previewNotificationLap(request));
  assert.equal(taps.length, 1);
});

test('never dismiss after focus was lost following the input', async (t) => {
  const { create, taps, dismissals, request } = fixture(t, {
    focus: (w, _, count) => (count ? w.replace(/mCurrentFocus=.*/, 'mCurrentFocus=null') : w),
  });
  await assert.rejects(create().previewNotificationLap(request));
  assert.equal(taps.length, 1);
  assert.deepEqual(dismissals, []);
});

test('transport uncertainty consumes the one-shot claim even on a new handle', async (t) => {
  const { create, taps, request } = fixture(t, { uncertain: true });
  await assert.rejects(create().previewNotificationLap(request));
  await assert.rejects(create().previewNotificationLap(request));
  assert.equal(taps.length, 1);
});

test('missing event fails verification without retrying a possible success', async (t) => {
  const { create, taps, request } = fixture(t, { noEvent: true });
  const result = await create().previewNotificationLap(request);
  assert.equal(result.recordsVerified, false);
  await assert.rejects(create().previewNotificationLap(request));
  assert.equal(taps.length, 1);
});

const preview = (version) => ({
  baselineVersion: version,
  installedVersion: version,
  proof: `2200 ${token.replace('WT20-', `WT${version}-`)}`,
  xml: (x) => x.replace('WT20-', `WT${version}-`),
});
const preview21 = preview(21);
for (const version of [21, 22, 23])
  test(`accepts version ${version} only with matching baseline, private process marker and row`, async (t) => {
    const { create, taps, request } = fixture(t, preview(version));
    const result = await create().previewNotificationLap(request);
    assert.equal(result.recordsVerified, true);
    assert.equal(taps.length, 1);
  });

for (const [name, options] of Object.entries({
  'unknown preview 24': preview(24),
  '22 marker on 23': { ...preview(23), proof: preview(22).proof },
  '22 row on 23': { ...preview(23), xml: preview(22).xml },
  '22 baseline on 23': { ...preview(23), baselineVersion: 22 },
  '21 marker on 22': { ...preview(22), proof: preview21.proof, xml: preview21.xml },
  '22 with changed baseline': { ...preview(22), baselineVersion: 21 },
  'old proof on new preview': { baselineVersion: 21, installedVersion: 21 },
  'old baseline for new preview': { ...preview21, baselineVersion: 20 },
  'old notification for new preview': { ...preview21, xml: (x) => x },
  'null focus with app underneath': {
    focus: (w) => w.replace(/mCurrentFocus=.*/, 'mCurrentFocus=null'),
  },
  'unchanged foreground with nonfocused shade': { focus: () => wm(false) },
  'unlinked title': { focus: (w) => w.replace('abc0', 'bad0') },
  'untrusted UID': { focus: (w) => w.replace('mOwnerUid=10038', 'mOwnerUid=10066') },
  'wrong owner': { focus: (w) => w.replace(sys, 'another.package') },
  'wrong type': { focus: (w) => w.replace('ty=NOTIFICATION_SHADE', 'ty=APPLICATION_OVERLAY') },
  'duplicate focus': { focus: (w) => w + '  mCurrentFocus=null\n' },
  'wrong user': { focus: (w) => w.replace('u0 NotificationShade', 'u1 NotificationShade') },
  'wrong display': { focus: (w) => w.replace('mDisplayId=0', 'mDisplayId=1') },
  'focused window switches after second sample': { focus: (w, n) => (n === 2 ? wm(false) : w) },
  overlay: {
    focus: (w) =>
      w.replace(
        'WINDOW MANAGER TRACE',
        windowBlock(3, 'Overlay', 'APPLICATION_OVERLAY', true) + 'WINDOW MANAGER TRACE',
      ),
  },
  'hidden shade': { focus: (w) => w.replace('isVisible=true', 'isVisible=false') },
  'stale process': { proof: `2201 ${token}` },
  'foreign same-name card': { xml: (x) => x.replace(token, 'WT20-ffffffffffffffffffffffff') },
  'duplicate name': {
    xml: () => tree(row + row.replace(token, 'another').replace('text="计次"', 'text="操作"')),
  },
  'duplicate action on another row': {
    xml: () => tree(row + row.replace(token, 'another').replace(appName, 'other')),
  },
  'action outside marked card': { xml: () => tree(row.replace(button(lap), '') + button(lap)) },
  disabled: {
    xml: (x) => x.replace(button(lap), button(lap).replace('enabled="true"', 'enabled="false"')),
  },
  'not visible': { xml: (x) => x.replace('text="计次"', 'text="计次" visible-to-user="false"') },
  moved: { xml: (x, n) => (n === 2 ? x.replace('1058,461', '1060,461') : x) },
  'intersects another button': { xml: (x) => x.replace('1157,461', '1090,461') },
  clipped: { xml: (x) => x.replace('1058,461', '888,461') },
  stale: { delay: 25000 },
  truncated: { xml: (x) => x.slice(0, -7) },
  'changed count': { xml: (x) => x.replace('清醒段 0', '清醒段 1') },
  maintenance: { state: { maintenanceOperationId: 'op' } },
  'past limit': { state: { limitAtMs: now } },
  frozen: { state: { lifecycle: 'needs-review' } },
  paused: { state: { status: 'ended' } },
}))
  test(`refuse ${name}`, async (t) => {
    const { create, taps, request } = fixture(t, options);
    await assert.rejects(create().previewNotificationLap(request));
    assert.equal(taps.length, 0);
  });
