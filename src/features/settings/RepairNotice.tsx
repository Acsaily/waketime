import { useMemo, useState } from 'react';
import type { AppApi } from '../../application/index';
import { addLocalDaysMs } from '../../modules/analytics/index';
import {
  findOverrunSegments,
  formatClock,
  formatDate,
  formatDuration,
} from '../../modules/time-tracking/index';

function clockFromWake(wakeAtMs: number, time: number) {
  const day = formatDate(time);
  if (day === formatDate(wakeAtMs)) return formatClock(time);
  return `${day === formatDate(addLocalDaysMs(wakeAtMs, 1)) ? '次日' : day} ${formatClock(time)}`;
}

export function RepairNotice({ api }: { api: AppApi }) {
  const rows = useMemo(() => findOverrunSegments(api.data.cycles), [api.data.cycles]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [count, setCount] = useState(0);
  if (!rows.length)
    return count ? (
      <p role="status" className="status">
        已修正 {count} 个越界尾段，记录已保存。
      </p>
    ) : null;
  const repair = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.repairOverruns(api.data.cycles);
      setCount(rows.length);
    } catch (reason) {
      setError(`修正失败，${String(reason)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="section repair-notice" aria-label="数据维护">
      <div className="section-head">
        数据维护<span>发现 {rows.length} 个越界尾段</span>
      </div>
      {rows.map(({ cycleId, wakeAtMs, closedAtMs, segment, overrunMs, repairedMs }) => (
        <div className="repair-row" key={`${cycleId}:${segment.id}`}>
          <b>
            {formatDate(wakeAtMs)} · 第 {segment.seq} 段
          </b>
          <p>
            原记录 {clockFromWake(wakeAtMs, segment.startAtMs)} –{' '}
            {clockFromWake(wakeAtMs, segment.endAtMs)}
            <br />
            周期结束于 {clockFromWake(wakeAtMs, closedAtMs)}
          </p>
          <div className="repair-preview">
            <span>
              越界时长<b>{formatDuration(overrunMs)}</b>
            </span>
            <span>
              修正后保留<b>{formatDuration(repairedMs)}</b>
            </span>
          </div>
          {!repairedMs && <p>整段在周期外，修正将移除此段及其备注。</p>}
        </div>
      ))}
      <p className="hint">仅裁去周期结束后的部分，正常片段保持原样。</p>
      <button className="btn block" disabled={busy} onClick={() => void repair()}>
        一键修正越界尾段
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
