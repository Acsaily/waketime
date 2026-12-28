import { useState } from 'react';
import { formatDateShort, measureValue, type CategoryPeriod } from '../../modules/analytics/index';
import { formatClock, formatHuman, type Segment } from '../../modules/time-tracking/index';
import { Options } from '../../shared/ui/PeriodControls';
import { coverage, difference, display, type BoardControls } from './boardControls';
import { ValueComposition } from './ValueComposition';
import { TimeTrend } from './TimeTrend';
import { CategoryShare } from './CategoryShare';

export interface PendingSegmentRow {
  cycleId: string;
  segment: Segment;
  wakeAtMs: number;
}

interface PendingProps {
  pending: PendingSegmentRow[];
  busy: boolean;
  onAllocate: (row: PendingSegmentRow) => void;
  onEditPending: (row: PendingSegmentRow) => void;
}

function PendingCard({ pending, busy, onAllocate, onEditPending }: PendingProps) {
  const duration = (segment: Segment) =>
    Math.max(0, (segment.endAtMs || segment.startAtMs) - segment.startAtMs);
  return (
    <section className="section stats-pending">
      <div className="section-head">
        <span>睡前时间待分配</span>
        <span className="small muted">
          跨全部周期 · {formatHuman(pending.reduce((sum, row) => sum + duration(row.segment), 0))}
        </span>
      </div>
      <p className="hint">
        开启第二天时，最后一次计次到入睡的时段会自动归到这里。分配后会从「睡前时间」移到你选的分类，历史与统计同步更新。
      </p>
      <div className="pending-list">
        {pending.slice(0, 6).map((row) => (
          <div className="pending-row" key={`${row.cycleId}:${row.segment.id}`}>
            <div className="pending-head">
              <span className="mono">
                {formatDateShort(row.wakeAtMs)} {formatClock(row.segment.startAtMs)}–
                {formatClock(row.segment.endAtMs || row.segment.startAtMs)}
              </span>
              <span className="muted">{formatHuman(duration(row.segment))}</span>
            </div>
            <div className="pending-actions">
              <button className="btn" disabled={busy} onClick={() => onAllocate(row)}>
                选择分类分配…
              </button>
              <button className="chip" disabled={busy} onClick={() => onEditPending(row)}>
                细分 / 备注
              </button>
            </div>
          </div>
        ))}
      </div>
      {pending.length > 6 && (
        <p className="tiny">还有 {pending.length - 6} 段待分配，可在历史页逐段处理。</p>
      )}
    </section>
  );
}

export function CategoryStatsPanel({
  period,
  controls,
  ...pending
}: PendingProps & { period: CategoryPeriod; controls: BoardControls }) {
  const [open, setOpen] = useState(false);
  const { board, measure, setMeasure } = controls;
  const awake = period.totalMs + period.sleepMs;
  const ratio = awake ? Math.round((100 * period.totalMs) / awake) : null;
  const title = { total: '总清醒时间', average: '日均清醒时间', share: '清醒时间占比' }[measure];
  const current = measureValue(period.totalMs, board.coverage, measure);
  const prior = board.previousCoverage;
  const previous = measureValue(prior.full - (prior.totals.sleep ?? 0), prior, measure);
  const delta = current !== null && previous !== null ? current - previous : null;
  const change =
    delta === null
      ? '—'
      : measure === 'share'
        ? difference(delta, measure)
        : previous
          ? `${delta >= 0 ? '↑' : '↓'}${Math.round((100 * Math.abs(delta)) / previous)}%`
          : '—';
  return (
    <>
      <section
        className={`section stats-overview${open ? ' is-open' : ''}`}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={`${title}，点击${open ? '收起' : '展开'}睡眠时间与清醒睡眠比例`}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen(!open);
          }
        }}
      >
        <div className="stats-total-row">
          <div>
            <p className="tiny">
              {title} <em className="stats-expand-hint">{open ? '收起' : '展开'}</em>
            </p>
            <p className="stats-total">{display(current, measure)}</p>
            {measure !== 'total' && (
              <span className="tiny">本期合计 {awake ? formatHuman(period.totalMs) : '—'}</span>
            )}
          </div>
          <div className="stats-total-side">
            <span>{coverage(board.coverage)} · 空白日不计</span>
            <span>
              {change === '—' ? `${period.prevLabel} · —` : `较${period.prevLabel} ${change}`}
            </span>
            <span className="stats-expand-caret" aria-hidden="true">
              {open ? '▴' : '▾'}
            </span>
          </div>
        </div>
        {open && (
          <div className="stats-overview-extra">
            <div className="stats-overview-fact">
              <span>总睡眠时间</span>
              <b>{awake ? formatHuman(period.sleepMs) : '—'}</b>
            </div>
            <div className="stats-overview-fact">
              <span>清醒 : 睡眠</span>
              <b>{ratio === null ? '—' : `${ratio}% : ${100 - ratio}%`}</b>
            </div>
            {ratio !== null && (
              <div className="stats-split-bar" aria-hidden="true">
                <i className="awake" style={{ flexGrow: ratio }} />
                <i className="sleep" style={{ flexGrow: 100 - ratio }} />
              </div>
            )}
          </div>
        )}
        <p className="tiny">
          按起床日归档，主睡眠与补觉合并计算。{period.ongoing ? '本期仍在进行。' : ''}
        </p>
      </section>
      <ValueComposition {...controls} previous={period.prevLabel} />
      <Options
        label="数值口径"
        options={{ total: '合计', average: '日均', share: '占比%' }}
        value={measure}
        onChange={setMeasure}
      />
      <TimeTrend {...controls} />
      <CategoryShare {...controls} previous={period.prevLabel} />
      {pending.pending.length > 0 && <PendingCard {...pending} />}
    </>
  );
}
