import {
  axisLabel,
  type Board,
  type Dimension,
  type TimeSlot,
} from '../../modules/analytics/index';
import { Granularity, Options } from '../../shared/ui/PeriodControls';
import { coverage, display, views, type BoardControls, type Preferences } from './boardControls';

type Point = ReturnType<Board['series']>[number];

function selectSlot({ focus, select }: BoardControls, { key, dates, label }: TimeSlot) {
  select({ ...focus, slot: focus.slot?.key === key ? undefined : { key, dates, label } });
}

function line(points: Point[], key: 'value' | 'sleep', max: number) {
  const segments: string[][] = [];
  const dots = points.map((point, index) => {
    const value = point[key];
    if (value === null) return null;
    const left = (300 * (index + 0.5)) / points.length;
    const top = 150 - (148 * value) / max;
    if (points[index - 1]?.[key] == null) segments.push([]);
    segments.at(-1)!.push(`${left},${top}`);
    return <circle key={point.key} cx={left} cy={top} r={points.length > 31 ? 1.4 : 2.5} />;
  });
  return (
    <g className={key}>
      {segments.map((part, index) => (
        <polyline
          key={index}
          className={key === 'sleep' ? 'sleep-line' : ''}
          points={part.join(' ')}
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {dots}
    </g>
  );
}

export function SeriesChart({
  controls,
  kind,
  dimension,
}: {
  controls: BoardControls;
  kind: Preferences['trend'] | 'composition';
  dimension: Dimension;
}) {
  const { board, focus, settings } = controls;
  const points = board.series(kind, dimension);
  const bars = kind === 'bars' || kind === 'composition' || kind === 'weekday';
  const max = Math.max(
    1,
    ...points.flatMap((point) => [
      point.value ?? 0,
      kind === 'composition' ? 0 : (point.sleep ?? 0),
    ]),
  );
  const label = (point: Point) =>
    `${point.label} · ${coverage(point.data)} · ${display(point.value, point.unit)}${point.sleep === null || kind === 'composition' ? '' : ` · 睡眠 ${display(point.sleep, point.unit)}`}`;
  const active = points.find((point) => point.key === focus.slot?.key);
  const title =
    kind === 'composition'
      ? '价值趋势堆叠'
      : board.selected
        ? `${settings.categories.find((item) => item.id === focus.category?.id)?.name ?? '所选档位'}趋势`
        : '分类合计趋势';
  return (
    <>
      {controls.measure === 'total' && points[0].unit === 'average' && (
        <p className="tiny">当前视角按日均显示</p>
      )}
      <div className="stats-chart">
        <div className="stats-chart-grid" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <div className="stats-bars" role="group" aria-label={`${title}时间轴`}>
          {points.map((point, index) => (
            <button
              type="button"
              className="stats-bar-col"
              key={point.key}
              aria-pressed={point.highlighted}
              aria-label={label(point)}
              disabled={!point.data.days}
              onClick={() => selectSlot(controls, point)}
            >
              <div className="bar-space">
                {bars && point.data.total > 0 && (
                  <div
                    className="stats-bar"
                    style={{ height: `${(100 * (point.value ?? 0)) / max}%` }}
                  >
                    {point.stack.map((item) => (
                      <span
                        key={item.id}
                        style={{
                          height: `${(100 * item.ms) / point.data.total}%`,
                          background: item.color,
                          opacity: item.dim ? 0.18 : 1,
                        }}
                        title={`${item.name} ${display(item.ms)}`}
                      />
                    ))}
                  </div>
                )}
              </div>
              <small>{kind === 'weekday' ? point.label : axisLabel(points, index)}</small>
            </button>
          ))}
        </div>
        <svg
          className="stats-line"
          role="img"
          aria-label={title}
          viewBox="0 0 300 150"
          preserveAspectRatio="none"
        >
          {kind !== 'composition' && (
            <>
              {line(points, 'value', max)}
              {line(points, 'sleep', max)}
            </>
          )}
        </svg>
      </div>
      <output className="board-caption">
        {active ? label(active) : `点选时段查看数值 · 最高 ${display(max, points[0].unit)}`}
      </output>
    </>
  );
}

function TierTrendChart({ controls, name }: { controls: BoardControls; name: string }) {
  const { board, focus } = controls;
  const points = board.series('bars', 'tier');
  const maximum = Math.max(
    1,
    Math.ceil(
      Math.max(
        ...points.map(
          (point) =>
            point.data.total / (board.bucketMeasure === 'average' ? point.data.days || 1 : 1),
        ),
      ) / 3600000,
    ),
  );
  const duration = (point: Point) =>
    point.data.total / (board.bucketMeasure === 'average' ? point.data.days || 1 : 1);
  const share = (point: Point) => point.data.total / (point.data.full || 1);
  const position = (index: number) => 36 + (index * 228) / (points.length - 1);
  const label = (point: Point) =>
    `${point.label} ${point.data.days ? `${display(duration(point))} · ${display(share(point) * 100, 'share')}` : '无记录'} · ${coverage(point.data)}`;
  const current = points.find((point) => point.key === focus.slot?.key);
  const series = (metric: 'duration' | 'share') => {
    const values = points.map((point) =>
      !point.data.days
        ? null
        : metric === 'duration'
          ? duration(point) / (maximum * 3600000)
          : share(point),
    );
    const path = values
      .map((amount, index) =>
        amount === null
          ? ''
          : `${values[index - 1] == null ? 'M' : 'L'}${position(index)},${114 - 104 * amount}`,
      )
      .join(' ');
    return (
      <g className={metric}>
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        {values.map(
          (amount, index) =>
            amount !== null && (
              <circle
                key={index}
                cx={position(index)}
                cy={114 - 104 * amount}
                r="2.5"
                fill="currentColor"
              />
            ),
        )}
      </g>
    );
  };
  return (
    <div className="tier-trend">
      <div className="trend-key">
        <span>{board.bucketMeasure === 'average' ? '日均时长' : '投入时长'}</span>
        <span>
          {points.length === 12
            ? '每月'
            : points.length > 31 || points.length < 7
              ? '每周'
              : '每日'}
          占比
        </span>
        <output>{current ? label(current) : '点曲线看数值'}</output>
      </div>
      <svg viewBox="0 0 300 138" role="img" aria-label={`${name}趋势与占比`}>
        {[0, 0.5, 1].map((ratio) => (
          <g key={ratio} transform={`translate(0 ${114 - 104 * ratio})`}>
            <line x1="32" x2="268" stroke="var(--line)" strokeDasharray="3 3" />
            <text x="0" y="3">
              {maximum * ratio}h
            </text>
            <text x="300" y="3" textAnchor="end">
              {100 * ratio}%
            </text>
          </g>
        ))}
        {series('duration')}
        {series('share')}
        {points.map((point, index) => (
          <g key={point.key}>
            {point.highlighted && (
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
              {axisLabel(points, index)}
            </text>
            <rect
              x={position(index) - 114 / (points.length - 1)}
              width={228 / (points.length - 1)}
              height="138"
              fill="transparent"
              onClick={() => selectSlot(controls, point)}
            >
              <title>{label(point)}</title>
            </rect>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function TimeTrend(controls: BoardControls) {
  const { board, focus, select, preferences, choose, level, granularity } = controls;
  const { trend, color } = preferences;
  const focused = board.composition.rows.find((item) => item.id === focus.tier);
  const all = !focus.category && focus.tier === undefined;
  const pick = (id: string) => select({ ...focus, category: { id, level } }, level);
  return (
    <section className="section stats-trend" aria-label="时间趋势">
      <div className="section-head">
        <span>时间趋势</span>
        {focus.tier !== undefined && !focus.category && (
          <small className="muted">聚焦档位 · {focused?.name ?? '未映射'}</small>
        )}
      </div>
      <Options
        label="趋势视角"
        options={views.trend}
        value={trend}
        onChange={(next) => {
          if (next === trend) return;
          choose({ trend: next });
          if (next === 'weekday' || trend === 'weekday') select({ ...focus, slot: undefined });
        }}
      />
      <Granularity {...granularity} />
      {granularity.mode === 'year' && granularity.grain === 'week' && trend !== 'weekday' && (
        <p className="tiny">按周一分组，跨年不足 4 天并入年内相邻周</p>
      )}
      {trend === 'bars' && (
        <Options
          label="趋势着色"
          options={views.color}
          value={color}
          onChange={(next) => choose({ color: next })}
        />
      )}
      <div className="stats-view-toggle" role="group" aria-label="趋势展示方式">
        <button
          className={all ? 'active' : ''}
          aria-pressed={all}
          onClick={() => select({ slot: focus.slot }, 'parent')}
        >
          全部分类
        </button>
        <button
          className={focus.category ? 'active' : ''}
          aria-pressed={!!focus.category}
          disabled={!board.shares.length}
          onClick={() => pick(board.shares[0].id)}
        >
          单分类
        </button>
      </div>
      {focus.category && (
        <div className="stats-category-picker">
          {board.shares.map((row) => (
            <button
              key={row.id}
              className={`chip ${row.selected ? 'active' : ''}`}
              aria-pressed={row.selected}
              onClick={() => pick(row.id)}
            >
              {row.name}
            </button>
          ))}
        </div>
      )}
      {!board.selected && (
        <div className="trend-key">
          <span>清醒</span>
          <span>睡眠</span>
        </div>
      )}
      <SeriesChart controls={controls} kind={trend} dimension={color} />
      {focused && trend === 'bars' && <TierTrendChart controls={controls} name={focused.name} />}
      <p className="tiny">
        {trend === 'rolling'
          ? '各时段末日向前 7 个自然日，仅计有效记录。'
          : trend === 'weekday'
            ? '周一至周日，按同一星期几的有效记录求日均。'
            : trend === 'cumulative'
              ? '从本期首日累计，空白时段断开。'
              : '柱高与实线对应所选分类，点柱子联动其他板块。'}
      </p>
    </section>
  );
}
