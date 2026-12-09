import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const worker = fileURLToPath(new URL('./differential-worker.ts', import.meta.url));
const readFixture = (n) =>
  readFileSync(new URL(`../tests/fixtures/schema-${n}.json`, import.meta.url), 'utf8');
const privateMode = process.argv.includes('--backup');
// Root-local synthetic data are the only fixtures read implicitly.
const V3 = readFixture(3);
const N = Date.parse('2026-11-12T12:00:00+08:00');
const zones = ['Asia/Shanghai', 'UTC', 'America/New_York'];

// Never emit child stderr, input filenames, values, dynamic keys, or private IDs.
function execute(side, dataText, timeZone, nowMs, mainContracts = false) {
  const local = JSON.parse(V3);
  local.cycles = [local.cycles[3], local.cycles[1]]; // protected open cycle and unmatched cycle
  local.cycles[0].session.segments[0].note = '本机保护记录';
  local.settings.categories.find((c) => c.id === 'cat-study').name = '本机学习';
  const child = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', worker, side],
    {
      cwd: root,
      env: { ...process.env, TZ: timeZone },
      input: JSON.stringify({
        mainContracts,
        dataText,
        timeZone,
        nowMs,
        localText: JSON.stringify(local),
        operationText: V3,
      }),
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      timeout: 120_000,
    },
  );
  if (child.status !== 0)
    throw new Error(`${side} worker failed (${child.status ?? 'no exit status'})`);
  try {
    return JSON.parse(child.stdout);
  } catch {
    throw new Error(`${side} worker produced invalid result`);
  }
}

const fields = new Set(
  'parsed backupResult summaries summary history days dayTotals weeks months recordMonths periods period parents children drill percent parentBuckets childBuckets trend trendSummary trendWindow exports json txt pdfBlocks conflicts restores operations accepted result error cycles settings categories session segments id seq startAtMs endAtMs note category source splitFromId name archived color parentId timeZone sleepAtMs wakeAtMs sleepDurationMs awakeBudgetMs targetAtMs sleepMetrics screenshotPath closedAtMs flags createdAtMs updatedAtMs score reportedTotalMs status startedAtMs notificationsEnabled quickNotes hapticsEnabled soundEnabled schemaVersion appVersion exportedAtMs cycleSummaries categorySummaries durationMs parentName categoryMs napMs totalSleepMs awakeMs mainSleepMs workMs dailyMs unclassifiedMs driftMs durationDeltaMs totals totalMs previousTotals previousTotalMs kind text right avgSleepMinutes avgWakeMinutes avgSleepMs avgMainSleepMs avgAwakeMs sleepSamples mainSleepSamples awakeSamples timeSamples'.split(
    ' ',
  ),
);
// Only these approved Q25–34 fields are changed on the old output. All other
// fields, including every segment, raw category, note and export line, compare normally.
function expectedStatisticsV2(old, asOf, zone) {
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const minutes = (ms) => {
    const [h, m] = clock.format(ms).split(':').map(Number);
    return h * 60 + m;
  };
  const r = structuredClone(old);
  const facts = new Map(
    old.parsed.cycles.map((c, i) => [c.id, { c, s: old.summaries[i].summary }]),
  );
  const H = 3_600_000;
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const valid = (c) =>
    c.wakeAtMs <= asOf && c.wakeAtMs - c.sleepAtMs >= H && c.wakeAtMs - c.sleepAtMs <= 24 * H;
  const closed = (c) => c.closedAtMs !== null && c.closedAtMs <= asOf;
  const eligibility = ({ c, s }) => ({
    mainSleepMs: valid(c) ? s.mainSleepMs : null,
    totalSleepMs: valid(c) && closed(c) ? s.totalSleepMs : null,
    awakeMs: closed(c) ? s.awakeMs : null,
  });
  function updateDay(day) {
    day.validTimes = valid(day.primary);
    day.completeSleep = day.cycles.every((c) => valid(c) && closed(c));
    day.completeAwake = day.cycles.every(closed);
  }
  const dayMap = new Map(r.history.days);
  for (const day of dayMap.values()) updateDay(day);
  for (const day of dayMap.values()) {
    const next = new Date(day.dateMs);
    next.setDate(next.getDate() + 1);
    const other = [...dayMap.values()].find((d) => d.dateMs === next.getTime());
    if (!day.validTimes || (other && !other.validTimes)) day.driftMs = null;
  }
  const updateNestedDay = (day) => {
    const expected = dayMap.get(day.dateKey);
    for (const k of ['validTimes', 'completeSleep', 'completeAwake', 'driftMs'])
      day[k] = expected[k];
  };
  for (const [, d] of r.history.dayTotals) d.unknownMs = 0;
  for (const w of r.history.weeks) {
    const ds = w.week.days.filter(Boolean);
    ds.forEach(updateNestedDay);
    const sleep = ds.filter((d) => d.completeSleep);
    const timed = ds.filter((d) => d.validTimes);
    w.sleepSamples = sleep.length;
    w.timeSamples = timed.length;
    w.avgSleepMs = mean(sleep.map((d) => d.totalSleepMs));
    w.avgBedMinutes = mean(timed.map((d) => d.bedMinutes));
    w.avgWakeMinutes = mean(timed.map((d) => d.wakeMinutes));
    w.minBedMinutes = timed.length ? Math.min(...timed.map((d) => d.bedMinutes)) : null;
    w.maxBedMinutes = timed.length ? Math.max(...timed.map((d) => d.bedMinutes)) : null;
    w.spreadMinutes = timed.length ? w.maxBedMinutes - w.minBedMinutes : null;
    w.latest = timed.reduce(
      (best, d) => (!best || d.bedMinutes > best.bedMinutes ? d : best),
      null,
    );
    w.drifts = w.drifts.filter((d) => dayMap.get(d.dateKey).driftMs !== null);
    w.avgAbsDriftMs = mean(w.drifts.map((d) => Math.abs(d.driftMs)));
    w.maxDrift = w.drifts.reduce(
      (best, d) => (!best || Math.abs(d.driftMs) > Math.abs(best.driftMs) ? d : best),
      null,
    );
  }
  for (const [, m] of r.history.months) {
    m.cells.forEach((c) => {
      if (c?.day) updateNestedDay(c.day);
    });
    m.recorded.forEach(updateNestedDay);
    const sleep = m.recorded.filter((d) => d.completeSleep),
      timed = m.recorded.filter((d) => d.validTimes);
    m.sleepSamples = sleep.length;
    m.timeSamples = timed.length;
    m.avgSleepMs = mean(sleep.map((d) => d.totalSleepMs));
    m.avgBedMinutes = mean(timed.map((d) => d.bedMinutes));
  }
  for (const [, p] of r.periods) {
    p.period.unknownMs = 0;
    p.period.completeness = p.period.totalMs + p.period.sleepMs > 0 ? 1 : null;
  }
  const ordered = r.trend.map((t) => facts.get(t.id));
  r.trend.forEach((t, i) => {
    t.metricEligibility = eligibility(ordered[i]);
    if (!valid(ordered[i].c) || (ordered[i + 1] && !valid(ordered[i + 1].c))) t.driftMs = null;
  });
  const updateTrend = (t) => {
    const e = r.trend.find((d) => d.id === t.id);
    t.metricEligibility = e.metricEligibility;
    t.driftMs = e.driftMs;
  };
  r.trendWindow.filter(Boolean).forEach(updateTrend);
  r.exports.json.trend.forEach(updateTrend);
  const s = r.trendSummary;
  const main = ordered.filter((f) => valid(f.c)),
    sleep = main.filter((f) => closed(f.c)),
    awake = ordered.filter((f) => closed(f.c));
  s.mainSleepSamples = main.length;
  s.timeSamples = main.length;
  s.sleepSamples = sleep.length;
  s.awakeSamples = awake.length;
  s.avgMainSleepMs = mean(main.map((f) => f.s.mainSleepMs));
  s.avgSleepMs = mean(sleep.map((f) => f.s.totalSleepMs));
  s.avgAwakeMs = mean(awake.map((f) => f.s.awakeMs));
  s.avgSleepMinutes = mean(
    main.map(({ c }) => {
      const m = minutes(c.sleepAtMs);
      return m + (m < 720 ? 1440 : 0);
    }),
  );
  s.avgWakeMinutes = mean(main.map(({ c }) => minutes(c.wakeAtMs)));
  const drifts = r.trend.flatMap((t) => (t.driftMs === null ? [] : [t.driftMs]));
  s.totalOverrunMs = drifts.reduce((n, d) => n + Math.max(0, d), 0);
  s.totalShrinkMs = drifts.reduce((n, d) => n + Math.min(0, d), 0);
  s.overrunStreak = 0;
  s.shrinkStreak = 0;
  for (const d of drifts.toReversed()) {
    if (d > 0 && !s.shrinkStreak) s.overrunStreak++;
    else if (d < 0 && !s.overrunStreak) s.shrinkStreak++;
    else break;
  }
  r.exports.json.trendSummary = structuredClone(s);
  const human = (ms) => {
    const n = Math.floor(Math.abs(ms) / 60000),
      h = Math.floor(n / 60),
      m = n % 60;
    return h ? `${h}h${m ? `${m}m` : ''}` : `${m}m`;
  };
  const signed = (ms) => {
    const n = Math.round(Math.abs(ms) / 60000),
      h = Math.floor(n / 60),
      m = n % 60;
    return `${ms > 0 ? '+' : ms < 0 ? '-' : ''}${h ? `${h}h${m ? `${m}m` : ''}` : `${m}m`}`;
  };
  const suffix = `${s.avgSleepMs === null ? '—' : human(s.avgSleepMs)}（${s.sleepSamples} 个有效样本）`;
  for (let i = 0; i < r.exports.json.cycleSummaries.length; i++) {
    const e = r.exports.json.cycleSummaries[i],
      { c, s: sum } = facts.get(e.cycleId);
    const end = Math.min(asOf, c.closedAtMs ?? asOf),
      post = Math.max(0, end - c.wakeAtMs);
    // Legacy fixtures have no explicit origin field. Use union length of observed segment facts.
    const spans = (c.session?.segments ?? [])
      .map((seg) => [
        Math.max(c.wakeAtMs, seg.startAtMs),
        Math.min(end, seg.endAtMs || end),
        seg.id === `${c.id}:wake-gap`,
      ])
      .filter(([a, b]) => b > a)
      .sort((a, b) => a[0] - b[0]);
    let legacyMs = 0,
      systemGapMs = 0,
      cursor = c.wakeAtMs;
    for (const [a, b, systemGap] of spans) {
      const duration = Math.max(0, b - Math.max(cursor, a));
      if (systemGap) systemGapMs += duration;
      else legacyMs += duration;
      cursor = Math.max(cursor, b);
    }
    const knownMs = sum.totalSleepMs + sum.awakeMs,
      completeness = knownMs > 0 ? 1 : null;
    Object.assign(e, {
      knownMs,
      completeness,
      complete: closed(c),
      mainSleepSource: c.source,
      attribution: {
        legacyMs,
        explicitMs: 0,
        inferredMs: post - legacyMs - systemGapMs,
        systemGapMs,
      },
    });
    const source = `归属完整度：${completeness === null ? '—' : '100%'}；主睡眠来源 ${c.source}；起床后来源：旧记录 ${human(legacyMs)}、明确 0m、推定 ${human(post - legacyMs - systemGapMs)}、系统补齐 ${human(systemGapMs)}。完整度仅表示时间归属；未结束或待确认周期的总睡眠为已知值。`;
    const t = r.trend.find((t) => t.id === c.id);
    let text = r.exports.txt[i];
    text = text.replace('\n\n== 波动与超时 ==', `\n${source}\n\n== 波动与超时 ==`);
    text = text.replace(
      /^累计：超时 .*$/m,
      `累计：超时 ${signed(s.totalOverrunMs)} / 提前 ${signed(s.totalShrinkMs)} / 平均睡眠 ${suffix}`,
    );
    if (t.driftMs === null)
      text = text.replace(
        /^相对参考截止：(?!还没有下一个周期).*$/m,
        '相对参考截止：还没有下一个周期，无法计算（等下一次录入后自动补上）',
      );
    r.exports.txt[i] = text;
    const blocks = r.exports.pdfBlocks[i];
    const idx = blocks.findIndex((b) => b.kind === 'h2' && b.text === '波动与超时');
    blocks.splice(idx, 0, { kind: 'para', text: source });
    const metric = blocks.find((b) => b.text?.startsWith('累计：超时 '));
    metric.text = `累计：超时 ${signed(s.totalOverrunMs)}，提前 ${signed(s.totalShrinkMs)}，平均睡眠 ${suffix}`;
    if (t.driftMs === null) {
      const j = blocks.findIndex((b) => b.kind === 'row' && b.text?.startsWith('相对参考截止'));
      if (j >= 0) blocks[j] = { kind: 'para', text: '相对参考截止：还没有下一个周期，无法计算' };
    }
  }
  if (r.prContracts) {
    const p = r.prContracts;
    const dateFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const date = (ms) => dateFmt.format(ms);
    const increment = (k) => {
      let d = new Date(k + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + 1);
      return d.toISOString().slice(0, 10);
    };
    const midnight = (k) => {
      let t = Date.parse(k + 'T00:00:00Z');
      for (let j = 0; j < 2; j++) {
        const delta =
          (Date.parse(date(t) + 'T00:00:00Z') - Date.parse(k + 'T00:00:00Z')) / 60000 + minutes(t);
        t -= delta * 60000;
      }
      return t;
    };
    const all = old.parsed.cycles,
      first = date(Math.min(...all.map((c) => c.wakeAtMs))),
      last = date(Math.max(...all.map((c) => c.wakeAtMs)));
    function preview(expected, start, end) {
      const dailyCoverage = [];
      for (let k = start; k <= end; k = increment(k)) {
        const from = midnight(k),
          to = Math.min(midnight(increment(k)), asOf);
        const ids = all.filter((c) => date(c.wakeAtMs) === k).map((c) => c.id);
        const covered = all.some(
          (c) => c.sleepAtMs < to && Math.min(c.closedAtMs ?? asOf, asOf) > from,
        );
        dailyCoverage.push({
          dateKey: k,
          status:
            k > date(asOf)
              ? 'future'
              : k < first
                ? 'not-started'
                : ids.length
                  ? 'recorded'
                  : k === date(asOf)
                    ? 'today-entry'
                    : 'missing',
          covered,
          unknownMs: 0,
          cycleIds: ids,
        });
      }
      const missingDays = dailyCoverage.filter((d) => d.status === 'missing').length;
      Object.assign(expected, {
        dailyCoverage,
        missingDays,
        unknownMs: 0,
        completeness: expected.totalSleepMs + expected.awakeMs > 0 ? 1 : null,
        sleepSamples: expected.cycles.filter((c) => valid(c) && closed(c)).length,
        hasInformation: expected.cycles.length > 0 || missingDays > 0,
      });
    }
    preview(p.preview, first, last);
    preview(p.exact, first, first);
    preview(p.missing, '2000-01-01', '2000-01-01');
    const coverage = `日期覆盖：${p.preview.missingDays} 天待补录或部分记录；周期内待确认 0m；周期归属完整度 100%；总睡眠有效样本 ${p.preview.sleepSamples} 个。`;
    const gaps = p.preview.dailyCoverage
      .filter((d) => d.status === 'missing')
      .map((d) => `${d.dateKey} 待补录${d.covered ? '；有跨日已知记录' : ''}`);
    const [txt, json, pdf] = p.files;
    const paragraphs = txt.text.split('\n\n');
    // Preserve the independently rendered range header; only replace the
    // independently verified per-cycle sections and append the coverage note.
    txt.text = [
      ...paragraphs.slice(0, 3),
      coverage,
      ...gaps,
      ...p.preview.cycles.map((c) =>
        r.exports.txt[all.findIndex((x) => x.id === c.id)].replace(
          '相对参考截止：还没有下一个周期，无法计算（等下一次录入后自动补上）',
          '相对参考截止：所选范围内没有下一周期，无法计算',
        ),
      ),
    ].join('\n\n');
    json.text = {
      ...r.exports.json,
      cycles: p.preview.cycles,
      cycleSummaries: p.preview.cycles.map((c) => ({
        ...r.exports.json.cycleSummaries.find((s) => s.cycleId === c.id),
        unknownMs: 0,
      })),
      schemaVersion: 4,
      statisticsVersion: 2,
      exportScope: 'range',
      exportRange: json.text.exportRange,
      dailyCoverage: p.preview.dailyCoverage,
    };
    pdf.blocks = [
      ...pdf.blocks.slice(0, 3),
      { kind: 'para', text: coverage },
      ...gaps.map((text) => ({ kind: 'para', text })),
      ...p.preview.cycles.flatMap((c) =>
        r.exports.pdfBlocks[all.findIndex((x) => x.id === c.id)].map((b) =>
          b.text === '相对参考截止：还没有下一个周期，无法计算'
            ? { ...b, text: '相对参考截止：所选范围内没有下一周期，无法计算' }
            : b,
        ),
      ),
    ];
  }
  return r;
}

// Field paths use only a controlled vocabulary; arrays and dynamic map keys are
// anonymized. Array order is significant; plain object property order is not.
function compare(a, b, approvedSchema4 = false, comparisonCapture = undefined) {
  // Q25–34: derive approved expectations from the independent baseline's facts,
  // not from the candidate. Compare the complete transformed result below.
  if (approvedSchema4 && a.parsed)
    a = expectedStatisticsV2(a, comparisonCapture?.asOfMs, comparisonCapture?.zone);
  const counts = {};
  function add(path, type) {
    const key = `${path || 'root'}:${type}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  function visit(x, y, path) {
    if (isDeepStrictEqual(x, y)) return;
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) add(path, 'length');
      for (let i = 0; i < Math.min(x.length, y.length); i++) visit(x[i], y[i], `${path}[]`);
    } else if (
      x &&
      y &&
      typeof x === 'object' &&
      typeof y === 'object' &&
      !Array.isArray(x) &&
      !Array.isArray(y)
    ) {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
        const next = `${path}.${fields.has(k) ? k : '<field>'}`;
        // Schema-4 additions are explicitly checked, not wildcard-filtered.
        // The baseline self-test still compares old versus old without exemptions.
        if (approvedSchema4 && !Object.hasOwn(x, k) && Object.hasOwn(y, k)) {
          if (
            k === 'unknownMs' &&
            y[k] === 0 &&
            (path === '.summaries[].summary' ||
              path === '.summaries[].<field>' ||
              path === '.exports.json.cycleSummaries[]')
          )
            continue;
          if (k === 'statisticsVersion' && path === '.exports.json' && y[k] === 2) continue;
          if (k === 'schemaVersion' && path === '.backupResult.result' && y[k] >= 1 && y[k] <= 3)
            continue;
          if (
            k === 'capturedAtMs' &&
            path === '.backupResult.result' &&
            y[k] === comparisonCapture?.exportedAtMs
          )
            continue;
        }
        if (
          approvedSchema4 &&
          k === 'schemaVersion' &&
          x[k] === 3 &&
          y[k] === 4 &&
          ['.parsed', '.exports.json', '.restores[].result', '.operations[]'].includes(path)
        )
          continue;
        if (
          approvedSchema4 &&
          k === 'avgSleepMs' &&
          x[k] === 0 &&
          y[k] === null &&
          x.days === 0 &&
          y.days === 0 &&
          ['.trendSummary', '.exports.json.trendSummary'].includes(path)
        )
          continue;
        if (!Object.hasOwn(x, k) || !Object.hasOwn(y, k)) add(next, 'presence');
        else visit(x[k], y[k], next);
      }
    } else add(path, `${x === null ? 'null' : typeof x}/${y === null ? 'null' : typeof y}`);
  }
  visit(a, b, '');
  return counts;
}

function total(counts) {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}
function preservation(text, result) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { accepted: false };
  }
  if (!result.parsed) return { accepted: false };
  const after = result.parsed;
  const count = {
    accepted: true,
    cycles: raw.cycles.length,
    segments: 0,
    removedInvalidOrDuplicate: 0,
    addedWakeGaps: 0,
    unexpectedAdded: 0,
    fieldChanges: {},
    catalogChanges: {},
  };
  const change = (target, key) => {
    target[key] = (target[key] ?? 0) + 1;
  };
  for (const c of raw.cycles) {
    const next = after.cycles.find((n) => n.id === c.id);
    if (!next) {
      change(count.fieldChanges, 'cycleMissing');
      continue;
    }
    if (c.session && !next.session) change(count.fieldChanges, 'sessionMissing');
    for (const key of ['id', 'status', 'startedAtMs'])
      if (
        Object.hasOwn(c.session ?? {}, key) &&
        !isDeepStrictEqual(c.session[key], next.session?.[key])
      )
        change(count.fieldChanges, `session.${key}`);
    for (const key of [
      'sleepAtMs',
      'wakeAtMs',
      'timeZone',
      'sleepDurationMs',
      'awakeBudgetMs',
      'targetAtMs',
      'sleepMetrics',
      'screenshotPath',
      'source',
      'closedAtMs',
      'flags',
      'createdAtMs',
      'updatedAtMs',
    ]) {
      if (Object.hasOwn(c, key) && !isDeepStrictEqual(c[key], next[key]))
        change(count.fieldChanges, key);
    }
    const valid = new Map();
    for (const s of c.session?.segments ?? []) {
      count.segments++;
      if (
        !s.id ||
        !Number.isFinite(s.startAtMs) ||
        !(s.endAtMs === 0 || s.endAtMs > s.startAtMs) ||
        valid.has(s.id)
      )
        count.removedInvalidOrDuplicate++;
      else valid.set(s.id, s);
    }
    for (const s of valid.values()) {
      const n = next.session?.segments.find((v) => v.id === s.id);
      if (!n) {
        change(count.fieldChanges, 'segmentMissing');
        continue;
      }
      for (const key of ['startAtMs', 'endAtMs', 'note', 'source', 'category', 'splitFromId']) {
        const expected =
          key === 'category'
            ? (s[key] ?? 'unclassified')
            : key === 'note' && typeof s[key] !== 'string'
              ? ''
              : s[key];
        if (!isDeepStrictEqual(expected, n[key])) change(count.fieldChanges, key);
      }
    }
    for (const n of next.session?.segments ?? [])
      if (!valid.has(n.id)) {
        if (n.id === `${c.id}:wake-gap`) count.addedWakeGaps++;
        else count.unexpectedAdded++;
      }
  }
  for (const c of raw.settings?.categories ?? []) {
    const n = after.settings.categories.find((v) => v.id === c.id);
    if (!n) {
      change(count.catalogChanges, 'missing');
      continue;
    }
    for (const key of ['name', 'archived', 'color', 'parentId'])
      if (!isDeepStrictEqual(c[key], n[key])) change(count.catalogChanges, key);
  }
  if (after.cycles.length !== raw.cycles.length) change(count.fieldChanges, 'cycleCount');
  return count;
}

// Shifting the as-of must be detected through the open segment's dynamic summary,
// not merely the export timestamp. On the real old-worker output a one-hour shift
// grows both awake time and the open segment's category time by exactly one hour,
// and `compare` must record those summary fields as differences.
function openSegmentShift(before, after, diff) {
  const cycles = before.parsed?.cycles ?? [];
  const index = cycles.findIndex((c) => (c.session?.segments ?? []).some((s) => !s.endAtMs));
  if (index < 0) return { found: false, detected: false };
  const cycle = cycles[index];
  const open = cycle.session.segments.find((s) => !s.endAtMs);
  const category = open.category ?? 'unclassified';
  const from = before.summaries[index]?.summary;
  const to = after.summaries[index]?.summary;
  if (!from || !to) return { found: true, detected: false };
  const keys = Object.keys(diff);
  const detected =
    keys.some(
      (k) => k.startsWith('.summaries[].summary.') && k.endsWith('.awakeMs:number/number'),
    ) && keys.some((k) => k.startsWith('.summaries[].summary.categoryMs.'));
  return {
    found: true,
    cycleId: cycle.id,
    category,
    awakeDelta: to.awakeMs - from.awakeMs,
    categoryDelta: (to.categoryMs[category] ?? 0) - (from.categoryMs[category] ?? 0),
    detected,
  };
}

function selfTest() {
  const before = execute('baseline', V3, zones[0], N);
  const same = compare(before, execute('baseline', V3, zones[0], N));
  const results = { oldVsOld: total(same), perturbations: {} };
  const mutations = {
    note: (d) => {
      d.cycles[0].session.segments[0].note += '改变';
    },
    source: (d) => {
      d.cycles[0].session.segments[0].source = 'app';
    },
    endAtMs: (d) => {
      d.cycles[0].session.segments[3].endAtMs += 1;
    },
    category: (d) => {
      d.cycles[0].session.segments[0].category = 'daily';
    },
    parentId: (d) => {
      d.settings.categories.find((c) => c.id === 'cat-study').parentId = 'daily';
    },
    now: () => {},
  };
  let shifted;
  for (const [name, mutate] of Object.entries(mutations)) {
    const d = JSON.parse(V3);
    mutate(d);
    const after = execute(
      'baseline',
      JSON.stringify(d),
      zones[0],
      name === 'now' ? N + 3_600_000 : N,
    );
    const diff = compare(before, after);
    results.perturbations[name] = total(diff);
    if (name === 'now') shifted = { after, diff };
  }
  const open = openSegmentShift(before, shifted.after, shifted.diff);
  results.openSegment = open;
  // Negative controls exercise the approved transformation itself: a wrong
  // eligibility or extra field must fail even when approved deltas are active.
  const approved = expectedStatisticsV2(before, N, zones[0]);
  const changed = structuredClone(approved);
  changed.trend[0].metricEligibility.totalSleepMs += 1;
  results.perturbations.approvedEligibility = total(
    compare(before, changed, true, { asOfMs: N, zone: zones[0] }),
  );
  const extra = structuredClone(approved);
  extra.exports.json.cycleSummaries[0].arbitraryField = true;
  results.perturbations.unapprovedField = total(compare(approved, extra));
  const passed =
    results.oldVsOld === 0 &&
    Object.values(results.perturbations).every((v) => v > 0) &&
    open.found === true &&
    open.awakeDelta === 3_600_000 &&
    open.categoryDelta === 3_600_000 &&
    open.detected === true;
  console.log(JSON.stringify({ passed, ...results }, null, 2));
  return passed;
}

function syntheticCases() {
  const cases = [1, 2, 3].map((n) => ({ name: `schema-${n}`, text: readFixture(n), now: N }));
  const add = (name, mutate, now = N, onlyZone) => {
    const d = JSON.parse(V3);
    mutate(d);
    cases.push({ name, text: JSON.stringify(d), now, onlyZone });
  };
  add('reverse', (d) => d.cycles.reverse());
  add('empty', (d) => {
    d.cycles = [];
  });
  add('open-nap', (d) => {
    d.cycles[3].session.segments[2].category = 'sleep';
  });
  add('damaged-segments', (d) => {
    const s = d.cycles[0].session.segments;
    s[0].startAtMs += 60_000;
    s.push({ ...s[0], note: '第二份' });
    s.push({ ...s[1], id: 'zero', endAtMs: s[1].startAtMs });
    s.reverse();
  });
  add('overlap', (d) => {
    d.cycles[0].session.segments[2].startAtMs -= 3_600_000;
  });
  add('future-schema', (d) => {
    d.schemaVersion = 99;
  });
  add('duplicate-cycle', (d) => {
    d.cycles.push(d.cycles[0]);
  });
  add('wide-parser', (d) => {
    d.cycles[0].sleepDurationMs = 1;
    d.cycles[0].sleepAtMs = d.cycles[0].wakeAtMs - 1;
  });
  cases.push({ name: 'bad-json', text: '{', now: N });
  // Non-ongoing leap-year comparison and DST trend-window baseline limitations.
  function at(d, date) {
    const c = d.cycles[0],
      wake = Date.parse(date),
      delta = wake - c.wakeAtMs;
    for (const k of [
      'sleepAtMs',
      'wakeAtMs',
      'closedAtMs',
      'targetAtMs',
      'createdAtMs',
      'updatedAtMs',
    ])
      c[k] += delta;
    c.session.startedAtMs += delta;
    for (const s of c.session.segments) {
      s.startAtMs += delta;
      s.endAtMs += delta;
    }
    d.cycles = [c];
  }
  add('leap-year', (d) => at(d, '2024-01-01T07:00:00+08:00'), N, 'Asia/Shanghai');
  add(
    'spring-dst',
    (d) => at(d, '2026-03-08T07:00:00-04:00'),
    Date.parse('2026-03-09T12:00:00-04:00'),
    'America/New_York',
  );
  return cases;
}

function main() {
  const argv = process.argv.slice(2);
  const latestMain = argv.length === 1 && argv[0] === '--main-baseline';
  if (latestMain) argv.length = 0;
  if (argv.length === 1 && argv[0] === '--self-test') return selfTest();
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (
      !['--backup', '--now', '--tz'].includes(argv[i]) ||
      !argv[i + 1] ||
      Object.hasOwn(options, argv[i])
    )
      throw new Error(
        'Invalid option; use --self-test or --backup <absolute path> --now <epochMs> --tz <zone>',
      );
    options[argv[i]] = argv[i + 1];
  }
  const backup = options['--backup'];
  if (!backup && argv.length) throw new Error('Options require explicit --backup');
  let work;
  if (backup) {
    const now = Number(options['--now']),
      zone = options['--tz'];
    if (!isAbsolute(backup) || !Number.isSafeInteger(now) || now <= 0 || !zones.includes(zone))
      throw new Error('Private input requires absolute path, explicit epoch and supported TZ');
    let text;
    try {
      text = readFileSync(backup, 'utf8');
    } catch {
      throw new Error('Private backup unavailable');
    }
    // Require the explicit as-of to be at least as recent as all input time boundaries.
    const raw = JSON.parse(text);
    if (!Array.isArray(raw?.cycles)) throw new Error('Private backup missing cycles');
    for (const c of raw.cycles) {
      const times = [
        c.sleepAtMs,
        c.wakeAtMs,
        c.closedAtMs,
        c.createdAtMs,
        c.updatedAtMs,
        ...(c.session?.segments ?? []).flatMap((s) => [s.startAtMs, s.endAtMs]),
      ];
      if (times.some((t) => typeof t === 'number' && t > now))
        throw new Error('As-of predates record boundaries');
    }
    work = [{ name: 'private', text, now, onlyZone: zone }];
  } else work = syntheticCases();
  let passed = true;
  const results = [];
  for (const item of work)
    for (const zone of item.onlyZone ? [item.onlyZone] : zones.slice(0, 2)) {
      const contracts = latestMain && item.name === 'schema-3';
      const old = execute(
          latestMain ? 'main-baseline' : 'baseline',
          item.text,
          zone,
          item.now,
          contracts,
        ),
        candidate = execute('candidate', item.text, zone, item.now, contracts);
      let inputCapture;
      try {
        inputCapture = JSON.parse(item.text).exportedAtMs;
      } catch {
        /* malformed input */
      }
      const diff = compare(old, candidate, true, {
        exportedAtMs: inputCapture,
        asOfMs: item.now,
        zone,
      });
      const oldPreservation = preservation(item.text, old);
      const preserved = preservation(item.text, candidate);
      const equal = total(diff) === 0;
      const boundaryChecks = candidate.timeChecks;
      const wakeDateOk =
        !boundaryChecks ||
        boundaryChecks.wakeDate === (zone === 'Asia/Shanghai' ? '2026-11-09' : '2026-11-08');
      const restoreInputsUnchanged =
        !boundaryChecks || (boundaryChecks.rawBackupUnchanged && boundaryChecks.localUnchanged);
      const dstObserved =
        item.name !== 'spring-dst' ||
        (boundaryChecks.localDayBefore === Date.parse('2026-03-08T00:00:00-05:00') &&
          boundaryChecks.twoDayTrend.every((v) => v === null));
      // Report only aggregate data. A changed DST behavior is a baseline difference,
      // not an approved correction. Private actual positive records must be retained.
      const preservationOk =
        !backup ||
        (preserved.accepted &&
          preserved.unexpectedAdded === 0 &&
          Object.values(preserved.fieldChanges).every((n) => n === 0) &&
          !preserved.catalogChanges.missing &&
          isDeepStrictEqual(oldPreservation.catalogChanges, preserved.catalogChanges));
      if (!equal || !wakeDateOk || !restoreInputsUnchanged || !dstObserved || !preservationOk)
        passed = false;
      results.push({
        case: item.name,
        timezone: zone,
        nowMs: item.now,
        equal,
        differences: diff,
        oldPreservation,
        preservation: preserved,
        wakeDateOk,
        restoreInputsUnchanged,
        dstObserved,
        preservationOk,
      });
    }
  if (backup) {
    const unchanged = readFileSync(backup, 'utf8') === work[0].text;
    if (!unchanged) passed = false;
    results.push({ privateOriginalUnchanged: unchanged });
  }
  console.log(JSON.stringify({ passed, results }, null, 2));
  return passed;
}
try {
  process.exitCode = main() ? 0 : 1;
} catch (e) {
  // A second read can fail with a private pathname in the native error.
  console.error(
    privateMode
      ? 'Private differential check failed (no input details emitted)'
      : e instanceof Error
        ? e.message
        : 'Differential check failed',
  );
  process.exitCode = 1;
}
