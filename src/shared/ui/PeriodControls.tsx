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

export function Granularity({
  mode,
  grain,
  onChange,
  history = false,
}: {
  mode: StatsMode;
  grain: Grain;
  onChange: (grain: Grain) => void;
  history?: boolean;
}) {
  if (mode === 'week') return <span className="small muted">按天</span>;
  return mode === 'month' ? (
    <Options
      label="展示粒度"
      options={{ day: '按天', week: '按周均' }}
      value={grain === 'week' ? 'week' : 'day'}
      onChange={onChange}
    />
  ) : (
    <Options
      label="展示粒度"
      options={{ month: '按月', week: '按周', board: history ? '全年睡眠色带' : '全年分层色板' }}
      value={grain === 'day' ? 'month' : grain}
      onChange={onChange}
    />
  );
}
