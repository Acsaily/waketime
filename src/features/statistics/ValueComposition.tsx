import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Settings } from '../../application/index';
import {
  tierTrend,
  type CategoryPeriod,
  type valueComposition,
} from '../../modules/analytics/index';
import { categoryColor } from '../../modules/classification/index';
import { formatHuman } from '../../modules/time-tracking/index';

type Composition = ReturnType<typeof valueComposition>;
type Tier = Composition['rows'][number];

export function ValueComposition({
  composition: { rows, totalMs },
  focused,
  categories,
  onFocus,
  onReset,
}: {
  composition: Composition;
  focused?: Tier;
  categories: Settings['categories'];
  onFocus: (id: string) => void;
  onReset: () => void;
}) {
  return (
    <section className="section value-chart" aria-label="时间价值构成">
      <button type="button" className="section-head value-heading" onClick={onReset}>
        <span>时间价值构成</span>
        {focused ? <span>↺ 恢复全部</span> : <small>点档位看趋势</small>}
      </button>
      {totalMs ? (
        <>
          <div className="value-summary">
            <b>{formatHuman(totalMs)}</b> 清醒与睡眠合计
          </div>
          <div className="value-stack" role="group" aria-label="按色块选择档位">
            {rows
              .filter((row) => row.ms > 0)
              .map((row) => (
                <button
                  type="button"
                  key={row.id}
                  aria-label={`${row.name}色块 ${row.percent}%`}
                  aria-pressed={focused?.id === row.id}
                  style={{ background: row.color, flexGrow: row.ms }}
                  onClick={() => onFocus(row.id)}
                />
              ))}
          </div>
          {(focused ? [focused] : rows).map((row) => (
            <button
              type="button"
              key={row.id}
              className="value-row"
              aria-label={`${row.name} ${formatHuman(row.ms)} ${row.percent}%`}
              aria-pressed={focused?.id === row.id}
              onClick={() => onFocus(row.id)}
            >
              <i style={{ background: row.color }} />
              <span>{row.name}</span>
              <span>{formatHuman(row.ms)}</span>
              <b>{row.percent}%</b>
            </button>
          ))}
          {focused && (
            <div className="value-groups">
              <p className="tiny">档位内大类占比</p>
              {focused.groups.length ? (
                focused.groups.map((group) => (
                  <div className="value-row" key={group.id}>
                    <i style={{ background: categoryColor(group.id, categories) }} />
                    <span>{group.name}</span>
                    <span>{formatHuman(group.ms)}</span>
                    <b>{group.percent}%</b>
                  </div>
                ))
              ) : (
                <p className="hint">本期该档位没有记录。</p>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="hint">这段时间还没有记录。</p>
      )}
    </section>
  );
}

export function TierTrendChart({
  period,
  sleepTotals,
  settings,
  focused,
  chartLabel,
}: {
  period: CategoryPeriod;
  sleepTotals: number[];
  settings: Settings;
  focused: Tier;
  chartLabel: (period: CategoryPeriod, index: number) => string | null;
}) {
  const { categories, valueTiers } = settings;
  const chart = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<number | null>(null);
  useLayoutEffect(() => {
    chart.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focused.id]);
  const trend = useMemo(
    () => tierTrend(period, sleepTotals, focused.id, categories, valueTiers),
    [period, sleepTotals, focused.id, categories, valueTiers],
  );
  const hour = 3600000;
  const maxHours = Math.max(1, Math.ceil(Math.max(...trend.map((point) => point.ms)) / hour));
  const title = `${focused.name}趋势与占比`;
  const position = (index: number) => 36 + (index * 228) / (trend.length - 1);
  const pointLabel = (index: number) => {
    const { ms, percent } = trend[index];
    return `${period.buckets[index].label} ${percent === null ? '无记录' : `${formatHuman(ms)} · ${percent.toFixed(1)}%`}`;
  };
  const series = (metric: 'duration' | 'share') => {
    const values = trend.map(({ ms, percent }) =>
      percent === null ? null : metric === 'duration' ? ms / (maxHours * hour) : percent / 100,
    );
    const path = values
      .map((value, index) =>
        value === null
          ? ''
          : `${values[index - 1] == null ? 'M' : 'L'}${position(index)},${114 - value * 104}`,
      )
      .join(' ');
    return (
      <g className={metric}>
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        {values.map(
          (value, index) =>
            value !== null && (
              <circle
                key={index}
                cx={position(index)}
                cy={114 - value * 104}
                r="2.6"
                fill="currentColor"
              />
            ),
        )}
      </g>
    );
  };
  return (
    <section className="section stats-trend tier-trend" ref={chart}>
      <div className="section-head">
        <span>{title}</span>
        <span className="small muted">{period.label}</span>
      </div>
      <div className="trend-key">
        <span>投入时长</span>
        <span>{period.mode === 'year' ? '每月' : '每日'}占比</span>
        <output>{selected === null ? '点曲线看数值' : pointLabel(selected)}</output>
      </div>
      <svg viewBox="0 0 300 138" role="img" aria-label={title}>
        {[0, 0.5, 1].map((ratio) => (
          <g key={ratio} transform={`translate(0 ${114 - 104 * ratio})`}>
            <line x1="32" x2="268" stroke="var(--line)" strokeDasharray="3 3" />
            <text x="0" y="3">
              {maxHours * ratio}h
            </text>
            <text x="300" y="3" textAnchor="end">
              {ratio * 100}%
            </text>
          </g>
        ))}
        {series('duration')}
        {series('share')}
        {period.buckets.map((bucket, index) => (
          <g key={bucket.key}>
            {selected === index && (
              <line
                x1={position(index)}
                x2={position(index)}
                y1="10"
                y2="114"
                stroke="var(--muted)"
                strokeDasharray="2 3"
              />
            )}
            <text x={position(index)} y="133" textAnchor="middle">
              {chartLabel(period, index)}
            </text>
            <rect
              x={position(index) - 114 / (trend.length - 1)}
              width={228 / (trend.length - 1)}
              height="138"
              fill="transparent"
              onClick={() => setSelected(index)}
            >
              <title>{pointLabel(index)}</title>
            </rect>
          </g>
        ))}
      </svg>
    </section>
  );
}
