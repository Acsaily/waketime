// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppApi, LiveState } from '../../src/application/index';
import { defaultData } from '../../src/application/index';
import { Today } from '../../src/features/today/Today';
import { History } from '../../src/features/history/History';
import { SleepDialog } from '../../src/features/today/SleepDialog';
import { Settings } from '../../src/features/settings/Settings';
import { Stats } from '../../src/features/statistics/Stats';
import { ValueTierManager } from '../../src/shared/ui/ValueTierManager';
import { changeValueTiers } from '../../src/modules/classification/index';
import { localGolden } from '../fixtures/synthetic';
import { formatDateTime, toLocalInputValue } from '../../src/modules/time-tracking/index';
import { cycle, H, segment, T } from '../fixtures';
import { boardWeek, january, recordedDay } from '../fixtures/bl24';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fakeApi() {
  const ended = segment('ended', T, T + H, 'work', '合成备注');
  const open = { ...segment('open', T + H, 0, 'unclassified', ''), seq: 2 };
  const active: LiveState = {
    cycleId: 'synthetic',
    status: 'running',
    sessionId: 'session',
    sessionStartedAtMs: T,
    sleepAtMs: T - 8 * H,
    wakeAtMs: T,
    targetAtMs: T + 16 * H,
    notificationsEnabled: true,
    clockAnomaly: false,
    segments: [ended, open],
  };
  const data = defaultData();
  data.cycles = [cycle(active.segments, active.cycleId)];
  data.cycles[0].closedAtMs = null;
  const next = {
    ...active,
    segments: [
      ended,
      { ...open, endAtMs: T + 2 * H },
      { ...open, id: 'new', seq: 3, startAtMs: T + 2 * H },
    ],
  };
  const noop = () => vi.fn(async (): Promise<void> => undefined);
  const api = {
    data,
    live: active,
    now: T + 2 * H,
    ready: true,
    error: null,
    loadFailed: false,
    recoveredFrom: null,
    isNativePlatform: true,
    refreshLive: vi.fn(async () => active),
    startCycle: noop(),
    beginNextCycle: noop(),
    lap: vi.fn(async () => next),
    setSegmentNote: vi.fn(async () => active),
    endSession: vi.fn(async () => active),
    restartSession: vi.fn(async () => active),
    closeCycle: noop(),
    updateSleepMetrics: noop(),
    updateSettings: vi.fn(async () => undefined),
    clearAll: noop(),
    manageCategory: noop(),
    manageValueTier: noop(),
    repairOverruns: noop(),
    restore: noop(),
    updateSegment: vi.fn(async (): Promise<void> => undefined),
    mergeSegments: noop(),
    splitSegment: noop(),
    startNap: noop(),
    endNap: noop(),
    setNotificationsEnabled: vi.fn(async () => undefined),
    getDeviceInfo: vi.fn(async () => ({
      manufacturer: 'synthetic',
      model: 'test',
      sdkInt: 36,
      androidRelease: '16',
      webViewVersion: 'test',
      notificationsGranted: true,
    })),
    requestNotificationPermission: vi.fn(async () => ({ granted: true })),
    openNotificationSettings: noop(),
    openAppSettings: noop(),
    exportRecords: vi.fn(async () => '合成导出成功'),
    exportPeriod: vi.fn(async () => '合成周期导出成功'),
    readRestoreFile: vi.fn(async () => ({ cycles: [], categories: [] })),
    screenshotUrl: vi.fn(async () => null),
    feedback: vi.fn(),
  } satisfies AppApi;
  return { api, active, next };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('历史周趋势图的标签边界', () => {
  function renderCharts() {
    const { api } = fakeApi();
    const nights = [
      [6, 39, 704],
      [16, 43, 428],
      [8, 0, 428],
      [8, 0, 450],
      [8, 0, 450],
      [8, 0, 450],
      [11, 7, 590],
    ];
    api.data.cycles = nights.map(([hour, minute, duration], index) => {
      const wakeAtMs = new Date(2026, 11, 21 + index, hour, minute).getTime();
      const sleepDurationMs = duration * 60_000;
      return {
        ...cycle([], `night-${index}`),
        wakeAtMs,
        sleepAtMs: wakeAtMs - sleepDurationMs,
        sleepDurationMs,
        closedAtMs: wakeAtMs,
      };
    });
    render(<style>{readFileSync('src/features/history/history.css', 'utf8')}</style>);
    render(<History api={{ ...api, live: null, now: new Date(2026, 11, 28).getTime() }} />);
  }

  function coordinate(element: Element, name: string) {
    expect(element).toHaveAttribute(name);
    return Number(element.getAttribute(name));
  }

  it('区间图的参考线、选区和色带均在时间轴右侧，日期居中且完整', () => {
    renderCharts();
    const chart = screen.getByRole('group', { name: '睡眠区间' });
    const times = ['18:55', '05:49', '16:43'].map((time) => within(chart).getByText(time));
    for (const time of times) expect(time).toHaveAttribute('text-anchor', 'end');
    const right = Math.max(...times.map((time) => coordinate(time, 'x')));
    const lines = chart.querySelectorAll('line');
    expect(lines).toHaveLength(3);
    const left = coordinate(lines[0], 'x1');
    expect(left - right).toBeGreaterThanOrEqual(6);
    for (const line of lines) {
      expect(coordinate(line, 'x1')).toBe(left);
      expect(coordinate(line, 'x2')).toBe(316);
    }
    const columns = within(chart).getAllByRole('button');
    expect(columns).toHaveLength(7);
    columns.forEach((column, index) => {
      const rects = column.querySelectorAll('rect');
      expect(rects).toHaveLength(2);
      const date = within(column).getByText(`12/${21 + index}`);
      expect(date).toHaveAttribute('text-anchor', 'middle');
      const center = coordinate(date, 'x');
      expect(center).toBeCloseTo(left + ((index + 0.5) * (316 - left)) / 7);
      for (const rect of rects) {
        const start = coordinate(rect, 'x');
        const width = coordinate(rect, 'width');
        expect(start).toBeGreaterThan(right);
        expect(start).toBeGreaterThanOrEqual(left - 1e-6);
        expect(start + width).toBeLessThanOrEqual(316 + 1e-6);
        expect(start + width / 2).toBeCloseTo(center);
      }
      expect(coordinate(rects[0], 'width')).toBeGreaterThan(30);
    });
  });

  it('时长图每个数值的底垫盖住平均线，最高柱的底垫也在画布内', () => {
    renderCharts();
    const chart = screen.getByRole('group', { name: '每天睡了多久' });
    const average = chart.querySelector('line[stroke-dasharray]')!;
    const labels = within(chart).getAllByText(/^\d+h\d{2}$/);
    expect(labels).toHaveLength(7);
    expect(labels[0]).toHaveTextContent('11h44');
    expect(labels[1]).toHaveTextContent('7h08');
    for (const label of labels) {
      const pad = label.previousElementSibling!;
      expect(pad.tagName).toBe('rect');
      expect(pad).toHaveAttribute('fill', 'var(--card, #171b22)');
      expect(average.compareDocumentPosition(pad) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const width = coordinate(pad, 'width');
      expect(width).toBeGreaterThanOrEqual(30);
      expect(coordinate(pad, 'x') + width / 2).toBeCloseTo(coordinate(label, 'x'));
      const top = coordinate(pad, 'y');
      const bottom = top + coordinate(pad, 'height');
      const baseline = coordinate(label, 'y');
      expect(top).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(126);
      expect(baseline - top).toBeGreaterThanOrEqual(9);
      expect(bottom - baseline).toBeGreaterThanOrEqual(3);
      if (label.textContent === '7h08') {
        expect(coordinate(average, 'y1')).toBeGreaterThan(top);
        expect(coordinate(average, 'y1')).toBeLessThan(bottom);
      }
    }
  });

  it('窄屏卡头允许详情换行，卡片和卡头均不裁切时间', () => {
    renderCharts();
    const detail = screen.getByText('12/27 · 01:17 → 11:07');
    const head = detail.closest('.history-card-head')!;
    const card = head.closest('.history-chart-card')!;
    expect(getComputedStyle(head).display).toBe('flex');
    expect(getComputedStyle(head).flexWrap).toBe('wrap');
    expect(getComputedStyle(head).gap).toBe('4px 10px');
    expect(getComputedStyle(detail).minWidth).toBe('0px');
    expect(getComputedStyle(detail).overflowWrap).toBe('anywhere');
    for (const element of [card, head, detail]) {
      expect(getComputedStyle(element).overflow).not.toMatch(/hidden|clip/);
      expect(getComputedStyle(element).overflowX).not.toMatch(/hidden|clip/);
    }
  });
});

describe('BL-24 页面联动', () => {
  function renderWeek() {
    const { api } = fakeApi();
    const { cycles, categories, now } = boardWeek();
    api.data.cycles = cycles;
    api.data.settings.categories = categories;
    return render(<Stats api={{ ...api, live: null, now }} />);
  }

  function group(name: string) {
    return within(screen.getByRole('group', { name }));
  }

  function choose(control: string, name: string) {
    const option = group(control).getByRole('button', { name });
    fireEvent.click(option);
    expect(option).toHaveAttribute('aria-pressed', 'true');
  }

  it.each([
    [18, 56, 44],
    [24, 67, 33],
    [30, 73, 27],
  ])('全年色板日均 %i 小时，两套分层均按实录时长着色，空白日不摊薄', (hours, awake, sleep) => {
    const { api } = fakeApi();
    api.data.cycles = [recordedDay(1, 8, ['work', hours - 8])];
    render(<Stats api={{ ...api, now: january(7), live: null }} />);
    choose('统计周期', '年');
    expect(screen.queryByRole('button', { name: '全年分层色板' })).toBeNull();
    const chart = within(screen.getByRole('region', { name: '时间价值构成' }));
    expect(chart.getByText(/日均 · 清醒与睡眠合计/)).toHaveTextContent(
      `${hours}h日均 · 清醒与睡眠合计 ${hours}h`,
    );
    for (const [layer, workName, sleepName] of [
      ['按价值', '高价值产出', '睡眠恢复'],
      ['按大类', '工作', '主睡眠与补觉'],
    ]) {
      choose('色板分层', layer);
      const layers = group('按色块选择档位');
      expect(layers.getByRole('button', { name: `${workName}色块 ${awake}%` })).toHaveStyle({
        flexGrow: String((hours - 8) * H),
      });
      expect(layers.getByRole('button', { name: `${sleepName}色块 ${sleep}%` })).toHaveStyle({
        flexGrow: String(8 * H),
      });
    }
  });

  it('价值柱、时间柱、色板和工作日对比自上而下跟随档位调序', () => {
    const { api } = fakeApi();
    api.data.settings.categories = boardWeek().categories;
    api.data.cycles = [
      recordedDay(1, 9, ['games', 1], ['unclassified', 6], ['daily', 2], ['work', 1]),
    ];
    const page = () => <Stats api={{ ...api, now: january(7), live: null }} />;
    render(<style>{readFileSync('src/features/statistics/statistics.css', 'utf8')}</style>);
    const { container, rerender } = render(page());
    choose('趋势着色', '价值着色');
    choose('价值视角', '价值趋势堆叠');
    const expectStack = (selector: string, names: string[]) => {
      const stack = container.querySelector(selector)!;
      expect(stack).toHaveStyle({ display: 'flex', flexDirection: 'column' });
      expect(
        Array.from(stack.children, (item) => item.getAttribute('title')?.split(' ')[0]),
      ).toEqual(names);
    };
    const labels = () =>
      Array.from(container.querySelectorAll('.layer-label > span'), (row) => row.textContent);
    const expectCharts = (names: string[]) => {
      expectStack('.value-chart .stats-bar', names);
      expectStack(
        '.stats-trend .stats-bar',
        names.filter((name) => name !== '睡眠恢复'),
      );
      expect(labels()).toEqual(names);
    };
    expectCharts(['高价值产出', '必要日常', '主动娱乐', '低价值消耗', '睡眠恢复']);
    api.data.settings = {
      ...api.data.settings,
      ...changeValueTiers(api.data.settings, { kind: 'up', id: 'low' }),
    };
    rerender(page());
    const moved = ['高价值产出', '必要日常', '低价值消耗', '主动娱乐', '睡眠恢复'];
    expectCharts(moved);
    choose('价值视角', '工作日 vs 周末');
    expect(labels()).toEqual(moved);
    choose('价值视角', '24h 分层色板');
    const palette = screen.getByRole('group', { name: '按色块选择档位' });
    expect(palette).toHaveStyle({ display: 'flex', flexDirection: 'column' });
    expect(
      Array.from(palette.children, (item) => item.getAttribute('aria-label')?.split('色块')[0]),
    ).toEqual(moved);
  });

  it('价值四视角切换展示真实色层、堆叠总量、工作日对比与上期差', () => {
    renderWeek();
    const chart = within(screen.getByRole('region', { name: '时间价值构成' }));
    expect(chart.getByRole('button', { name: '高价值产出色块 16%' })).toHaveStyle({
      background: '#52d7b0',
      flexGrow: String(4 * H),
    });
    choose('色板分层', '按大类');
    expect(chart.getByRole('button', { name: '工作色块 24%' })).toHaveStyle({
      background: '#4c8dff',
      flexGrow: String(6 * H),
    });
    choose('价值视角', '价值趋势堆叠');
    const axis = group('价值趋势堆叠时间轴');
    expect(axis.getByRole('button', { name: '1/1 · 已记录 1 / 1 天 · 16h' })).toBeEnabled();
    expect(axis.getByTitle('睡眠恢复 9h')).toHaveStyle({ height: '56.25%' });
    choose('价值视角', '工作日 vs 周末');
    const high = chart.getByRole('button', { name: '高价值产出 4h 16%' });
    expect(high).toHaveTextContent('工作日日均 4h');
    expect(high).toHaveTextContent('周末日均 0m');
    choose('价值视角', '上期环比 Δ');
    expect(chart.getByRole('button', { name: '主动娱乐 2h 8%' })).toHaveTextContent(
      '较上周同期 −2h',
    );
    choose('数值口径', '占比%');
    expect(chart.getByRole('button', { name: '高价值产出 16.0%' })).toHaveTextContent(
      '+12.4 个百分点',
    );
    choose('价值视角', '24h 分层色板');
    expect(chart.getByRole('button', { name: '工作色块 24%' })).toBeVisible();
  });

  it('趋势四视角切换后按相应口径读数，空白列禁用，星期切换清除时段', () => {
    renderWeek();
    const points = () => group('分类合计趋势时间轴').getAllByRole('button');
    expect(points()[0]).toHaveAccessibleName(/7h · 睡眠 9h$/);
    expect(points()[1]).toBeDisabled();
    choose('趋势着色', '价值着色');
    expect(within(points()[0]).getByTitle('高价值产出 4h')).toBeVisible();
    choose('趋势视角', '7 日滚动均值');
    expect(points()[0]).toHaveAccessibleName(/2 \/ 7 天 · 5h30m · 睡眠 8h30m$/);
    choose('趋势视角', '累计曲线');
    expect(points()[5]).toHaveAccessibleName(/10h · 睡眠 15h$/);
    fireEvent.click(points()[5]);
    expect(points()[5]).toHaveAttribute('aria-pressed', 'true');
    choose('趋势视角', '星期分布');
    expect(points()[5]).toHaveAccessibleName(/3h · 睡眠 6h$/);
    expect(points()[5]).toHaveAttribute('aria-pressed', 'false');
    choose('趋势视角', '堆叠柱');
    expect(points()[0]).toHaveAccessibleName(/7h · 睡眠 9h$/);
  });

  it('分类四视角核对排名圆环、增减排序、计次均长和面积图下钻', () => {
    const { container } = renderWeek();
    const rows = () => Array.from(container.querySelectorAll('.rank-entry'));
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toHaveTextContent('60% · 合计 6h · 日均 3h');
    const donut = screen.getByRole('img', { name: '分类占比' });
    expect(
      Array.from(donut.querySelectorAll('[stroke-dasharray]'), (arc) =>
        arc.getAttribute('stroke-dasharray'),
      ),
    ).toEqual(['60 100', '40 100']);
    choose('分类视角', '增减贡献');
    expect(rows().map((row) => row.querySelector('strong')?.textContent)).toEqual([
      '+5h',
      '−3h',
      '−4h',
    ]);
    choose('分类视角', '频次与均长');
    expect(rows().map((row) => row.querySelector('strong')?.textContent)).toEqual([
      '3 次 · 均 2h',
      '2 次 · 均 2h',
    ]);
    choose('分类视角', '面积色块');
    const work = screen.getByRole('button', { name: '工作 60%' });
    expect(work.parentElement).toHaveStyle({ flexGrow: String(6 * H) });
    expect(screen.getByRole('button', { name: '日常 40%' }).parentElement).toHaveStyle({
      flexGrow: String(4 * H),
    });
    fireEvent.click(work);
    expect(screen.getByText('工作的细分占比')).toBeVisible();
    expect(rows()).toHaveLength(3);
    expect(screen.getByRole('img', { name: '工作趋势' })).toBeVisible();
    fireEvent.click(screen.getByText('‹ 全部大类'));
    choose('分类视角', '占比排名');
    expect(screen.getByText('所列合计').parentElement).toHaveTextContent('10h');
  });

  it('选柱后色板和分类联动，叠加档位下钻，再点标题还原整周', () => {
    renderWeek();
    fireEvent.click(group('分类合计趋势时间轴').getAllByRole('button')[0]);
    expect(screen.getByText('所列合计').parentElement).toHaveTextContent('7h');
    fireEvent.click(screen.getByRole('button', { name: '高价值产出色块 25%' }));
    expect(screen.getByText('所列合计').parentElement).toHaveTextContent('4h');
    expect(group('所选档位趋势时间轴').getByRole('button', { pressed: true })).toHaveAccessibleName(
      /^1\/1 .*4h$/,
    );
    fireEvent.click(screen.getByRole('button', { name: '查看工作的细分' }));
    expect(screen.getByText('工作的细分占比')).toBeVisible();
    expect(screen.getByText(/已聚焦 工作/)).toHaveTextContent('4h · 日均 4h · 25.0%');
    expect(group('工作趋势时间轴').getByRole('button', { pressed: true })).toHaveAccessibleName(
      /^1\/1 /,
    );
    fireEvent.click(screen.getByText('时间价值构成'));
    expect(screen.getByText('所列合计').parentElement).toHaveTextContent('10h');
    expect(group('分类合计趋势时间轴').queryByRole('button', { pressed: true })).toBeNull();
  });

  it('月年粒度改变柱数和均值，年粒度与价值视角相互独立', () => {
    renderWeek();
    const points = () => group('分类合计趋势时间轴').getAllByRole('button');
    choose('统计周期', '月');
    expect(points()).toHaveLength(31);
    choose('展示粒度', '按周均');
    expect(points()).toHaveLength(5);
    expect(points()[0]).toHaveAccessibleName(/5h · 睡眠 7h30m$/);
    choose('统计周期', '年');
    expect(points()).toHaveLength(12);
    expect(points()[0]).toHaveAccessibleName(/10h · 睡眠 15h$/);
    expect(
      group('展示粒度')
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['按月', '按周']);
    choose('展示粒度', '按周');
    expect(points()).toHaveLength(52);
    choose('价值视角', '工作日 vs 周末');
    expect(points()).toHaveLength(52);
    choose('展示粒度', '按月');
    expect(group('价值视角').getByRole('button', { pressed: true })).toHaveTextContent(
      '工作日 vs 周末',
    );
    expect(points()).toHaveLength(12);
    choose('数值口径', '日均');
    expect(points()[0]).toHaveAccessibleName(/5h · 睡眠 7h30m$/);
  });

  it('统计吸顶条避开顶部安全区，应用外壳用同高的不透明遮罩保护状态栏', () => {
    const { container } = render(
      <style>
        {readFileSync('src/app/shell.css', 'utf8')}
        {readFileSync('src/features/statistics/statistics.css', 'utf8')}
      </style>,
    );
    const rules = Array.from(container.querySelector('style')!.sheet!.cssRules);
    const styleFor = (selector: string) =>
      rules.find(
        (rule): rule is CSSStyleRule => 'selectorText' in rule && rule.selectorText === selector,
      )!.style;
    const inset = 'var(--safe-area-inset-top, env(safe-area-inset-top, 0px))';
    const bar = styleFor('.stats-period-bar');
    expect(bar.position).toBe('sticky');
    expect(bar.top).toBe(inset);
    expect(bar.zIndex).toBe('10');
    expect(bar.paddingTop).toBe('6px');
    expect(bar.paddingBottom).toBe('5px');

    const mask = styleFor('.app-shell::before');
    expect(mask.content).toBe('""');
    expect(mask.position).toBe('fixed');
    expect(mask.height).toBe(inset);
    expect(mask.background).toBe('var(--bg)');
    expect(mask.zIndex).toBe('15');
    expect(mask.pointerEvents).toBe('none');
  });

  it('吸顶条只放周期、翻页与聚焦，口径紧邻两图，覆盖率只在范围变化时补充', () => {
    const { container } = renderWeek();
    const bar = container.querySelector<HTMLElement>('.stats-period-bar')!;
    const chart = screen.getByRole('region', { name: '时间价值构成' });
    const trend = screen.getByRole('region', { name: '时间趋势' });
    const measure = screen.getByRole('group', { name: '数值口径' });
    expect(chart.nextElementSibling).toBe(measure);
    expect(measure.nextElementSibling).toBe(trend);
    expect(
      within(bar)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['周', '月', '年', '‹', '回本期', '›']);
    expect(bar).not.toHaveTextContent('已记录');
    expect(screen.queryByText('按天')).toBeNull();
    expect(screen.getAllByText(/已记录/)).toHaveLength(1);
    expect(container.querySelector('.stats-overview')).toHaveTextContent(
      '已记录 2 / 7 天 · 空白日不计',
    );
    fireEvent.click(group('分类合计趋势时间轴').getAllByRole('button')[0]);
    expect(chart).toHaveTextContent('1/1 · 已记录 1 / 1 天');
    expect(container.querySelector('.stats-share')).toHaveTextContent('已记录 1 / 1 天');
    fireEvent.click(within(bar).getByRole('button', { name: '1/1 ×' }));
    expect(screen.getAllByText(/已记录/)).toHaveLength(1);
    choose('统计周期', '月');
    expect(chart).toHaveTextContent('上月同期 · 已记录 0 / 7 天');
    expect(trend).not.toHaveTextContent('已记录');
    expect(container.querySelector('.stats-share')).not.toHaveTextContent('已记录');
  });

  it('两图共享粒度，重复点选保留时间槽，切换粒度只清时间槽', () => {
    renderWeek();
    const chart = screen.getByRole('region', { name: '时间价值构成' });
    const trend = screen.getByRole('region', { name: '时间趋势' });
    const grain = (region: HTMLElement) =>
      within(within(region).getByRole('group', { name: '展示粒度' }));
    choose('价值视角', '价值趋势堆叠');
    expect(screen.queryByRole('group', { name: '展示粒度' })).toBeNull();
    choose('统计周期', '月');
    fireEvent.click(grain(chart).getByRole('button', { name: '按周均' }));
    expect(grain(trend).getByRole('button', { pressed: true })).toHaveTextContent('按周均');
    const axis = () => group('价值趋势堆叠时间轴');
    expect(axis().getAllByRole('button')).toHaveLength(5);
    fireEvent.click(axis().getAllByRole('button')[0]);
    fireEvent.click(within(chart).getByRole('button', { name: /^高价值产出 / }));
    for (const region of [trend, chart]) {
      fireEvent.click(grain(region).getByRole('button', { name: '按周均' }));
      expect(axis().getByRole('button', { pressed: true })).toHaveAccessibleName(/^1\/1–1\/7 /);
    }
    fireEvent.click(grain(trend).getByRole('button', { name: '按天' }));
    expect(grain(chart).getByRole('button', { pressed: true })).toHaveTextContent('按天');
    expect(axis().getAllByRole('button')).toHaveLength(31);
    expect(axis().queryByRole('button', { pressed: true })).toBeNull();
    expect(screen.getByRole('button', { name: '高价值产出 ×' })).toBeVisible();
    choose('统计周期', '年');
    fireEvent.click(grain(chart).getByRole('button', { name: '按周' }));
    expect(grain(trend).getByRole('button', { pressed: true })).toHaveTextContent('按周');
    choose('价值视角', '24h 分层色板');
    expect(within(chart).queryByRole('group', { name: '展示粒度' })).toBeNull();
    expect(group('展示粒度').getByRole('button', { pressed: true })).toHaveTextContent('按周');
  });

  it('点色块原地展开档内大类，全部分类同时退出档位和分类聚焦', () => {
    renderWeek();
    const trend = screen.getByRole('region', { name: '时间趋势' });
    const scroll = vi.fn();
    Object.defineProperty(trend, 'scrollIntoView', { value: scroll });
    const all = group('趋势展示方式').getByRole('button', { name: '全部分类' });
    const single = group('趋势展示方式').getByRole('button', { name: '单分类' });
    expect(all).toHaveClass('active');
    fireEvent.click(screen.getByRole('button', { name: '高价值产出色块 16%' }));
    expect(scroll).not.toHaveBeenCalled();
    expect(screen.getByText('档位内大类占比')).toBeVisible();
    expect(trend).toHaveTextContent('聚焦档位 · 高价值产出');
    expect(all).not.toHaveClass('active');
    expect(single).not.toHaveClass('active');
    fireEvent.click(single);
    expect(single).toHaveClass('active');
    expect(screen.getByRole('button', { name: '高价值产出 · 工作 ×' })).toBeVisible();
    fireEvent.click(all);
    expect(all).toHaveClass('active');
    expect(single).not.toHaveClass('active');
    expect(screen.queryByText('档位内大类占比')).toBeNull();
    expect(screen.queryByRole('button', { name: /×$/ })).toBeNull();
    expect(screen.getByText('所列合计').parentElement).toHaveTextContent('10h');
  });

  it('占比行的可见文字和无障碍名称只读一次百分比，副行保留时长或环比', () => {
    renderWeek();
    choose('数值口径', '占比%');
    const chart = within(screen.getByRole('region', { name: '时间价值构成' }));
    for (const view of ['24h 分层色板', '价值趋势堆叠', '工作日 vs 周末', '上期环比 Δ']) {
      choose('价值视角', view);
      const row = chart.getByRole('button', { name: '高价值产出 16.0%' });
      expect(row.textContent?.match(/%/g)).toHaveLength(1);
      expect(row).toHaveTextContent(view === '上期环比 Δ' ? '+12.4 个百分点' : '合计 4h · 日均 2h');
    }
  });

  it('总览随口径切换，日均只除以记录日，选中时间槽不改变整期基数', () => {
    const { container } = renderWeek();
    const overview = container.querySelector('.stats-overview');
    const total = container.querySelector('.stats-total');
    expect(total).toHaveTextContent(/^10h$/);
    choose('数值口径', '日均');
    expect(overview).toHaveTextContent('日均清醒时间');
    expect(total).toHaveTextContent(/^5h$/);
    expect(overview).toHaveTextContent('本期合计 10h');
    expect(overview).toHaveTextContent('较上周同期 ↓17%');
    fireEvent.click(group('分类合计趋势时间轴').getAllByRole('button')[0]);
    expect(total).toHaveTextContent(/^5h$/);
    expect(overview).toHaveTextContent('较上周同期 ↓17%');
    choose('数值口径', '占比%');
    expect(total).toHaveTextContent(/^40\.0%$/);
    expect(overview).toHaveTextContent('较上周同期 −2.9 个百分点');
    choose('数值口径', '合计');
    expect(total).toHaveTextContent(/^10h$/);
  });

  it('合计下仅实际使用日均的趋势显示提醒', () => {
    renderWeek();
    const trend = within(screen.getByRole('region', { name: '时间趋势' }));
    const notice = () => trend.queryByText('当前视角按日均显示');
    expect(notice()).toBeNull();
    for (const view of ['7 日滚动均值', '星期分布']) {
      choose('趋势视角', view);
      expect(notice()).toBeVisible();
      choose('数值口径', '占比%');
      expect(notice()).toBeNull();
      choose('数值口径', '合计');
    }
    choose('趋势视角', '堆叠柱');
    choose('统计周期', '月');
    choose('展示粒度', '按周均');
    expect(notice()).toBeVisible();
    choose('数值口径', '日均');
    expect(notice()).toBeNull();
    choose('数值口径', '合计');
    choose('趋势视角', '累计曲线');
    expect(notice()).toBeNull();
    expect(group('分类合计趋势时间轴').getAllByRole('button')[0]).toHaveAccessibleName(
      /10h · 睡眠 15h$/,
    );
  });

  it('跨全部周期的待分配卡紧随大类占比，保留上周的分配入口', () => {
    const { api } = fakeApi();
    api.data.cycles = [recordedDay(0, 8, ['pre-sleep', 2]), recordedDay(1, 8, ['work', 4])];
    const { container } = render(<Stats api={{ ...api, live: null, now: january(7) }} />);
    const pending = container.querySelector('.stats-pending')!;
    expect(container.querySelector('.stats-trend + .stats-share + .stats-pending')).toBe(pending);
    expect(pending.nextElementSibling).toBeNull();
    expect(pending).toHaveTextContent('跨全部周期 · 2h');
    fireEvent.click(screen.getByRole('button', { name: '选择分类分配…' }));
    expect(screen.getByRole('dialog', { name: '分配睡前时间' })).toBeVisible();
  });

  it('历史键盘导航依次经过周、月、年、日历并回到周趋势', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { api } = fakeApi();
    api.data.cycles = [recordedDay(1, 8)];
    render(<History api={{ ...api, live: null, now: january(7) }} />);
    for (const name of ['月', '年', '日历明细 · 每日明细', '周趋势']) {
      fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'ArrowRight' });
      const tab = screen.getByRole('tab', { selected: true });
      expect(tab).toHaveAccessibleName(name);
      expect(tab).toHaveFocus();
    }
  });

  it('历史三图共享选中日，月年切换重置选择，闰日色带可打开当日明细', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { api } = fakeApi();
    api.data.cycles = [recordedDay(57, 7), recordedDay(60, 8)];
    render(<History api={{ ...api, live: null, now: january(61) }} />);
    fireEvent.click(group('每天睡了多久').getAllByRole('button')[0]);
    for (const title of ['每天睡了多久', '睡眠区间', '相对参考截止的偏移']) {
      expect(group(title).getByRole('button', { pressed: true })).toHaveAccessibleName(/^2\/26 /);
    }
    fireEvent.click(screen.getByRole('tab', { name: '月' }));
    expect(group('睡眠时长').getAllByRole('button')).toHaveLength(29);
    choose('展示粒度', '按周均');
    expect(group('睡眠时长').getByRole('button', { pressed: true })).toHaveAccessibleName(
      /2 \/ 4 天 · 7h30m$/,
    );
    fireEvent.click(screen.getByRole('tab', { name: '年' }));
    expect(group('睡眠时长').getAllByRole('button')).toHaveLength(12);
    choose('展示粒度', '按周');
    expect(group('睡眠时长').getAllByRole('button')).toHaveLength(52);
    choose('展示粒度', '全年睡眠色带');
    expect(screen.getByLabelText('2/28 —')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('2/29 8h'));
    expect(screen.getByRole('tab', { selected: true })).toHaveAccessibleName(/日历明细/);
    expect(screen.getByText(/2月29日/)).toBeVisible();
  });

  it.each(['想几点睡', '录入昨晚的睡眠'])(
    '从%s打开预演，只显示启用的有效策略，不写设置',
    (entry) => {
      const { api } = fakeApi();
      api.data.cycles = [];
      api.data.settings.categories.push(
        { id: 'read', name: '阅读', archived: false, strategy: '先读一页', strategyActive: true },
        { id: 'old', name: '旧分类', archived: true, strategy: '已归档', strategyActive: true },
        { id: 'off', name: '备用', archived: false, strategy: '已停用', strategyActive: false },
      );
      render(<Today api={{ ...api, live: null }} />);
      expect(screen.getByText('睡觉 · 预演')).toBeVisible();
      expect(screen.queryByText(/明日提醒/)).toBeNull();
      fireEvent.click(screen.getByText(entry));
      const dialog = within(screen.getByRole('dialog'));
      fireEvent.click(dialog.getByText('明日提醒 · 阅读 先读一页'));
      expect(dialog.getByText('阅读 · 先读一页')).toBeVisible();
      expect(dialog.queryByText(/已归档|已停用/)).toBeNull();
      fireEvent.click(dialog.getByRole('button', { name: '关闭' }));
      expect(screen.queryByText(/明日提醒/)).toBeNull();
      expect(api.updateSettings).not.toHaveBeenCalled();
    },
  );

  it('旧目录无策略时不显示预演，运行中仅开放段展示继承的策略', () => {
    const { api, active } = fakeApi();
    const { rerender } = render(<Today api={api} />);
    expect(screen.queryByText('睡觉 · 预演')).toBeNull();
    fireEvent.click(screen.getByText('想几点睡'));
    expect(screen.queryByText(/明日提醒/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    api.data.settings.categories.push({
      id: 'read',
      name: '阅读',
      parentId: 'work',
      archived: false,
    });
    Object.assign(
      api.data.settings.categories.find((item) => item.id === 'work')!,
      {
        strategy: '先定目标',
        strategyActive: true,
      },
    );
    rerender(<Today api={{ ...api }} />);
    expect(screen.queryByText('工作 · 先定目标')).toBeNull();
    const live = {
      ...active,
      segments: [active.segments[0], { ...active.segments[1], category: 'read' }],
    };
    rerender(<Today api={{ ...api, live }} />);
    expect(screen.getByText('工作 · 先定目标')).toBeVisible();
    expect(screen.getByRole('button', { name: '换分类' })).toBeEnabled();
  });
});

describe('feature UI and application boundary', () => {
  it('点击档位行、色块联动趋势，点标题恢复所有档位和总览', () => {
    const { api } = fakeApi();
    const { data, now } = localGolden();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    render(<Stats api={{ ...api, data, now, live: null }} />);
    const chart = within(screen.getByRole('region', { name: '时间价值构成' }));
    expect(chart.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '单分类' }));
    fireEvent.click(chart.getByRole('button', { name: /^高价值产出 / }));
    expect(chart.getByRole('button', { name: /^高价值产出 /, pressed: true })).toBeVisible();
    expect(chart.getByText('工作')).toBeVisible();
    expect(screen.getByRole('img', { name: '高价值产出趋势与占比' })).toBeVisible();
    fireEvent.click(chart.getByRole('button', { name: /睡眠恢复色块/ }));
    expect(chart.getByText('主睡眠与补觉')).toBeVisible();
    expect(screen.getByRole('img', { name: '睡眠恢复趋势与占比' })).toBeVisible();
    fireEvent.click(chart.getByText('时间价值构成'));
    expect(chart.getByText('高价值产出')).toBeVisible();
    expect(chart.getByText('睡眠恢复')).toBeVisible();
    expect(screen.getByRole('img', { name: '分类合计趋势' })).toBeVisible();
    expect(screen.getByRole('button', { name: '合计', pressed: true })).toBeVisible();
    expect(screen.queryByText('档位内大类占比')).toBeNull();
  });

  it('三个管理模块独立切换，细分继承大类的新档位并可覆盖和恢复', async () => {
    const { api } = fakeApi();
    api.data = localGolden().data;
    const managerApi: AppApi = {
      ...api,
      manageValueTier: async (action) => {
        Object.assign(api.data.settings, changeValueTiers(api.data.settings, action));
      },
    };
    render(<ValueTierManager api={managerApi} inline />);
    const selectModule = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    expect(screen.getByText('＋ 新建档位')).toBeVisible();
    expect(screen.queryByLabelText('新分类名称')).toBeNull();
    selectModule('大类模块');
    expect(screen.queryByText('＋ 新建档位')).toBeNull();
    expect(screen.queryByLabelText('学习价值档位')).toBeNull();
    const root = screen.getByLabelText('工作价值档位');
    fireEvent.change(root, { target: { value: 'necessary' } });
    await waitFor(() => expect(root).toHaveValue('necessary'));
    selectModule('细分模块');
    expect(screen.queryByLabelText('工作价值档位')).toBeNull();
    const child = screen.getByLabelText('学习价值档位');
    expect(child).toHaveDisplayValue('继承 · 必要日常');
    fireEvent.change(child, { target: { value: 'leisure' } });
    await waitFor(() => expect(child).toHaveDisplayValue('主动娱乐'));
    fireEvent.change(child, { target: { value: '' } });
    await waitFor(() => expect(child).toHaveDisplayValue('继承 · 必要日常'));
    expect(api.data.settings.categories.find((item) => item.id === 'cat-study')).not.toHaveProperty(
      'valueTierId',
    );
    expect(api.manageCategory).not.toHaveBeenCalled();
  });
  it('lap is locked until completion, then opens editor with the ended segment; failed edit retains input', async () => {
    const { api, next } = fakeApi();
    const lap = deferred<LiveState>();
    api.lap.mockReturnValueOnce(lap.promise);
    const editing = deferred<void>();
    api.updateSegment.mockReturnValueOnce(editing.promise);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    const node = render(<Today api={api} />);
    const button = screen.getByRole('button', { name: '计次' });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('正在处理');
    fireEvent.click(button);
    expect(api.lap).toHaveBeenCalledTimes(1);
    await act(async () => {
      lap.resolve(next);
    });
    node.rerender(<Today api={{ ...api, live: next }} />);
    const dialog = screen.getByRole('dialog', { name: '刚结束的这一段' });
    expect(api.feedback).toHaveBeenCalledWith(api.data.settings, 'lap');
    const note = within(dialog).getByLabelText('备注（可留空）');
    fireEvent.change(note, { target: { value: '待保存备注' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存分类与备注' }));
    expect(within(dialog).getByRole('button', { name: '关闭' })).toBeDisabled();
    await act(async () => {
      editing.reject(new Error('合成写入失败'));
    });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      '保存失败：合成写入失败。修改仍保留，可重试。',
    );
    expect(note).toHaveValue('待保存备注');
    fireEvent.click(within(dialog).getByRole('button', { name: '保存分类与备注' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.updateSegment).toHaveBeenLastCalledWith('synthetic', 'open', {
      note: '待保存备注',
      category: 'unclassified',
    });
    expect(api.feedback).toHaveBeenLastCalledWith(api.data.settings, 'tick');
  });

  it('nap controls and cycle confirmation dispatch only intended actions', async () => {
    const { api, active } = fakeApi();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(
      <Today
        api={{
          ...api,
          live: {
            ...active,
            segments: [active.segments[0], { ...active.segments[1], category: 'sleep' }],
          },
        }}
      />,
    );
    expect(screen.getByText('补觉中 · 秒表暂停')).toBeVisible();
    expect(screen.queryByRole('button', { name: '计次' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '结束补觉' }));
    await waitFor(() => expect(api.endNap).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: '结束本周期' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '结束本周期' }));
    expect(confirm).toHaveBeenCalled();
    // no other invocation after cancellation
    expect(api.closeCycle).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '结束本周期' }));
    await waitFor(() => expect(api.closeCycle).toHaveBeenCalledTimes(1));
  });

  it('today category summary drills into a parent and returns by clicking the summary', () => {
    const { api, active } = fakeApi();
    api.data.settings.categories.push({
      id: 'cat-study',
      name: '合成学习',
      parentId: 'work',
      archived: false,
      color: '#123456',
    });
    const child = { ...active.segments[0], category: 'cat-study' };
    render(<Today api={{ ...api, live: { ...active, segments: [child, active.segments[1]] } }} />);
    const group = screen.getByRole('button', { name: '查看工作的细分' });
    expect(group).toHaveTextContent('1h');
    fireEvent.click(group);
    const drill = screen.getByRole('button', { name: '工作的细分时间，点任意处返回大类汇总' });
    expect(within(drill).getByText('合成学习')).toBeVisible();
    fireEvent.click(drill);
    expect(screen.getByRole('button', { name: '查看工作的细分' })).toBeVisible();
  });

  it('sleep recording retains form data on failure and retries without duplicate submission', async () => {
    const { api } = fakeApi();
    const pending = deferred<void>();
    api.startCycle.mockReturnValueOnce(pending.promise);
    render(<Today api={{ ...api, live: null }} />);
    fireEvent.click(screen.getByRole('button', { name: '录入昨晚的睡眠' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '8h' }));
    fireEvent.change(within(dialog).getByPlaceholderText('睡得怎么样'), {
      target: { value: '合成睡眠备注' },
    });
    const submit = within(dialog).getByRole('button', { name: '保存并开始计时' });
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(api.startCycle).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('合成计时失败'));
    });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      '保存失败：合成计时失败。输入已保留，请重试。',
    );
    expect(within(dialog).getByLabelText('小时')).toHaveValue('8');
    expect(within(dialog).getByPlaceholderText('睡得怎么样')).toHaveValue('合成睡眠备注');
    fireEvent.click(within(dialog).getByRole('button', { name: '保存并开始计时' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.startCycle).toHaveBeenLastCalledWith(
      expect.objectContaining({ sleepDurationMs: 8 * H, note: '合成睡眠备注' }),
    );
  });

  it('defaults the sleep box to the derived onset and keeps the quick path payload unchanged', async () => {
    const { api } = fakeApi();
    render(<Today api={{ ...api, live: null }} />);
    fireEvent.click(screen.getByRole('button', { name: '录入昨晚的睡眠' }));
    const dialog = screen.getByRole('dialog');
    const wakeInput = within(dialog).getByLabelText('或者手动选起床时间') as HTMLInputElement;
    const sleepInput = within(dialog).getByLabelText(/入睡时间/) as HTMLInputElement;
    expect(new Date(sleepInput.value).getTime()).toBe(
      new Date(wakeInput.value).getTime() - 7.5 * H,
    );
    expect(within(dialog).getByLabelText('小时')).toHaveValue('7');
    expect(within(dialog).getByLabelText('分钟')).toHaveValue('30');

    fireEvent.click(within(dialog).getByRole('button', { name: /我现在起床了/ }));
    expect(new Date(sleepInput.value).getTime()).toBe(
      new Date(wakeInput.value).getTime() - 7.5 * H,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: '保存并开始计时' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const calls = api.startCycle.mock.calls as unknown as Array<[Record<string, unknown>]>;
    const payload = calls.at(-1)![0];
    expect(payload.sleepAtMs).toBeUndefined();
    expect(payload.sleepDurationMs).toBe(7.5 * H);
  });

  it('submits a manually selected cross-midnight sleep onset with the derived duration', async () => {
    const { api } = fakeApi();
    render(<Today api={{ ...api, live: null }} />);
    fireEvent.click(screen.getByRole('button', { name: '录入昨晚的睡眠' }));
    const dialog = screen.getByRole('dialog');
    const wakeInput = within(dialog).getByLabelText('或者手动选起床时间') as HTMLInputElement;
    const sleepInput = within(dialog).getByLabelText(/入睡时间/) as HTMLInputElement;
    const wakeAtMs = new Date(wakeInput.value).getTime();
    const sleepAtMs = wakeAtMs - 8 * H - 45 * 60_000;
    fireEvent.change(sleepInput, { target: { value: toLocalInputValue(sleepAtMs) } });

    expect(within(dialog).queryByLabelText('小时')).toBeNull();
    expect(within(dialog).getByRole('button', { name: '改为按时长推算' })).toBeVisible();
    expect(within(dialog).getAllByText('8h45m').length).toBeGreaterThan(0);
    expect(within(dialog).getByText(formatDateTime(sleepAtMs))).toBeVisible();
    expect(within(dialog).getByText(formatDateTime(wakeAtMs))).toBeVisible();

    fireEvent.click(within(dialog).getByRole('button', { name: '保存并开始计时' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.startCycle).toHaveBeenLastCalledWith(
      expect.objectContaining({ wakeAtMs, sleepAtMs, sleepDurationMs: 8 * H + 45 * 60_000 }),
    );
  });

  it('rejects invalid manual sleep times and restores duration mode with one click', async () => {
    const { api } = fakeApi();
    render(<Today api={{ ...api, live: null }} />);
    fireEvent.click(screen.getByRole('button', { name: '录入昨晚的睡眠' }));
    const dialog = screen.getByRole('dialog');
    const wakeInput = within(dialog).getByLabelText('或者手动选起床时间') as HTMLInputElement;
    const sleepInput = within(dialog).getByLabelText(/入睡时间/) as HTMLInputElement;
    const wakeAtMs = new Date(wakeInput.value).getTime();
    const save = within(dialog).getByRole('button', { name: '保存并开始计时' });

    fireEvent.change(sleepInput, { target: { value: toLocalInputValue(wakeAtMs) } });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('起床时间要晚于入睡时间');
    fireEvent.click(save);
    expect(api.startCycle).not.toHaveBeenCalled();

    fireEvent.change(sleepInput, {
      target: { value: toLocalInputValue(wakeAtMs - 30 * 60_000) },
    });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('睡眠时长看起来不太对');

    const sleepAtMs = wakeAtMs - 8 * H - 45 * 60_000;
    fireEvent.change(sleepInput, { target: { value: toLocalInputValue(sleepAtMs) } });
    fireEvent.click(within(dialog).getByRole('button', { name: '改为按时长推算' }));
    expect(within(dialog).getByLabelText('小时')).toHaveValue('8');
    expect(within(dialog).getByLabelText('分钟')).toHaveValue('45');
    expect(new Date(sleepInput.value).getTime()).toBe(sleepAtMs);

    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const calls = api.startCycle.mock.calls as unknown as Array<[Record<string, unknown>]>;
    const payload = calls.at(-1)![0];
    expect(payload.sleepAtMs).toBeUndefined();
    expect(payload.sleepDurationMs).toBe(8 * H + 45 * 60_000);
  });

  it('next-day dialog uses the previous duration and the active-cycle boundary', async () => {
    const onSave = vi.fn(async () => undefined);
    render(
      <SleepDialog
        categories={[
          { id: 'read', name: '阅读', archived: false, strategy: '先读一页', strategyActive: true },
        ]}
        open
        onClose={vi.fn()}
        onSave={onSave}
        initialWake={T + 8 * H}
        initialDurationMs={9 * H}
        earliestSleepAtMs={T + 1 * H}
      />,
    );
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('明日提醒 · 阅读 先读一页')).toBeVisible();
    const sleepInput = within(dialog).getByLabelText(/入睡时间/) as HTMLInputElement;
    // 默认沿用上一周期 9h，推算入睡 T-1h 早于活动周期边界 T+1h。
    expect(new Date(sleepInput.value).getTime()).toBe(T - H);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('请改短睡眠时长或手动选择入睡时间');

    fireEvent.change(sleepInput, { target: { value: toLocalInputValue(T + 2 * H) } });
    expect(within(dialog).queryByRole('alert')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '保存并开始计时' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        wakeAtMs: T + 8 * H,
        sleepAtMs: T + 2 * H,
        sleepDurationMs: 6 * H,
      }),
    );
  });

  it('rejects a manual sleep onset that overlaps the last recorded activity', async () => {
    const { api } = fakeApi();
    render(<Today api={{ ...api, live: null }} />);
    fireEvent.click(screen.getByRole('button', { name: '录入昨晚的睡眠' }));
    const dialog = screen.getByRole('dialog');
    const wakeInput = within(dialog).getByLabelText('或者手动选起床时间') as HTMLInputElement;
    const sleepInput = within(dialog).getByLabelText(/入睡时间/) as HTMLInputElement;
    // 假数据最后一个活动时间点是开放段起点 T + 1h；默认推算值是 T + 30m，
    // 这里选一个不同的手动值，确保触发 React 的 change。
    fireEvent.change(wakeInput, { target: { value: toLocalInputValue(T + 8 * H) } });
    fireEvent.change(sleepInput, { target: { value: toLocalInputValue(T + 45 * 60_000) } });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('不能早于或等于已有记录的最后时间');
    fireEvent.click(within(dialog).getByRole('button', { name: '保存并开始计时' }));
    expect(api.startCycle).not.toHaveBeenCalled();
  });

  it('fills editable period dates, previews records and shares the export lock', async () => {
    const { api } = fakeApi();
    const pending = deferred<string>();
    api.exportRecords.mockReturnValueOnce(pending.promise);
    render(<Settings api={api} />);
    expect(screen.getAllByRole('button', { name: '导出 JSON' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '周期 JSON' })).toBeNull();
    const panel = screen.getByRole('region', { name: '导出与备份' });
    expect(within(panel).queryByRole('button', { name: '全量备份 JSON' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '最近 7 天' }));
    const start = screen.getByLabelText('开始日期');
    const end = screen.getByLabelText('结束日期');
    const day = new Date(T).getDate();
    const key = `2026-11-${String(day).padStart(2, '0')}`;
    fireEvent.change(start, { target: { value: key } });
    fireEvent.change(end, { target: { value: key } });
    expect(screen.getByText('记录 1 天 · 1 个周期')).toBeVisible();
    expect(screen.getByText(/1 个周期尚未结束/)).toBeVisible();
    const button = screen.getByRole('button', { name: '导出 JSON' });
    fireEvent.click(button);
    expect(api.exportRecords).toHaveBeenCalledWith('json', 'synthetic', api.now);
    expect(screen.getByRole('button', { name: '全量备份 JSON' })).toBeDisabled();
    expect(start).toBeDisabled();
    await act(async () => pending.resolve('周期成功'));
    expect(screen.getByText('周期成功')).toBeVisible();
    fireEvent.change(start, { target: { value: '2026-12-01' } });
    expect(screen.getByRole('alert')).toHaveTextContent('开始日期不能晚于结束日期');
    expect(start).toHaveAttribute('aria-invalid', 'true');
    expect(button).toBeDisabled();
    expect(screen.getByRole('button', { name: '全量备份 JSON' })).toBeEnabled();
  });

  it('keeps full backup available without recorded cycles and independent of an invalid range', async () => {
    const { api } = fakeApi();
    api.data.cycles = [];
    render(<Settings api={api} />);
    const backup = within(screen.getByRole('region', { name: '数据' })).getByRole('button', {
      name: '全量备份 JSON',
    });
    expect(screen.getByRole('button', { name: '导出 JSON' })).toBeDisabled();
    expect(backup).toBeEnabled();
    fireEvent.click(backup);
    await waitFor(() => expect(api.exportRecords).toHaveBeenCalledWith('backup'));
    await waitFor(() => expect(backup).toBeEnabled());
  });

  it('settings use application-owned permission and export operations with retry feedback', async () => {
    const { api } = fakeApi();
    const request = deferred<{ granted: boolean }>();
    api.requestNotificationPermission.mockReturnValueOnce(request.promise);
    const exported = deferred<string>();
    api.exportRecords.mockReturnValueOnce(exported.promise);
    render(<Settings api={api} />);
    fireEvent.click(screen.getByRole('button', { name: '申请通知权限' }));
    expect(screen.getByRole('button', { name: '打开通知设置' })).toBeDisabled();
    expect(api.requestNotificationPermission).toHaveBeenCalledTimes(1);
    await act(async () => {
      request.resolve({ granted: true });
    });
    expect(screen.getByText('通知权限已开启')).toBeVisible();
    fireEvent.click(screen.getByLabelText('显示常驻通知（参考剩余 + 实际清醒）'));
    await waitFor(() => expect(api.setNotificationsEnabled).toHaveBeenCalledWith(false));
    expect(api.updateSettings).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText(/常驻通知已关闭/)).toBeVisible());
    const key = `2026-11-${String(new Date(T).getDate()).padStart(2, '0')}`;
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: key } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: key } });
    fireEvent.click(screen.getByRole('button', { name: '导出 TXT' }));
    expect(api.exportRecords).toHaveBeenCalledWith('txt', 'synthetic', api.now);
    expect(screen.getByRole('button', { name: '导出 PDF' })).toBeDisabled();
    await act(async () => {
      exported.reject(new Error('合成导出失败'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('导出失败：合成导出失败');
    fireEvent.click(screen.getByRole('button', { name: '导出 TXT' }));
    await waitFor(() => expect(screen.getByText('合成导出成功')).toBeVisible());
  });
});
