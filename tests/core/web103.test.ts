import { describe, expect, it } from 'vitest';
import {
  buildBackupJson,
  buildRestoredData,
  closeCycle,
  defaultData,
  parseDataText,
  readRestoreBackup,
  updateCycle,
} from '../../src/application/index';
import {
  closeForNextSleep,
  DEFAULT_SLEEP_ANCHOR,
  findOverrunSegments,
  repairOverrunSegments,
  sleepAnchorState,
} from '../../src/modules/time-tracking/index';
import {
  changeValueTiers,
  defaultValueTiers,
  resolveValueTier,
} from '../../src/modules/classification/index';
import {
  bucketSleepTotals,
  buildCategoryPeriod,
  tierTrend,
  valueComposition,
  type CategoryDayTotal,
} from '../../src/modules/analytics/index';
import { H, golden, makeCycle, makeSegment } from '../fixtures/synthetic';

const minute = 60000;
const wake = new Date(2026, 10, 6, 8).getTime();
const close = new Date(2026, 10, 7, 0, 53).getTime();
const end = new Date(2026, 10, 7, 9, 57).getTime();
const normal = makeSegment('normal', 1, wake, close - H);
const tail = {
  ...makeSegment('tail', 2, close - H, end, 'daily', '合成备注'),
  splitFromId: 'origin',
};
const overrun = makeCycle('2026-11-06', wake, 8 * H, close, [normal, tail]);

describe('越界尾段', () => {
  it('读取不静默修正，按实际越界 9 小时 4 分预览，保留原段身份和备注', () => {
    const data = { ...defaultData(), cycles: [overrun] };
    const loaded = parseDataText(JSON.stringify(data))!;
    expect(loaded.cycles).toEqual([overrun]);
    expect(findOverrunSegments(loaded.cycles)).toEqual([
      {
        cycleId: '2026-11-06',
        wakeAtMs: wake,
        closedAtMs: close,
        segment: tail,
        overrunMs: 9 * H + 4 * minute,
        repairedMs: H,
      },
    ]);
    const fixed = repairOverrunSegments(loaded.cycles);
    expect(fixed[0].session!.segments).toEqual([normal, { ...tail, endAtMs: close }]);
    expect(loaded.cycles[0]).toEqual(overrun);
    expect(findOverrunSegments(fixed)).toEqual([]);
    expect(repairOverrunSegments(fixed)[0]).toBe(fixed[0]);
  });
  it('关闭、补录与直接改结束时间共同裁掉整段越界、零长段和多余开放段', () => {
    const after = makeSegment('outside', 3, close + H, close + 2 * H);
    const open = makeCycle('open', wake, 8 * H, null, [
      normal,
      tail,
      after,
      makeSegment('edge', 4, close, 0),
      makeSegment('zero', 5, close - 1, close - 1),
    ]);
    const data = { ...defaultData(), cycles: [open] };
    expect(repairOverrunSegments([open])[0]).toBe(open);
    for (const result of [
      closeForNextSleep(open, close, end),
      closeCycle(data, open.id, close, end).cycles[0],
      updateCycle(data, open.id, { closedAtMs: close }, end).cycles[0],
    ]) {
      expect(result.session).toMatchObject({
        status: 'ended',
        segments: [normal, { ...tail, endAtMs: close }],
      });
    }
    const closed = makeCycle('closed', wake, 8 * H, close, [normal, tail, after]);
    expect(findOverrunSegments([closed])[1]).toMatchObject({ repairedMs: 0, overrunMs: H });
    expect(repairOverrunSegments([closed])[0].session!.segments).toHaveLength(2);
    expect(() => closeCycle(data, open.id, wake - 1)).toThrow('早于起床');
  });
  it('历史修正只处理预览中的片段，不封口未列出的开放段', () => {
    const pending = makeSegment('pending', 3, close - 1, 0);
    const mixed = makeCycle('mixed', wake, 8 * H, close, [normal, tail, pending]);
    const [fixed] = repairOverrunSegments([mixed]);
    expect(fixed.session!.segments).toEqual([normal, { ...tail, endAtMs: close }, pending]);
    expect(fixed.session!.status).toBe(mixed.session!.status);
  });
});

describe('入睡目标', () => {
  const localTime = (day: number, hour: number, minutes: number) =>
    new Date(2026, 10, day, hour, minutes).getTime();
  it('仅今晚调整跨午夜有效，下一晚恢复常用目标', () => {
    const data = defaultData();
    const { night } = sleepAnchorState(localTime(6, 23, 0));
    data.settings.sleepAnchor!.tonight = { night, targetTime: '00:15' };
    const anchor = parseDataText(JSON.stringify(data))!.settings.sleepAnchor!;
    expect(sleepAnchorState(localTime(7, 0, 5), anchor)).toMatchObject({
      targetTime: '00:15',
      minutes: 10,
    });
    expect(sleepAnchorState(localTime(7, 20, 0), anchor)).toMatchObject({
      targetTime: '23:30',
      minutes: 210,
    });
  });
  it('进入提醒区间、到点和跨午夜后保持同一目标', () => {
    expect(sleepAnchorState(localTime(6, 22, 59))).toMatchObject({ phase: 'before', minutes: 31 });
    expect(sleepAnchorState(localTime(6, 23, 0))).toMatchObject({ phase: 'soon', minutes: 30 });
    expect(sleepAnchorState(localTime(6, 23, 30))).toMatchObject({ phase: 'soon', minutes: 0 });
    expect(sleepAnchorState(localTime(7, 0, 5))).toMatchObject({ phase: 'late', minutes: 35 });
    expect(sleepAnchorState(localTime(7, 8, 0), DEFAULT_SLEEP_ANCHOR, wake)).toMatchObject({
      phase: 'late',
      minutes: 510,
    });
  });
  it('凌晨目标从前一晚计时，关闭提醒和损坏偏好均可读回', () => {
    const anchor = { ...DEFAULT_SLEEP_ANCHOR, targetTime: '00:20' };
    expect(sleepAnchorState(localTime(6, 23, 50), anchor)).toMatchObject({
      phase: 'soon',
      minutes: 30,
    });
    expect(sleepAnchorState(localTime(7, 0, 25), anchor)).toMatchObject({
      phase: 'late',
      minutes: 5,
    });
    const data = defaultData();
    data.settings.sleepAnchor = { ...anchor, targetTime: '32:70', enabled: false };
    const prefs = parseDataText(JSON.stringify(data))!.settings.sleepAnchor!;
    expect(prefs.targetTime).toBe('23:30');
    expect(sleepAnchorState(wake, prefs).phase).toBe('off');
  });
});

describe('时间价值', () => {
  it('先按细分覆盖分档，再按所属大类汇总，档内占比合计 100%', () => {
    const { categories } = changeValueTiers(golden().settings, {
      kind: 'map',
      categoryId: 'cat-study',
      valueTierId: 'necessary',
    });
    const chart = valueComposition({ work: H, 'cat-study': 2 * H, daily: H }, 4 * H, categories);
    expect(chart.rows[0].groups).toEqual([{ id: 'work', name: '工作', ms: H, percent: 100 }]);
    expect(chart.rows[1].groups).toEqual([
      { id: 'work', name: '工作', ms: 2 * H, percent: 67 },
      { id: 'daily', name: '日常', ms: H, percent: 33 },
    ]);
    expect(chart.rows[4].groups).toEqual([
      { id: 'sleep', name: '主睡眠与补觉', ms: 4 * H, percent: 100 },
    ]);
    expect(
      valueComposition({ work: H, 'cat-study': 2 * H }, 0, golden().settings.categories).rows[0]
        .groups,
    ).toEqual([{ id: 'work', name: '工作', ms: 3 * H, percent: 100 }]);
  });

  it.each(['week', 'month', 'year'] as const)(
    '%s 单档按期汇总后除以清醒与睡眠合计，区分零投入与无记录',
    (mode) => {
      const dayTotals = new Map<string, CategoryDayTotal>([
        ['2026-11-09', { categoryMs: { work: 2 * H, 'cat-study': H }, totalMs: 3 * H, sleepMs: H }],
        ['2026-11-10', { categoryMs: { daily: 4 * H }, totalMs: 4 * H, sleepMs: 4 * H }],
        ['2026-11-11', { categoryMs: {}, totalMs: 0, sleepMs: 3 * H }],
      ]);
      const anchor = new Date(2026, 10, 12).getTime();
      const period = buildCategoryPeriod(new Map(), mode, anchor, anchor, dayTotals);
      const sleep = bucketSleepTotals(period, dayTotals);
      const categories = golden().settings.categories;
      const high = tierTrend(period, sleep, 'high', categories);
      const recovery = tierTrend(period, sleep, 'recovery', categories);
      expect(high).toHaveLength(mode === 'year' ? 12 : mode === 'week' ? 7 : 30);
      expect(recovery.reduce((sum, point) => sum + point.ms, 0)).toBe(8 * H);
      if (mode === 'year') {
        expect(high[10]).toEqual({ ms: 3 * H, percent: 20 });
        expect(recovery[10].percent).toBeCloseTo(800 / 15);
      } else {
        const first = mode === 'week' ? 0 : 8;
        expect(high.slice(first, first + 3)).toEqual([
          { ms: 3 * H, percent: 75 },
          { ms: 0, percent: 0 },
          { ms: 0, percent: 0 },
        ]);
        expect(recovery[first + 2].percent).toBe(100);
      }
      expect(high.at(-1)).toEqual({ ms: 0, percent: null });
      const tiers = defaultValueTiers().filter((tier) => tier.id !== 'high');
      expect(tierTrend(period, sleep, '', categories, tiers)).toEqual(high);
    },
  );
  it('老目录按大类推断，子类可覆盖或重新继承，系统映射可往返', () => {
    const original = golden();
    const categories = original.settings.categories;
    expect(resolveValueTier('cat-study', categories)?.id).toBe('high');
    expect(resolveValueTier('daily', categories)?.id).toBe('necessary');
    expect(resolveValueTier('sleep', categories)?.id).toBe('recovery');
    expect(resolveValueTier('unclassified', categories)?.id).toBe('low');
    expect(resolveValueTier('game', [{ id: 'game', name: '游戏', archived: false }])?.id).toBe(
      'leisure',
    );
    const parent = changeValueTiers(original.settings, {
      kind: 'map',
      categoryId: 'work',
      valueTierId: 'necessary',
    });
    const child = changeValueTiers(parent, {
      kind: 'map',
      categoryId: 'cat-study',
      valueTierId: 'leisure',
    });
    expect(resolveValueTier('cat-study', child.categories)?.id).toBe('leisure');
    const reset = changeValueTiers(child, {
      kind: 'map',
      categoryId: 'cat-study',
      valueTierId: null,
    });
    expect(resolveValueTier('cat-study', reset.categories)?.id).toBe('necessary');
    const mapped = changeValueTiers(reset, {
      kind: 'map',
      categoryId: 'sleep',
      valueTierId: 'high',
    });
    mapped.valueTiers[0].name = '重点';
    const settings = { ...original.settings, ...mapped };
    const backup = readRestoreBackup(JSON.parse(buildBackupJson(original.cycles, settings)));
    const restored = buildRestoredData(original, backup, 'overwrite', {
      sleep: 'backup',
      work: 'backup',
    });
    expect(restored.settings).toEqual(settings);
    expect(original).toEqual(golden());
  });
  it('新建、改名改色、排序、归档、恢复、模板与删除均不丢失时间', () => {
    const base = defaultData().settings;
    const id = 'focus';
    const added = changeValueTiers(base, { kind: 'add', id, name: '专注', color: '#aabbcc' });
    const edited = changeValueTiers(added, { kind: 'edit', id, name: '阅读', color: '#123456' });
    const moved = changeValueTiers(edited, { kind: 'up', id });
    expect(moved.valueTiers[4]).toEqual({ id, name: '阅读', color: '#123456', order: 4 });
    const mapped = changeValueTiers(moved, { kind: 'map', categoryId: 'work', valueTierId: id });
    const archived = changeValueTiers(mapped, { kind: 'archive', id });
    expect(resolveValueTier('work', archived.categories, archived.valueTiers)?.id).toBe('high');
    const active = changeValueTiers(archived, { kind: 'restore', id });
    const preset = changeValueTiers(active, { kind: 'preset', template: 'steady' });
    expect(preset.valueTiers.slice(0, 5)).toEqual(defaultValueTiers('steady'));
    expect(resolveValueTier('work', preset.categories, preset.valueTiers)?.id).toBe(id);
    const removed = changeValueTiers(preset, { kind: 'delete', id });
    expect(removed.categories).toEqual(base.categories);
    const noHigh = changeValueTiers(removed, { kind: 'delete', id: 'high' });
    const chart = valueComposition({ work: H, daily: H }, H, noHigh.categories, noHigh.valueTiers);
    expect(chart.totalMs).toBe(3 * H);
    expect(chart.rows.at(-1)).toMatchObject({ name: '未映射', ms: H });
    expect(chart.rows.reduce((sum, row) => sum + row.percent, 0)).toBe(100);
    expect(base.valueTiers).toEqual(defaultValueTiers());
  });
});
