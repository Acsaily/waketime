import { describe, expect, it } from 'vitest';
import {
  axisLabel,
  buildBoard,
  buildCategoryPeriod,
  buildDayMetrics,
  measureValue,
  type BoardFocus,
  type Grain,
  type Measure,
  type StatsLevel,
  type StatsMode,
} from '../../src/modules/analytics/index';
import { defaultValueTiers } from '../../src/modules/classification/index';
import type { Cycle } from '../../src/modules/time-tracking/index';
import { H, segment } from '../fixtures';
import { boardWeek, january, recordedDay } from '../fixtures/bl24';

function board({
  mode = 'week',
  grain = 'day',
  measure = 'total',
  focus = {},
  level = 'parent',
  cycles = boardWeek().cycles,
  now = boardWeek().now,
  valueTiers = defaultValueTiers(),
}: {
  mode?: StatsMode;
  grain?: Grain;
  measure?: Measure;
  focus?: BoardFocus;
  level?: StatsLevel;
  cycles?: Cycle[];
  now?: number;
  valueTiers?: ReturnType<typeof defaultValueTiers>;
} = {}) {
  const days = buildDayMetrics(cycles, now);
  const period = buildCategoryPeriod(days, mode, january(1), now);
  const { categories } = boardWeek();
  return buildBoard(days, period, now, { categories, valueTiers }, grain, measure, focus, level);
}

describe('BL-24 统一度量与周期', () => {
  it.each([
    ['total', 4 * H, 6 * H, 3 * H, 5 * H],
    ['average', 2 * H, 3 * H, 1.5 * H, 2.5 * H],
    ['share', 16, 60, 16 - 100 / 28, 60 - 100 / 12],
  ] as const)(
    '%s 按实录天数、全量时间和所列分类分别计算环比',
    (measure, high, work, highDelta, workDelta) => {
      const result = board({ measure });
      expect(result.whole).toMatchObject({ days: 2, capacity: 7, full: 25 * H });
      expect(result.before).toMatchObject({ days: 2, capacity: 7, full: 28 * H });
      expect(result.shareTotal).toBe(10 * H);
      const tier = result.layers('tier').find((row) => row.id === 'high')!;
      expect(tier).toMatchObject({ value: high, average: 2 * H, percent: 16 });
      expect(tier.delta).toBeCloseTo(highDelta);
      expect(result.shares[0]).toMatchObject({ id: 'work', value: work, percent: 60 });
      expect(result.shares[0].delta).toBeCloseTo(workDelta);
    },
  );

  it('进行中只取上期同期，未来和零时长日不算记录，真实零投入与空白分开', () => {
    const cycles = [...boardWeek().cycles, recordedDay(2, 0), recordedDay(3, 7, ['daily', 1])];
    const result = board({ cycles, now: january(3, 12), focus: { tier: 'high' } });
    expect(result.coverage).toMatchObject({ days: 2, capacity: 7, full: 24 * H });
    expect(result.before).toMatchObject({ days: 1, capacity: 3, full: 16 * H });
    expect(result.series('bars', 'tier').map((point) => point.value)).toEqual([
      4 * H,
      null,
      0,
      null,
      null,
      null,
      null,
    ]);
    expect(result.layers('tier').find((row) => row.id === 'high')?.rest).toBeNull();
  });

  it('无记录时三种口径都为空，筛选后分母为零时占比不可算', () => {
    const empty = board({ cycles: [] });
    for (const unit of ['total', 'average', 'share'] as const) {
      expect(measureValue(0, empty.whole, unit)).toBeNull();
    }
    expect(empty.shares).toEqual([]);
    expect(empty.layers('tier').every((row) => row.delta === null)).toBe(true);
    const onlySleep = board({ cycles: [recordedDay(1, 8)], measure: 'share' });
    expect(onlySleep.series('bars', 'root')[0]).toMatchObject({ value: 0, sleep: 100 });
    expect(measureValue(0, { ...onlySleep.whole, full: 0 }, 'share')).toBeNull();
  });

  it('月按天保留 31 根柱，稀疏刻度不影响首尾数据', () => {
    const result = board({
      mode: 'month',
      now: january(32),
      cycles: [recordedDay(1, 7, ['work', 2]), recordedDay(31, 8, ['daily', 3])],
    });
    const bars = result.series('bars', 'root');
    expect(bars).toHaveLength(31);
    expect(bars.map((point) => point.value)).toEqual([2 * H, ...Array(29).fill(null), 3 * H]);
    expect(bars.map((_, index) => axisLabel(bars, index)).filter(Boolean)).toEqual([
      '1',
      '5',
      '10',
      '15',
      '20',
      '25',
      '31',
    ]);
  });

  it('当月 31 日在上月没有对应日，环比为空，不借用相邻日期', () => {
    const cycles = [recordedDay(60, 7, ['work', 3]), recordedDay(91, 8, ['work', 1])];
    const now = january(92);
    const days = buildDayMetrics(cycles, now);
    const period = buildCategoryPeriod(days, 'month', january(91), now);
    const settings = { categories: boardWeek().categories };
    const march = buildBoard(days, period, now, settings, 'day', 'total', {}, 'parent');
    expect(march.before.total).toBe(10 * H);
    const last = buildBoard(
      days,
      period,
      now,
      settings,
      'day',
      'total',
      { slot: march.slots[30] },
      'parent',
    );
    expect(last.before).toMatchObject({ capacity: 0, days: 0 });
    expect(last.shares[0]).toMatchObject({ id: 'work', ms: H, delta: null });
    expect(last.layers('tier').find((row) => row.id === 'high')?.avgDelta).toBeNull();
  });

  it('全年按周的合计与日均分别计算，不套用月内按周均规则', () => {
    const total = board({ mode: 'year', grain: 'week' });
    const average = board({ mode: 'year', grain: 'week', measure: 'average' });
    expect(total.series('bars', 'root')[0]).toMatchObject({ value: 10 * H, sleep: 15 * H });
    expect(average.series('bars', 'root')[0]).toMatchObject({ value: 5 * H, sleep: 7.5 * H });
  });

  it('同日起床的两段周期只占一个记录日，累加睡眠和清醒时长', () => {
    const morning = recordedDay(1, 8, ['work', 2]);
    const afternoon = {
      ...recordedDay(1, 1),
      id: 'afternoon',
      session: null,
      sleepAtMs: january(1, 13),
      wakeAtMs: january(1, 14),
      closedAtMs: january(1, 15),
    };
    const result = board({ cycles: [afternoon, morning], measure: 'average' });
    expect(result.coverage).toMatchObject({ days: 1, capacity: 7, full: 12 * H });
    expect(result.series('bars', 'root')[0]).toMatchObject({ value: 3 * H, sleep: 9 * H });
    expect(result.shares.find((row) => row.id === 'unclassified')).toMatchObject({
      count: 1,
      perVisit: H,
    });
  });

  it.each([
    ['total', 'average', 5 * H],
    ['average', 'average', 5 * H],
    ['share', 'share', 40],
  ] as const)('月按周均在 %s 下只用有记录日，百分比按时长加权', (measure, unit, amount) => {
    const result = board({ mode: 'month', grain: 'week', measure });
    const bars = result.series('bars', 'root');
    expect(bars.map((point) => point.data.capacity)).toEqual([7, 7, 7, 7, 3]);
    expect(bars[0]).toMatchObject({
      unit,
      value: amount,
      sleep: measure === 'share' ? 60 : 7.5 * H,
    });
    expect(bars[1].value).toBeNull();
    expect(result.coverage).toMatchObject({ days: 2, capacity: 31 });
  });

  it.each(['month', 'week', 'board'] as const)(
    '闰年 %s 保留闰日和跨年尾日，不混入邻年',
    (grain) => {
      const cycles = [
        recordedDay(0, 8, ['work', 9]),
        recordedDay(1, 8, ['work', 2]),
        recordedDay(60, 6, ['daily', 4]),
        recordedDay(366, 7, ['study', 6]),
      ];
      const result = board({ mode: 'year', grain, cycles, now: january(367) });
      expect(result.coverage).toMatchObject({ days: 3, capacity: 366, full: 33 * H });
      const bars = result.series('bars', 'root');
      expect(bars).toHaveLength(grain === 'week' ? 52 : 12);
      expect(
        bars.filter((point) => point.value !== null).map((point) => [point.key, point.value]),
      ).toEqual([
        ['2024-01-01', 2 * H],
        [grain === 'week' ? '2024-02-26' : '2024-02-01', 4 * H],
        [grain === 'week' ? '2024-12-23' : '2024-12-01', 6 * H],
      ]);
      expect(result.layers('root').find((row) => row.id === 'work')?.average).toBe((8 * H) / 3);
    },
  );
});

describe('BL-24 价值构成、时间趋势与分类占比', () => {
  it('堆叠按档位 order 或分类目录排列，不随首段和最长时段变化', () => {
    const cycles = [
      recordedDay(1, 6, ['unclassified', 9], ['games', 1], ['daily', 2], ['study', 1]),
      recordedDay(6, 10, ['daily', 1], ['study', 3], ['games', 2], ['unclassified', 1]),
    ];
    const result = board({ cycles });
    const defaults = ['high', 'necessary', 'leisure', 'low', 'recovery'];
    const moved = ['low', 'recovery', 'high', 'necessary', 'leisure'];
    const valueTiers = defaultValueTiers().map((tier) => ({
      ...tier,
      order: moved.indexOf(tier.id),
    }));
    const reordered = board({ cycles, valueTiers });
    for (const [model, expected] of [
      [result, defaults],
      [reordered, moved],
    ] as const) {
      expect(model.layers('tier').map((row) => row.id)).toEqual(expected);
      for (const kind of ['composition', 'bars', 'weekday'] as const) {
        const ids = model.series(kind, 'tier').map((point) => point.stack.map((item) => item.id));
        const visible = expected.filter((id) => kind === 'composition' || id !== 'recovery');
        expect(ids[0]).toEqual(visible);
        expect(ids[5]).toEqual(visible);
      }
    }
    const roots = result.series('bars', 'root').map((point) => point.stack.map((item) => item.id));
    expect(roots[0]).toEqual(['work', 'daily', 'unclassified', 'games']);
    expect(roots[5]).toEqual(roots[0]);
  });

  it.each([18, 24, 30])(
    '单日 %i 小时按真实时长分层，余量不混入睡眠或未分类，超额不截断',
    (hours) => {
      const result = board({ cycles: [recordedDay(1, 8, ['study', hours - 8])], measure: 'share' });
      for (const dimension of ['tier', 'root'] as const) {
        const positive = result.layers(dimension).filter((row) => row.ms);
        expect(positive.map((row) => row.id)).toEqual(
          dimension === 'tier' ? ['high', 'recovery'] : ['work', 'sleep'],
        );
        expect(positive.map((row) => row.average)).toEqual([(hours - 8) * H, 8 * H]);
        expect(positive[0].value).toBeCloseTo((100 * (hours - 8)) / hours);
        expect(positive.reduce((sum, row) => sum + row.percent, 0)).toBe(100);
      }
    },
  );

  it('主睡眠和补觉只计一次，细分可覆盖继承，工作日和周末独立求均值', () => {
    const result = board();
    expect(result.layers('root').map((row) => [row.id, row.ms, row.work, row.rest])).toEqual([
      ['sleep', 15 * H, 9 * H, 6 * H],
      ['work', 6 * H, 4 * H, 2 * H],
      ['daily', 4 * H, 3 * H, H],
      ['games', 0, 0, 0],
    ]);
    const tiers = result.layers('tier');
    expect(tiers.find((row) => row.id === 'high')).toMatchObject({
      work: 4 * H,
      rest: 0,
      delta: 3 * H,
    });
    expect(tiers.find((row) => row.id === 'leisure')).toMatchObject({
      work: 0,
      rest: 2 * H,
      delta: -2 * H,
    });
    expect(result.series('composition', 'tier')[0].stack.map((item) => [item.id, item.ms])).toEqual(
      [
        ['high', 4 * H],
        ['necessary', 3 * H],
        ['recovery', 9 * H],
      ],
    );
  });

  it('停用推断档位后归入未映射，空字符串焦点仍可筛选', () => {
    const valueTiers = defaultValueTiers().filter((tier) => tier.id !== 'high');
    const result = board({ valueTiers, focus: { tier: '' } });
    expect(result.current.total).toBe(4 * H);
    expect(result.layers('tier').find((row) => row.id === '')).toMatchObject({
      selected: true,
      percent: 16,
    });
    expect(result.series('bars', 'tier')[0].stack[0]).toMatchObject({
      name: '未映射',
      color: '#9099ac',
    });
  });

  it('滚动窗口跨期取七个自然日，累计从本期开始，两者都在空白日断开', () => {
    const result = board();
    const rolling = result.series('rolling', 'root');
    expect(rolling[0]).toMatchObject({ value: 5.5 * H, sleep: 8.5 * H, data: { days: 2 } });
    expect(rolling[5]).toMatchObject({
      value: (14 * H) / 3,
      sleep: (23 * H) / 3,
      data: { days: 3 },
    });
    const cumulative = result.series('cumulative', 'root');
    expect(cumulative.map((point) => point.value)).toEqual([
      7 * H,
      null,
      null,
      null,
      null,
      10 * H,
      null,
    ]);
    expect(cumulative[5].sleep).toBe(15 * H);
    expect(rolling[1].value).toBeNull();
    expect(board({ measure: 'share' }).series('cumulative', 'root')[5].value).toBe(40);
  });

  it('星期视角按周一到周日汇总，选中周一联动本月各周一及上月同星期记录', () => {
    const options = {
      mode: 'month' as const,
      now: january(32),
      cycles: [...boardWeek().cycles, recordedDay(8, 7, ['work', 3])],
    };
    const weekdays = board(options).series('weekday', 'root');
    expect(weekdays.map((point) => point.value)).toEqual([
      5 * H,
      null,
      null,
      null,
      null,
      3 * H,
      null,
    ]);
    const result = board({ ...options, focus: { slot: weekdays[0] } });
    expect(result.whole).toMatchObject({ days: 2, full: 26 * H });
    expect(result.before).toMatchObject({ days: 1, full: 16 * H });
    expect(
      result
        .series('bars', 'root')
        .filter((point) => point.highlighted)
        .map((point) => point.key),
    ).toEqual(['2024-01-01', '2024-01-08', '2024-01-15', '2024-01-22', '2024-01-29']);
  });

  it('档位、大类与时段取交集，构成保留全量，细分占比重算，趋势时间轴不缩短', () => {
    const focus: BoardFocus = {
      tier: 'high',
      category: { id: 'work', level: 'parent' },
      slot: board().slots[0],
    };
    const result = board({ focus, level: 'child' });
    expect(result.whole).toMatchObject({ full: 16 * H, days: 1 });
    expect(result.current).toMatchObject({ total: 4 * H, full: 16 * H });
    expect(result.before).toMatchObject({ full: 16 * H, days: 1 });
    expect(result.coverage.days).toBe(2);
    expect(result.shares.map((row) => [row.id, row.percent, row.selected])).toEqual([
      ['work', 50, true],
      ['study', 50, true],
    ]);
    const trend = result.series('bars', 'root');
    expect(trend).toHaveLength(7);
    expect(trend[0]).toMatchObject({ value: 4 * H, highlighted: true, sleep: null });
    expect(trend[5]).toMatchObject({ value: 0, highlighted: false });
    const stack = result.series('composition', 'tier')[0];
    expect(stack.value).toBe(16 * H);
    expect(stack.stack.filter((row) => !row.dim).map((row) => row.id)).toEqual(['high']);
    const child = board({ focus: { category: { id: 'study', level: 'child' } } });
    expect(child.current.total).toBe(2 * H);
    expect(
      child
        .layers('tier')
        .filter((row) => row.selected)
        .map((row) => row.id),
    ).toEqual(['high']);
    expect(child.shares[0].selected).toBe(true);
  });

  it('排名、贡献、频次和面积占比包含大类自身，保留上期独有项的负贡献', () => {
    const result = board();
    expect(
      result.shares.map((row) => [row.id, row.percent, row.delta, row.count, row.perVisit]),
    ).toEqual([
      ['work', 60, 5 * H, 3, 2 * H],
      ['daily', 40, -3 * H, 2, 2 * H],
      ['games', 0, -4 * H, 0, null],
    ]);
    expect([...result.percentages.entries()]).toEqual([
      ['work', 60],
      ['daily', 40],
    ]);
  });

  it('空档逐段计次，重叠裁剪，零时长忽略，开放段截至当前时刻', () => {
    const record = recordedDay(1, 8);
    const wake = record.wakeAtMs;
    record.session.segments = [
      segment('open', wake + 5 * H, 0, 'daily'),
      segment('first', wake + H, wake + 3 * H),
      segment('overlap', wake + 2 * H, wake + 4 * H),
      segment('empty', wake + 4 * H, wake + 4 * H),
    ];
    const result = board({ cycles: [{ ...record, closedAtMs: null }], now: wake + 6 * H });
    expect(result.shares.map((row) => [row.id, row.count, row.ms])).toEqual([
      ['work', 2, 3 * H],
      ['unclassified', 2, 2 * H],
      ['daily', 1, H],
    ]);
    expect(result.whole.total).toBe(14 * H);
  });
});
