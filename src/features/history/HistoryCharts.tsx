import { useState } from 'react';
import {
  axisLabel,
  formatClockMinutes,
  formatDateShort,
  formatSignedShort,
  formatSleepShort,
  type Grain,
  type sleepPeriod,
} from '../../modules/analytics/index';
import {
  DEFAULT_SLEEP_ANCHOR,
  formatHuman,
  type SleepAnchor,
} from '../../modules/time-tracking/index';

type Period = ReturnType<typeof sleepPeriod>;
type Slot = Period['slots'][number];
type ChartProps = { period: Period; selected: number; onSelect: (index: number) => void };
const clock = (minutes: number | null) => (minutes === null ? '—' : formatClockMinutes(minutes));
const duration = (value: number | null) => (value === null ? '—' : formatHuman(value));
const sample = (slot: Slot) => `${slot.label} · 已记录 ${slot.recordedDays} / ${slot.dayCount} 天`;
const signed = (value: number | null) => (value === null ? '—' : formatSignedShort(value));

function Plot({
  period,
  selected,
  onSelect,
  title,
  kind,
  note,
}: ChartProps & {
  title: string;
  kind: 'duration' | 'interval' | 'drift';
  note: string;
}) {
  const { slots } = period;
  const plotLeft = kind === 'interval' ? 42 : 4;
  const plotRight = 316;
  const width = (plotRight - plotLeft) / slots.length;
  const size = Math.min(20, width * 0.7);
  const maximum = Math.max(9 * 3600000, ...slots.map((slot) => slot.avgSleepMs ?? 0));
  const drifts = slots.flatMap((slot) => slot.drift ?? []);
  const range = Math.max(3600000, ...drifts.map(Math.abs));
  const start = Math.min(1200, period.earliest ?? 1200);
  const end = Math.max(2160, period.lastWake ?? 2160);
  const vertical = (minute: number) => 14 + (86 * (minute - start)) / (end - start);
  const driftY = (ms: number) => 58 - (40 * ms) / range;
  const height = (ms: number) => (80 * ms) / maximum;
  const detail = (slot: Slot) =>
    kind === 'drift'
      ? `${signed(slot.drift)} · ${slot.comparable} 晚可比`
      : kind === 'duration'
        ? duration(slot.avgSleepMs)
        : `${clock(slot.bed)} → ${clock(slot.wake)}`;
  const active = slots[selected];
  return (
    <section className="history-chart-card">
      <div className="history-card-head">
        <span className="history-card-title">{title}</span>
        <span className="small muted">
          {active.label} · {detail(active)}
        </span>
      </div>
      <svg className="history-svg" viewBox="0 0 320 126" role="group" aria-label={title}>
        {kind === 'duration' && period.avgSleepMs !== null && (
          <line
            x1={plotLeft}
            x2={plotRight}
            y1={102 - height(period.avgSleepMs)}
            y2={102 - height(period.avgSleepMs)}
            stroke="#7bd0ff"
            strokeDasharray="3 4"
          />
        )}
        {kind === 'interval' &&
          [start, (start + end) / 2, end].map((value) => (
            <g key={value}>
              <line
                x1={plotLeft}
                x2={plotRight}
                y1={vertical(value)}
                y2={vertical(value)}
                stroke="#344050"
              />
              <text x={plotLeft - 6} y={vertical(value) - 3} textAnchor="end">
                {clock(value)}
              </text>
            </g>
          ))}
        {kind === 'drift' && (
          <>
            {drifts.length > 1 && (
              <rect
                x="4"
                width="312"
                y={driftY(Math.max(...drifts))}
                height={driftY(Math.min(...drifts)) - driftY(Math.max(...drifts))}
                fill="#7bd0ff12"
              />
            )}
            <line x1="4" x2="316" y1="58" y2="58" stroke="#677487" strokeDasharray="3 4" />
            {!drifts.length && (
              <text x="160" y="42" textAnchor="middle">
                还没有可比较的相邻两晚
              </text>
            )}
          </>
        )}
        {slots.map((slot, index) => {
          const columnLeft = plotLeft + index * width;
          const center = columnLeft + width / 2;
          const barHeight = height(slot.avgSleepMs ?? 0);
          const labelY = 102 - barHeight - 6;
          const offset = slot.drift;
          const active = selected === index;
          const color = (offset ?? 0) > 0 ? '#ff916f' : '#52d7b0';
          return (
            <g
              key={slot.key}
              role="button"
              tabIndex={0}
              aria-label={`${sample(slot)} · ${detail(slot)}`}
              aria-pressed={active}
              onClick={() => onSelect(index)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelect(index);
                }
              }}
            >
              <title>
                {sample(slot)} · {detail(slot)}
              </title>
              <rect
                x={columnLeft}
                width={width}
                height="125"
                rx="3"
                fill={active ? '#7bd0ff20' : 'transparent'}
              />
              {kind === 'duration' && slot.avgSleepMs !== null && (
                <>
                  <rect
                    x={center - size / 2}
                    y={102 - barHeight}
                    width={size}
                    height={barHeight}
                    rx="2"
                    fill={active ? '#93e2ff' : '#548eff'}
                  />
                  {slots.length <= 7 && (
                    <>
                      <rect
                        x={center - 17}
                        y={labelY - 10}
                        width="34"
                        height="14"
                        rx="3"
                        fill="var(--card, #171b22)"
                      />
                      <text x={center} y={labelY} textAnchor="middle">
                        {formatSleepShort(slot.avgSleepMs)}
                      </text>
                    </>
                  )}
                </>
              )}
              {kind === 'interval' && slot.bed !== null && slot.wake !== null && (
                <rect
                  x={center - size / 2}
                  y={vertical(slot.bed)}
                  width={size}
                  height={Math.max(1, vertical(slot.wake) - vertical(slot.bed))}
                  rx="3"
                  fill={active ? '#93e2ff' : '#857cf2'}
                />
              )}
              {kind === 'drift' && offset !== null && (
                <>
                  <line
                    x1={center}
                    x2={center}
                    y1="58"
                    y2={driftY(offset)}
                    stroke={color}
                    strokeWidth="2"
                  />
                  <circle cx={center} cy={driftY(offset)} r={Math.min(3, width / 3)} fill={color} />
                  {slots.length <= 7 && (
                    <text
                      x={center}
                      y={driftY(offset) + (offset > 0 ? -6 : 11)}
                      textAnchor="middle"
                    >
                      {signed(offset)}
                    </text>
                  )}
                </>
              )}
              {(!slot.recordedDays || (kind === 'drift' && offset === null)) &&
                slots.length <= 12 && (
                  <text x={center} y="103" textAnchor="middle">
                    —
                  </text>
                )}
              <text x={center} y="121" textAnchor="middle">
                {axisLabel(slots, index)}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="history-chart-note">{note}</p>
    </section>
  );
}

function DurationChart(props: ChartProps) {
  return (
    <Plot
      {...props}
      title={props.period.slots.length === 7 ? '每天睡了多久' : '睡眠时长'}
      kind="duration"
      note={`含补觉，虚线为本期平均 ${duration(props.period.avgSleepMs)}。空白表示没有记录。`}
    />
  );
}
function IntervalChart(props: ChartProps) {
  return (
    <Plot
      {...props}
      title="睡眠区间"
      kind="interval"
      note="每条色带从主睡眠入睡延伸至起床，跨午夜连续显示。"
    />
  );
}
function DriftChart(props: ChartProps) {
  return (
    <Plot
      {...props}
      title="相对参考截止的偏移"
      kind="drift"
      note={`橙色晚睡，绿色提前。仅比较相邻两晚，按有符号偏移取均值。全期 ${props.period.comparable} 晚可比，平均绝对偏移 ${duration(props.period.avgAbsDriftMs)}。`}
    />
  );
}

export function HistoryCharts({
  period,
  grain,
  target = DEFAULT_SLEEP_ANCHOR,
  weekly,
  onOpen,
}: {
  period: Period;
  grain: Grain;
  target?: SleepAnchor;
  weekly: boolean;
  onOpen: (date: number) => void;
}) {
  const [selected, onSelect] = useState(() =>
    Math.max(0, period.slots.map((slot) => !!slot.recordedDays).lastIndexOf(true)),
  );
  const active = period.slots[selected];
  const props = { period, selected, onSelect };
  const spread = (first: number | null, last: number | null) =>
    first === null || last === null
      ? '—'
      : `${clock(first)}–${clock(last)} · 跨度 ${duration((last - first) * 60000)}`;
  return (
    <>
      <section className="history-chart-card rhythm">
        {!weekly && (
          <>
            <span className="history-hero-kicker">
              日均睡眠 · 已记录 {period.recordedDays} / {period.dayCount} 天
            </span>
            <strong className="history-hero-number mono">{duration(period.avgSleepMs)}</strong>
            <span>
              平均入睡 {clock(period.bed)} · 起床 {clock(period.wake)}
            </span>
            <span>入睡波动 {spread(period.earliest, period.latest)}</span>
          </>
        )}
        <span>起床波动 {spread(period.firstWake, period.lastWake)}</span>
        <strong>
          目标锚点达标率 {period.hitRate === null ? '—' : `${(100 * period.hitRate).toFixed(1)}%`} ·{' '}
          {period.hits} / {period.recordedDays} 晚
        </strong>
        <small>
          按当前目标 {target.targetTime} 回看，主睡眠不晚于目标即达标。
          {target.tonight ? '仅今晚调整按对应夜计算。' : ''}
        </small>
      </section>
      {grain === 'board' && (
        <section className="history-chart-card">
          <div className="history-card-title">全年睡眠色带</div>
          <p className="history-chart-note">
            每格一天 · 睡眠越久蓝色越深 · 灰格无记录 · 点击查看当天
          </p>
          {period.ribbon.map((values, index) => (
            <div className="sleep-ribbon" key={index}>
              <button aria-pressed={index === selected} onClick={() => onSelect(index)}>
                {index + 1}月
              </button>
              {values.map((amount, day) => {
                const date = period.slots[index].dates[day];
                return (
                  <button
                    key={date}
                    disabled={amount === null}
                    aria-label={`${formatDateShort(date)} ${duration(amount)}`}
                    style={{
                      background:
                        amount === null
                          ? 'var(--line)'
                          : `hsl(211 85% ${90 - 50 * Math.min(1, amount / 43200000)}%)`,
                    }}
                    onClick={() => onOpen(date)}
                  />
                );
              })}
            </div>
          ))}
        </section>
      )}
      <div className="history-axis">
        <button aria-label="前一格" disabled={!selected} onClick={() => onSelect(selected - 1)}>
          ‹
        </button>
        <span>
          {sample(active)}
          <br />
          {duration(active.avgSleepMs)} · {clock(active.bed)}–{clock(active.wake)} ·{' '}
          {signed(active.drift)}
        </span>
        <button
          aria-label="后一格"
          disabled={selected === period.slots.length - 1}
          onClick={() => onSelect(selected + 1)}
        >
          ›
        </button>
      </div>
      <DurationChart {...props} />
      <IntervalChart {...props} />
      <DriftChart {...props} />
      <button className="btn ghost block" onClick={() => onOpen(active.dates[0])}>
        查看 {active.label} 的日历明细
      </button>
    </>
  );
}
