import type { Grain, StatsMode } from '../../modules/analytics/index';

export function Options<Key extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Record<Key, string>;
  value: Key;
  onChange: (key: Key) => void;
}) {
  return (
    <div className="board-options" role="group" aria-label={label}>
      {(Object.keys(options) as Key[]).map((key) => (
        <button type="button" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
          {options[key]}
        </button>
      ))}
    </div>
  );
}

export type StatsGrain = Exclude<Grain, 'board'>;
export interface StatsGranularity {
  mode: StatsMode;
  grain: StatsGrain;
  onChange: (grain: StatsGrain) => void;
  history?: false;
}

type HistoryGranularity = {
  mode: StatsMode;
  grain: Grain;
  onChange: (grain: Grain) => void;
  history: true;
};

export function Granularity(props: StatsGranularity | HistoryGranularity) {
  const { mode, grain, onChange } = props;
  if (mode === 'week') return props.history ? <span className="small muted">按天</span> : null;
  if (mode === 'month') {
    return (
      <Options
        label="展示粒度"
        options={{ day: '按天', week: '按周均' }}
        value={grain === 'week' ? 'week' : 'day'}
        onChange={onChange}
      />
    );
  }
  const year = { month: '按月', week: '按周' };
  if (props.history) {
    return (
      <Options
        label="展示粒度"
        options={{ ...year, board: '全年睡眠色带' }}
        value={grain === 'day' ? 'month' : grain}
        onChange={props.onChange}
      />
    );
  }
  return (
    <Options
      label="展示粒度"
      options={year}
      value={grain === 'week' ? 'week' : 'month'}
      onChange={onChange}
    />
  );
}
