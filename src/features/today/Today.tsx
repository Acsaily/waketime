import { useEffect, useRef, useState } from 'react';
import type { AppApi } from '../../application/index';
import { SegmentEditor } from '../../shared/ui/SegmentEditor';
import { TodayCategorySummary } from './TodayCategorySummary';
import { Timeline } from '../../shared/ui/Timeline';
import { ReconstructionDialog } from '../../shared/ui/ReconstructionDialog';
import type { Segment } from '../../modules/time-tracking/index';
import {
  deriveTimerDisplay,
  formatClock,
  formatDuration,
  formatHuman,
} from '../../modules/time-tracking/index';
import { categoryOf, summarizeCycle } from '../../modules/time-tracking/index';
import {
  buildCalendarDayTotals,
  dateKeyOfMs,
  startOfLocalDayMs,
  wakeDateOf,
} from '../../modules/analytics/index';

export function Today({ api }: { api: AppApi }) {
  const { live, data, error, screenshotUrl } = api;
  const now =
    live?.clockAnomaly && live.effectiveAtMs !== undefined && live.observedAtMs !== undefined
      ? live.effectiveAtMs + Math.max(0, api.now - live.observedAtMs)
      : api.now;
  const [backfillOpen, setBackfillOpen] = useState(false);
  const [confirmStart, setConfirmStart] = useState('');
  const [confirmEnd, setConfirmEnd] = useState('');
  const [editor, setEditor] = useState<{
    cycleId: string;
    segment: Segment;
    afterLap: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [lapPulse, setLapPulse] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const locked = useRef(false);
  const [shotUrl, setShotUrl] = useState<string | null>(null);
  const [shotOpen, setShotOpen] = useState(false);

  // 自然日展示跟随本地时钟；周期只由真实睡眠或显式恢复改变。
  const active = live !== null && live.status !== 'idle' && live.cycleId !== '';
  const cycle = active ? data.cycles.find((c) => c.id === live?.cycleId) : undefined;
  const segments: Segment[] = active ? live!.segments : [];
  const needsReview = live?.lifecycle === 'needs-review' || Boolean(live?.maintenanceOperationId);
  const running = live?.status === 'running' && !needsReview;
  const openSegment = segments.find((s) => s.endAtMs === 0);
  const napping = running && !!openSegment && categoryOf(openSegment) === 'sleep';
  const timer = active && live ? deriveTimerDisplay(live.wakeAtMs, live.targetAtMs, now) : null;
  const overrun = timer?.phase === 'overrun';
  const current =
    cycle && live
      ? {
          ...cycle,
          sleepAtMs: live.sleepAtMs,
          wakeAtMs: live.wakeAtMs,
          targetAtMs: live.targetAtMs,
          unknownIntervals: live.unknownIntervals ?? cycle.unknownIntervals,
          reviewBoundary: live.reviewBoundary ?? cycle.reviewBoundary,
          session: {
            id: live.sessionId,
            status: running ? ('running' as const) : ('ended' as const),
            startedAtMs: live.sessionStartedAtMs,
            segments,
          },
        }
      : null;
  const totals = current ? summarizeCycle(current, now) : null;
  const localMidnight = startOfLocalDayMs(api.now);
  const today = buildCalendarDayTotals(
    data.cycles
      .filter((c) => (c.closedAtMs ?? Infinity) > localMidnight)
      .map((c) => (current?.id === c.id ? current : c)),
    now,
    data.unknownIntervals,
    api.now,
  ).get(dateKeyOfMs(api.now));
  const todaySummary = (
    <section className="section" aria-label="今日累计">
      <div className="section-head">
        <span>今日累计</span>
        <span className="muted small">从本地 00:00 起</span>
      </div>
      <p className="hint">
        清醒 {formatHuman(today?.totalMs ?? 0)} · 睡眠 {formatHuman(today?.sleepMs ?? 0)}
        {today?.unknownMs ? ` · 待确认 ${formatHuman(today.unknownMs)}` : ''}
      </p>
      {Boolean(today?.totalMs) && today ? (
        <TodayCategorySummary totals={today} categories={data.settings.categories} />
      ) : null}
    </section>
  );
  const budget = Math.max(
    0,
    86_400_000 - (totals?.totalSleepMs ?? (live ? live.wakeAtMs - live.sleepAtMs : 0)),
  );
  const pendingNotes = segments.filter(
    (s) => s.endAtMs > 0 && !s.note?.trim() && s.source === 'notification',
  );

  useEffect(() => {
    let cancelled = false;
    setShotUrl(null);
    if (cycle?.screenshotPath) {
      screenshotUrl(cycle.screenshotPath)
        .then((url) => {
          if (!cancelled) setShotUrl(url);
        })
        .catch((e) => {
          if (!cancelled) setActionError('睡眠截图读取失败：' + String(e));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [cycle?.screenshotPath, screenshotUrl]);

  // ref 在第一个 await 前上锁，防止同一渲染周期内双击。
  const perform = async (label: string, action: () => Promise<unknown>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (e) {
      setActionError(`${label}失败：${e instanceof Error ? e.message : String(e)}。请重试。`);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const onLap = () => {
    if (!running || napping || !live) return;
    const cycleId = live.cycleId;
    void perform('计次', async () => {
      const state = await api.lap('');
      api.feedback(data.settings, 'lap');
      setLapPulse((n) => n + 1);
      const ended = state.segments.filter((s) => s.endAtMs > 0).slice(-1)[0];
      if (ended) setEditor({ cycleId, segment: ended, afterLap: true });
    });
  };
  const onEditSegment = (segment: Segment) => {
    if (live && !busy) setEditor({ cycleId: live.cycleId, segment, afterLap: false });
  };
  const onCloseDay = () => {
    if (
      locked.current ||
      !window.confirm(
        '结束这个作息周期？结束后不能再向该周期计次，历史仍可编辑。下次起床后可点「记录睡眠」。',
      )
    )
      return;
    void perform('结束本周期', api.closeCycle);
  };

  if (!active) {
    return (
      <div className="page">
        {todaySummary}
        <div className="hero-card empty">
          <div className="hero-title">没有运行中的作息周期</div>
          <p className="hint">起床后点「记录睡眠」，填入睡眠起止，计时从实际起床时刻算起。</p>
          {data.cycles.some((c) => c.closedAtMs === null && c.lifecycle === 'needs-review') && (
            <p role="status">
              有未接续的历史周期。请在设置中选择备份并确认接续，历史记录不会自动开始计时。
            </p>
          )}
        </div>
        {actionError || error ? (
          <p className="error" role="alert">
            {actionError || error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="page" aria-busy={busy}>
      {todaySummary}
      <div className="sleep-card">
        <div className="sleep-head">
          <span>当前周期 · {wakeDateOf(live!.wakeAtMs)} 起床</span>
          <span className="mono">
            {formatClock(live!.sleepAtMs)} → {formatClock(live!.wakeAtMs)}
          </span>
        </div>
        <div className="sleep-body">
          <div>
            <div className="big-num">
              {formatHuman(totals?.totalSleepMs ?? live!.wakeAtMs - live!.sleepAtMs)}
            </div>
            <div className="muted small">总睡眠（含补觉）</div>
          </div>
          <div>
            <div className="big-num">{formatHuman(budget)}</div>
            <div className="muted small">清醒预算</div>
          </div>
          {cycle?.sleepMetrics.score !== null && cycle?.sleepMetrics.score !== undefined ? (
            <div>
              <div className="big-num">{cycle.sleepMetrics.score}</div>
              <div className="muted small">手表得分</div>
            </div>
          ) : null}
        </div>
        {totals ? (
          <p className="tiny">
            主睡眠 {formatHuman(totals.mainSleepMs)}，补觉 {formatHuman(totals.napMs)}
          </p>
        ) : null}
        <div className="sleep-foot">
          <span className="muted small">
            参考截止 {formatClock(live!.targetAtMs)}（固定） · 已完成{' '}
            {segments.filter((s) => s.endAtMs > 0).length} 段
          </span>
          <button className="link" disabled={busy} onClick={onCloseDay}>
            结束本周期
          </button>
        </div>
        {shotUrl ? (
          <button className="shot-thumb" onClick={() => setShotOpen(true)}>
            <img src={shotUrl} alt="小米睡眠截图" />
            <span>睡眠截图</span>
          </button>
        ) : null}
      </div>

      <div className={`countdown-card ${overrun ? 'over' : ''}`}>
        <div className="card-label">{overrun ? '已超时（超过参考截止）' : '距参考截止剩余'}</div>
        <div className="countdown-value">{timer ? formatDuration(timer.valueMs) : '--:--:--'}</div>
        <div className="progress">
          <div
            className="progress-fill"
            style={{ width: `${Math.round((timer?.progress ?? 0) * 100)}%` }}
          />
        </div>
        <div className="muted small">
          距本次起床 {timer ? formatDuration(timer.sinceWakeMs) : '--'}（含补觉，不等于实际清醒）
        </div>
        <p className="hint">
          参考截止为本周期主睡眠开始 + 24 小时，补觉不会顺延；剩余时间按真实时钟继续走。
        </p>
      </div>

      <div className={`stopwatch-card ${napping ? 'napping' : ''}`}>
        <div className="section-head">
          <span className="card-label">本周期实际清醒（不含补觉）</span>
          {napping ? (
            <span className="nap-status" role="status">
              补觉中 · 秒表暂停
            </span>
          ) : null}
        </div>
        {Boolean(totals?.unknownMs) && (
          <div>
            <p className="warn-text">待确认 {formatHuman(totals!.unknownMs)}，不计入清醒或睡眠。</p>
            {!needsReview &&
              live?.revision !== undefined &&
              live.unknownIntervals
                ?.filter((u) => u.endAtMs !== null)
                .map((u) => (
                  <button
                    key={u.id}
                    className="btn ghost block"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          `确认 ${new Date(u.startAtMs).toLocaleString()} 至 ${new Date(u.endAtMs!).toLocaleString()} 一直清醒？`,
                        )
                      )
                        void perform('确认清醒', () =>
                          api.confirmAwake(u.startAtMs, u.endAtMs!, live.revision!),
                        );
                    }}
                  >
                    确认 {formatHuman(u.endAtMs! - u.startAtMs)} 空档为清醒
                  </button>
                ))}
          </div>
        )}
        <div className="stopwatch-value" key={lapPulse}>
          {formatDuration(totals?.awakeMs ?? timer?.sinceWakeMs ?? 0)}
        </div>
        <div className="stopwatch-actions">
          {needsReview ? (
            <div>
              <p role="status">
                作息待确认 · 未知 {formatHuman(totals?.unknownMs ?? 0)}，普通计时已暂停。
                {live?.reviewBoundary?.blockedDuringNap
                  ? ' 拦截时正在补觉，请核对真实醒来时刻。'
                  : ''}
              </p>
              <button
                className="btn block"
                disabled={busy || Boolean(live?.maintenanceOperationId)}
                onClick={() => setBackfillOpen(true)}
              >
                补录睡眠并重建
              </button>
              {live?.reviewBoundary?.blockedAtMs &&
              live.revision !== undefined &&
              !live.maintenanceOperationId ? (
                <div>
                  <label className="field">
                    确认区间开始（留空按拦截边界）
                    <input
                      type="datetime-local"
                      value={confirmStart}
                      onChange={(e) => setConfirmStart(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    确认区间结束（留空按现在）
                    <input
                      type="datetime-local"
                      value={confirmEnd}
                      onChange={(e) => setConfirmEnd(e.target.value)}
                    />
                  </label>
                  <button
                    className="btn block"
                    disabled={busy}
                    onClick={() => {
                      const start = confirmStart
                        ? new Date(confirmStart).getTime()
                        : live.reviewBoundary!.blockedAtMs!;
                      const end = confirmEnd ? new Date(confirmEnd).getTime() : now;
                      if (
                        window.confirm(
                          `确认从 ${new Date(start).toLocaleString()} 至 ${new Date(end).toLocaleString()} 一直清醒？其余未知保留，下一次检查将在 12 小时后。`,
                        )
                      )
                        void perform('确认清醒', () =>
                          api.confirmAwake(start, end, live.revision!),
                        );
                    }}
                  >
                    确认持续清醒并继续
                  </button>
                </div>
              ) : null}
            </div>
          ) : running ? (
            napping ? (
              <button
                className="btn primary block"
                disabled={busy}
                onClick={() => void perform('结束补觉', api.endNap)}
              >
                结束补觉
              </button>
            ) : (
              <>
                <button className="btn primary" disabled={busy} onClick={onLap}>
                  计次
                </button>
                <button
                  className="btn ghost"
                  disabled={busy}
                  onClick={() => void perform('结束计时', api.endSession)}
                >
                  结束计时
                </button>
              </>
            )
          ) : (
            <button
              className="btn primary block"
              disabled={busy}
              onClick={() => void perform('继续计时', api.restartSession)}
            >
              继续计时
            </button>
          )}
        </div>
        {running && !napping ? (
          <button
            className="btn ghost block nap-action"
            disabled={busy}
            onClick={() => void perform('开始补觉', api.startNap)}
          >
            开始补觉
          </button>
        ) : null}
        <p className="tiny">
          {needsReview
            ? '超出安全记录边界后的时间不会计入清醒或睡眠。'
            : napping
              ? '醒来后点「结束补觉」，自动开始新的未分类清醒段。补觉期间不能计次。'
              : running
                ? '计次先结束当前段，再填写该段的分类与备注；补觉会单独记录，不计入清醒。'
                : '计次已暂停，暂停空档仍计入实际清醒。要记录补觉，请先继续计时，再点「开始补觉」。'}
        </p>
        {busy ? (
          <p className="hint" role="status">
            正在处理，请稍候…
          </p>
        ) : null}
        {actionError ? (
          <p className="error" role="alert">
            {actionError}
          </p>
        ) : null}
      </div>

      {pendingNotes.length > 0 ? (
        <button
          className="pending-note"
          disabled={busy}
          onClick={() => onEditSegment(pendingNotes[pendingNotes.length - 1])}
        >
          通知栏有 {pendingNotes.length} 段还没写备注，点这里补分类与备注
        </button>
      ) : null}
      <div className="section">
        <div className="section-head">
          <span>当前周期时间轴</span>
          <span className="muted small">{segments.length} 段</span>
        </div>
        <p className="tiny">点任意段编辑分类、备注、拆分或合并相邻连续段。</p>
        <Timeline
          categories={data.settings.categories}
          segments={segments}
          now={now}
          onEdit={onEditSegment}
          disabled={busy}
        />
      </div>

      {backfillOpen && (
        <ReconstructionDialog api={api} initialDate={now} onClose={() => setBackfillOpen(false)} />
      )}
      {editor && editor.cycleId === live!.cycleId ? (
        <SegmentEditor
          key={`${editor.cycleId}:${editor.segment.id}`}
          segment={editor.segment}
          segments={segments}
          now={now}
          quickNotes={data.settings.quickNotes}
          title={editor.afterLap ? '刚结束的这一段' : '编辑这一段'}
          onClose={() => setEditor(null)}
          onSplit={(input) => api.splitSegment(editor.cycleId, editor.segment.id, input)}
          categories={data.settings.categories}
          onSave={(patch) => api.updateSegment(editor.cycleId, editor.segment.id, patch)}
          onMerge={(firstId, secondId, category) =>
            api.mergeSegments(editor.cycleId, firstId, secondId, category)
          }
          onFeedback={(kind) => api.feedback(data.settings, kind)}
        />
      ) : null}
      {shotOpen && shotUrl ? (
        <div
          className="shot-mask"
          role="dialog"
          aria-label="睡眠截图"
          onClick={() => setShotOpen(false)}
        >
          <img src={shotUrl} alt="小米睡眠截图" onClick={(e) => e.stopPropagation()} />
          <button className="btn ghost" onClick={() => setShotOpen(false)}>
            关闭截图
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
