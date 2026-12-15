import {
  formatClock,
  formatDate,
  formatDateTime,
  formatHuman,
} from '../../modules/time-tracking/index';

export function SegmentRange({ startAtMs, endAtMs }: { startAtMs: number; endAtMs: number }) {
  const end = !endAtMs
    ? '现在'
    : formatDate(startAtMs) === formatDate(endAtMs)
      ? formatClock(endAtMs)
      : formatDateTime(endAtMs);
  return (
    <span className="mono">
      <span style={{ whiteSpace: 'nowrap' }}>{formatDateTime(startAtMs)}</span> –{' '}
      <span style={{ whiteSpace: 'nowrap' }}>{end}</span>
    </span>
  );
}

export function shortDuration(ms: number) {
  return ms > 0 && ms < 60_000 ? '<1m' : formatHuman(ms);
}

export interface SegmentScope {
  startMs: number;
  endMs: number;
  periodMs: number;
}

export function SegmentSummary({
  startAtMs,
  endAtMs,
  now,
  scope,
}: {
  startAtMs: number;
  endAtMs: number;
  now: number;
  scope?: SegmentScope;
}) {
  const end = endAtMs || now;
  const crosses = scope && (startAtMs < scope.startMs || end > scope.endMs + 1);
  return (
    <>
      <p className="hint">
        <SegmentRange startAtMs={startAtMs} endAtMs={endAtMs} />
      </p>
      <p className="hint">
        整段 {shortDuration(Math.max(0, end - startAtMs))}
        {scope && ` · 本期 ${shortDuration(scope.periodMs)}`}
      </p>
      {crosses && (
        <p className="warn-text">
          保存会修改整段，包含本期以外的时间。只改一部分时，请先在「细分 / 备注」里拆分。
        </p>
      )}
    </>
  );
}
