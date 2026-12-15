// Narrow SDK 35 proof for the offline debug preview. No global focus fallback.
import { JSDOM } from 'jsdom';
import { parseBounds } from './mumu-observe.mjs';

export const previewPackage = 'com.personal.waketime.offline.cyclepreview';
const system = 'com.android.systemui';
export function requireProof(ok, message) {
  if (!ok) throw new Error(`preview proof failed: ${message}`);
}

function one(items, label) {
  requireProof(items.length === 1, label);
  return items[0];
}
const field = (text, pattern, label) => one([...text.matchAll(pattern)], label)[1];

// Match token, user, display, package UID, WindowManager session and type in ONE dump.
// The nonfocused status bar independently witnesses the SystemUI process.
export function windowProof(raw, appUid) {
  const dump = raw.toString().replaceAll('\r', '');
  const focus = field(dump, /^\s*mCurrentFocus=(.*)$/gm, 'single focus');
  requireProof(
    field(dump, /^\s*mCurrentUserId=(\d+)/gm, 'current user') === '0' &&
      field(dump, /^\s*mTopFocusedDisplayId=(\d+)/gm, 'focused display') === '0',
    'user/display',
  );
  const rotation = Number(field(dump, /^\s*mRotation=(\d+)/gm, 'rotation'));
  const [, width, height] = one(
    [...dump.matchAll(/^\s*cur=(\d+)x(\d+) app=/gm)],
    'display dimensions',
  );
  const section = field(
    dump,
    /^WINDOW MANAGER WINDOWS \(dumpsys window windows\)\n([\s\S]+?)^WINDOW MANAGER TRACE /gm,
    'complete window list',
  );
  const entries = ('\n' + section).split(/(?=^ {2}Window #\d+ Window\{)/m).slice(1);
  requireProof(entries.length === (section.match(/^\s*Window #/gm) ?? []).length, 'window list');
  const windows = entries.map((entry, index) => {
    const header = /^ {2}Window #(\d+) (Window\{([\da-f]+) u(\d+) ([^}\n]+)\}):/i.exec(entry);
    requireProof(header && Number(header[1]) === index, 'window header');
    const [, display, session, pid] = one(
      [...entry.matchAll(/^ {4}mDisplayId=(\d+) .*?mSession=Session\{(\w+) (\d+):/gm)],
      'window display/session',
    );
    const [, uid, pkg] = one(
      [...entry.matchAll(/^ {4}mOwnerUid=(\d+) .*?package=(\S+)/gm)],
      'owner',
    );
    const type = field(entry, /^ {4}mAttrs=.+?\bty=(\w+)/gm, 'window type');
    const visible = field(entry, /^ {4}isVisible=(true|false)/gm, 'visibility') === 'true';
    const onScreen = field(entry, /^ {4}isOnScreen=(true|false)/gm, 'on screen') === 'true';
    const surface = field(entry, /^ {4}mHasSurface=(true|false)/gm, 'surface') === 'true';
    const ready =
      field(
        entry,
        /^ {4}mHasSurface=\w+ isReadyForDisplay\(\)=(true|false)/gm,
        'display readiness',
      ) === 'true';
    return {
      index,
      header: header[2],
      token: header[3],
      user: header[4],
      name: header[5],
      display,
      session,
      pid,
      uid,
      pkg,
      type,
      visible,
      onScreen,
      surface,
      ready,
      flags: field(entry, /^ {6}fl=(.*)$/gm, 'flags'),
    };
  });
  requireProof(new Set(windows.map((w) => w.token)).size === windows.length, 'ambiguous token');
  const focused = one(
    windows.filter((w) => w.header === focus),
    'focus not linked',
  );
  const app = one(
    windows.filter((w) => w.name === `${previewPackage}/com.personal.waketime.MainActivity`),
    'preview window',
  );
  const shade = one(
    windows.filter((w) => w.type === 'NOTIFICATION_SHADE'),
    'notification window',
  );
  const bar = one(
    windows.filter((w) => w.type === 'STATUS_BAR'),
    'status bar',
  );
  requireProof(
    [app, shade, bar].every((w) => w.user === '0' && w.display === '0'),
    'surface user/display',
  );
  requireProof(
    app.pkg === previewPackage && app.type === 'BASE_APPLICATION' && app.uid === appUid,
    'preview UID',
  );
  requireProof(
    shade.name === 'NotificationShade' &&
      shade.pkg === system &&
      bar.pkg === system &&
      shade.uid === bar.uid &&
      shade.uid !== app.uid &&
      shade.pid === bar.pid &&
      shade.session === bar.session,
    'SystemUI ownership',
  );
  requireProof(focused === app || focused === shade, 'unexpected focus');
  requireProof(
    focused.visible &&
      focused.surface &&
      focused.onScreen &&
      focused.ready &&
      !/\bNOT_(FOCUSABLE|TOUCHABLE)\b/.test(focused.flags),
    'focused surface not interactive',
  );
  requireProof(
    windows.every((w) => [app, bar, shade].includes(w) || (!w.visible && !w.onScreen && !w.ready)),
    'overlay',
  );
  if (focused === app)
    requireProof(!shade.visible && !shade.onScreen && !shade.ready, 'shade already visible');
  else
    requireProof(
      windows.every((w) => w.index >= shade.index || (!w.visible && !w.ready && !w.onScreen)),
      'obscured shade',
    );
  const identity = [app, shade, bar].map(({ token, uid, pid, session }) => [
    token,
    uid,
    pid,
    session,
  ]);
  return {
    open: focused === shade,
    identity,
    appPid: app.pid,
    width: Number(width),
    height: Number(height),
    rotation,
  };
}

function bounds(node) {
  const box = parseBounds(node.getAttribute('bounds'));
  requireProof(box && box.width > 0 && box.height > 0, 'invalid bounds');
  return box;
}
const contains = (outer, inner) =>
  outer.x1 <= inner.x1 && outer.x2 >= inner.x2 && outer.y1 <= inner.y1 && outer.y2 >= inner.y2;
const overlaps = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
const text = (n) => n.getAttribute('text') ?? '';
const id = (n) => n.getAttribute('resource-id');

export function cardProof(xml, screen, marker, state, now) {
  requireProof(!/<!DOCTYPE|<!ENTITY/i.test(xml), 'unexpected XML declaration');
  let dom;
  try {
    dom = new JSDOM(xml, { contentType: 'text/xml' });
  } catch {
    throw new Error('preview proof failed: missing or truncated UI tree');
  }
  try {
    const root = dom.window.document.documentElement;
    requireProof(
      root.tagName === 'hierarchy' &&
        root.getAttribute('rotation') === String(screen.rotation) &&
        root.children.length === 1,
      'hierarchy rotation/root',
    );
    const nodes = [...root.querySelectorAll('*')];
    requireProof(
      nodes.every((n) => n.tagName === 'node' && n.getAttribute('package') === system),
      'non SystemUI node',
    );
    const unique = (predicate, label) => one(nodes.filter(predicate), label);
    const action = unique((n) => text(n).trim() === '计次', 'ambiguous lap');
    const row = action.closest('[resource-id="com.android.systemui:id/expandableNotificationRow"]');
    requireProof(
      row &&
        id(row.parentElement) === `${system}:id/notification_stack_scroller` &&
        row.parentElement.parentElement === root.firstElementChild &&
        id(root.firstElementChild) === `${system}:id/legacy_window_root`,
      'notification ancestors',
    );
    const label = unique((n) => text(n) === '清醒时光单机版', 'app label');
    const heading = unique((n) => text(n).includes(marker), 'process marker');
    const body = one(
      [...row.querySelectorAll('[resource-id="android:id/big_text"]')],
      'timer details',
    );
    const end = one([...row.querySelectorAll('[text="结束计时"]')], 'end control');
    requireProof(
      id(label) === 'android:id/app_name_text' &&
        id(heading) === 'android:id/title' &&
        /^已清醒 \d\d:\d\d:\d\d · WT(?:20|21|22|23)-[a-f0-9]{24}$/.test(text(heading)) &&
        text(heading).endsWith(marker),
      'preview title',
    );
    requireProof(
      [label, heading, body, end].every(
        (n) =>
          n.closest('[resource-id="com.android.systemui:id/expandableNotificationRow"]') === row,
      ),
      'cross-row match',
    );
    const count = state.segments.filter((s) => s.endAtMs > 0 && s.category !== 'sleep').length;
    const detail = text(body);
    const elapsed = /距起床 (\d\d):(\d\d):(\d\d)/.exec(detail);
    const cutoff = new Date(state.targetAtMs + 8 * 3600000).toISOString().slice(11, 16);
    requireProof(
      detail.startsWith(`已完成清醒段 ${count} 段 · `) &&
        detail.includes(`参考截止 ${cutoff}`) &&
        elapsed &&
        Math.abs(
          now - state.wakeAtMs - (+elapsed[1] * 3600 + +elapsed[2] * 60 + +elapsed[3]) * 1000,
        ) < 6000,
      'stale or foreign timer',
    );
    requireProof(
      action.getAttribute('class') === 'android.widget.Button' &&
        action.getAttribute('clickable') === 'true' &&
        id(action) === 'android:id/action0' &&
        id(end) === 'android:id/action0' &&
        row.querySelectorAll('[resource-id="android:id/action0"]').length === 2,
      'action identity',
    );
    const point = bounds(action),
      card = bounds(row),
      frame = { x1: 0, y1: 0, x2: screen.width, y2: screen.height };
    requireProof(
      contains(frame, card) &&
        contains(card, point) &&
        point.width >= 40 &&
        point.height >= 40 &&
        bounds(end).x1 > point.x2,
      'clipped or overlapping buttons',
    );
    for (let n = action; n !== root; n = n.parentElement) {
      requireProof(
        n.getAttribute('enabled') === 'true' &&
          n.getAttribute('visible-to-user') !== 'false' &&
          contains(bounds(n), point),
        'inactive or clipped ancestor',
      );
    }
    // Android 15 draws two full-screen non-interactive backdrop nodes BELOW the
    // scrolling notification list. Do not ignore their other descendants.
    const stack = row.parentElement;
    for (const n of nodes) {
      if (n.contains(action) || !overlaps(bounds(n), point)) continue;
      const panel = id(n) === `${system}:id/keyguard_long_press` ? n.parentElement : n;
      requireProof(
        id(panel) === `${system}:id/notification_panel` &&
          panel.parentElement === stack.parentElement &&
          panel.hasAttribute('drawing-order') &&
          +panel.getAttribute('drawing-order') < +stack.getAttribute('drawing-order') &&
          [panel, n].every(
            (e) =>
              e.getAttribute('clickable') === 'false' &&
              e.getAttribute('long-clickable') === 'false' &&
              contains(bounds(e), frame),
          ),
        'covered action',
      );
    }
    return { card, point, end: bounds(end) };
  } finally {
    dom.window.close();
  }
}
