import type { Settings } from '../../application/index';
import type { Board, BoardFocus, Measure, StatsLevel } from '../../modules/analytics/index';
import { formatHuman } from '../../modules/time-tracking/index';
import type { StatsGranularity } from '../../shared/ui/PeriodControls';

export const views = {
  value: {
    board: '24h 分层色板',
    trend: '价值趋势堆叠',
    split: '工作日 vs 周末',
    delta: '上期环比 Δ',
  },
  trend: { bars: '堆叠柱', rolling: '7 日滚动均值', cumulative: '累计曲线', weekday: '星期分布' },
  share: { rank: '占比排名', delta: '增减贡献', frequency: '频次与均长', map: '面积色块' },
  layer: { tier: '按价值', root: '按大类' },
  color: { root: '大类着色', tier: '价值着色' },
};
export type Preferences = { [Key in keyof typeof views]: keyof (typeof views)[Key] };
export const defaults: Preferences = {
  value: 'board',
  trend: 'bars',
  share: 'rank',
  layer: 'tier',
  color: 'root',
};
export interface BoardControls {
  board: Board;
  settings: Settings;
  focus: BoardFocus;
  select: (focus: BoardFocus, level?: StatsLevel) => void;
  level: StatsLevel;
  measure: Measure;
  setMeasure: (measure: Measure) => void;
  granularity: StatsGranularity;
  preferences: Preferences;
  choose: (patch: Partial<Preferences>) => void;
}
export function display(value: number | null, unit: Measure = 'total') {
  if (value === null) return '—';
  return unit === 'share' ? `${value.toFixed(1)}%` : formatHuman(Math.round(value));
}
export function difference(value: number | null, unit: Measure = 'total') {
  if (value === null) return '—';
  return (
    (value > 0 ? '+' : value < 0 ? '−' : '') +
    (unit === 'share' ? `${Math.abs(value).toFixed(1)} 个百分点` : display(Math.abs(value)))
  );
}
export function coverage(sample: { days: number; capacity: number }) {
  return `已记录 ${sample.days} / ${sample.capacity} 天`;
}
export function comparisonCoverage({ whole, before }: Board) {
  return whole.days !== before.days || whole.capacity !== before.capacity ? coverage(before) : null;
}
