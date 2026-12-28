import { useMemo, useRef, useState, type TouchEvent } from 'react';
import type { AppApi } from '../../application/index';
import type { Cycle, Segment } from '../../modules/time-tracking/index';
import { SegmentEditor } from '../../shared/ui/SegmentEditor';
import { HistoryWeekPanel } from './HistoryWeekPanel';
import { HistoryMonthPanel } from './HistoryMonthPanel';
import { Sheet } from '../../shared/ui/Sheet';
import {
  buildDayMetrics,
  buildMonthView,
  buildWeeks,
  canNextPeriod,
  canPrevPeriod,
  dateKeyOfMs,
  shiftPeriod,
  sleepPeriod,
  type Grain,
  type StatsMode,
  monthsWithRecords,
  weekStats,
  type DayMetric,
  type MonthView,
} from '../../modules/analytics/index';

import { Granularity } from '../../shared/ui/PeriodControls';
import { HistoryCharts } from './HistoryCharts';

type Panel = StatsMode | 'days';
const panels: Panel[] = ['week', 'month', 'year', 'days'];
const titles = { week: '周趋势', month: '月', year: '年', days: '日历明细' };

function monthOfDate(ms: number): { year: number; month: number } {
  const d = new Date(ms);
  return { year: d.getFullYear(), month: d.getMonth() };
}

export function History({ api }: { api: AppApi }) {
  const { data, now, live, error } = api;
  const nowMinute = Math.floor(now / 60_000) * 60_000;

  const cycles = useMemo<Cycle[]>(
    () =>
      data.cycles.map((c) =>
        live?.cycleId === c.id && live.status !== 'idle'
          ? {
              ...c,
              session: {
                id: live.sessionId,
                status: live.status,
                startedAtMs: live.sessionStartedAtMs,
                segments: live.segments,
              },
            }
          : c,
      ),
    [data.cycles, live],
  );

  const days = useMemo(() => buildDayMetrics(cycles, nowMinute), [cycles, nowMinute]);
  const weeks = useMemo(() => buildWeeks(days), [days]);
  const months = useMemo(() => monthsWithRecords(days), [days]);

  const latestDay = useMemo(() => {
    let best: DayMetric | null = null;
    for (const day of days.values()) {
      if (!best || day.dateMs > best.dateMs) best = day;
    }
    return best;
  }, [days]);

  const [panel, setPanel] = useState<Panel>('week');
  const [slide, setSlide] = useState<'left' | 'right'>('right');
  const [weekKey, setWeekKey] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [grain, setGrain] = useState<Grain>('day');
  const [monthSel, setMonthSel] = useState<{ year: number; month: number } | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetYear, setSheetYear] = useState(() => new Date(now).getFullYear());
  const [editor, setEditor] = useState<{ cycleId: string; segment: Segment } | null>(null);

  const activeWeek = weeks.find((week) => week.key === weekKey) ?? weeks[weeks.length - 1] ?? null;
  const activeStats = activeWeek ? weekStats(activeWeek) : null;
  const activeIndex = activeWeek ? weeks.findIndex((week) => week.key === activeWeek.key) : -1;
  const previousStats = activeIndex > 0 ? weekStats(weeks[activeIndex - 1]) : null;
  const mode = panel === 'year' ? 'year' : panel === 'month' ? 'month' : 'week';
  const date =
    mode === 'week'
      ? (activeWeek?.startMs ?? nowMinute)
      : (anchor ?? latestDay?.dateMs ?? nowMinute);
  const period = useMemo(
    () => sleepPeriod(days, mode, date, grain, data.settings.sleepAnchor),
    [days, mode, date, grain, data.settings.sleepAnchor],
  );

  const fallbackMonth = latestDay ? monthOfDate(latestDay.dateMs) : monthOfDate(nowMinute);
  const activeMonth = monthSel ?? fallbackMonth;
  const monthView: MonthView = useMemo(
    () => buildMonthView(days, activeMonth.year, activeMonth.month, nowMinute),
    [days, activeMonth.year, activeMonth.month, nowMinute],
  );
  const defaultSelectedKey = monthView.recorded.length
    ? monthView.recorded[monthView.recorded.length - 1].dateKey
    : (monthView.cells.find((cell) => cell !== null)?.dateKey ?? null);
  const effectiveSelectedKey =
    selectedKey && monthView.cells.some((cell) => cell?.dateKey === selectedKey)
      ? selectedKey
      : defaultSelectedKey;

  const editingCycle = editor ? cycles.find((c) => c.id === editor.cycleId) : undefined;
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const showPanel = (next: Panel) => {
    if (next === panel) return;
    setSlide(panels.indexOf(next) > panels.indexOf(panel) ? 'left' : 'right');
    setGrain(next === 'year' ? 'month' : 'day');
    setAnchor(null);
    setPanel(next);
    // 两个面板共用页面滚动；切面板时回到顶部，避免落在另一端的中段。
    window.scrollTo({ top: 0 });
  };

  const onTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('[data-no-swipe]')) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    touchStart.current = { x: touch.clientX, y: touch.clientY };
  };

  const onTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      showPanel(panels[panels.indexOf(panel) + (dx < 0 ? 1 : -1)] ?? panel);
    }
  };

  const openPicker = () => {
    setSheetYear(activeMonth.year);
    setSheetOpen(true);
  };

  const chooseMonth = (year: number, month: number) => {
    setMonthSel({ year, month });
    setSelectedKey(null);
    setSheetOpen(false);
  };
  const openDay = (date: number) => {
    setMonthSel(monthOfDate(date));
    setSelectedKey(dateKeyOfMs(date));
    showPanel('days');
  };
  const charts = (
    <HistoryCharts
      key={`${mode}-${date}-${grain}`}
      period={period}
      target={data.settings.sleepAnchor}
      grain={grain}
      weekly={mode === 'week'}
      onOpen={openDay}
    />
  );

  if (cycles.length === 0) {
    return (
      <div className="page">
        <div className="hero-card empty">
          <div className="hero-title">还没有历史记录</div>
          <p className="hint">在「今日」里录入第一次睡眠后，这里会按周期存档。</p>
        </div>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="page history-page" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="history-tabs" role="tablist" aria-label="历史视图切换">
        {panels.map((key, index) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`tab-${key}`}
            aria-label={key === 'days' ? '日历明细 · 每日明细' : titles[key]}
            aria-controls={`panel-${key}`}
            aria-selected={panel === key}
            tabIndex={panel === key ? 0 : -1}
            onClick={() => showPanel(key)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
              event.preventDefault();
              const next =
                panels[
                  (index + (event.key === 'ArrowRight' ? 1 : -1) + panels.length) % panels.length
                ];
              showPanel(next);
              document.getElementById(`tab-${next}`)?.focus();
            }}
          >
            {titles[key]}
          </button>
        ))}
      </div>
      <p className="history-swipe-tip" aria-hidden="true">
        左右滑动切换面板
      </p>

      <div
        className={`history-panel history-panel-${slide}`}
        key={panel}
        id={`panel-${panel}`}
        role="tabpanel"
        aria-labelledby={`tab-${panel}`}
      >
        {panel === 'week' ? (
          activeWeek && activeStats ? (
            <HistoryWeekPanel
              weeks={weeks}
              active={activeWeek}
              stats={activeStats}
              previousStats={previousStats}
              charts={charts}
              onSelectWeek={setWeekKey}
              onShowDays={() => showPanel('days')}
            />
          ) : (
            <div className="hero-card empty">
              <div className="hero-title">这一周还没有记录</div>
              <p className="hint">左右滑动周条，或回到有记录的周。</p>
            </div>
          )
        ) : panel !== 'days' ? (
          <div className="history-week-panel">
            <div className="stats-period-nav">
              <button
                className="btn ghost stats-period-btn"
                aria-label="上一个周期"
                disabled={!canPrevPeriod(mode, date, weeks[0]?.startMs ?? null)}
                onClick={() => setAnchor(shiftPeriod(mode, date, -1))}
              >
                ‹
              </button>
              <b>
                {new Date(date).getFullYear()}年
                {mode === 'month' && `${new Date(date).getMonth() + 1}月`}
              </b>
              <button className="chip" onClick={() => setAnchor(nowMinute)}>
                回本期
              </button>
              <button
                className="btn ghost stats-period-btn"
                aria-label="下一个周期"
                disabled={!canNextPeriod(mode, date, nowMinute)}
                onClick={() => setAnchor(shiftPeriod(mode, date, 1))}
              >
                ›
              </button>
            </div>
            <Granularity history mode={mode} grain={grain} onChange={setGrain} />
            {grain === 'week' && (
              <small className="muted">
                {mode === 'month' ? '仅计算月内有记录的天数' : '跨年不足 4 天并入年内相邻周'}
              </small>
            )}
            {charts}
          </div>
        ) : (
          <HistoryMonthPanel
            view={monthView}
            selectedKey={effectiveSelectedKey}
            categories={data.settings.categories}
            nowMs={nowMinute}
            onSelectDay={setSelectedKey}
            onOpenPicker={openPicker}
            onEdit={(cycleId, segment) => setEditor({ cycleId, segment })}
          />
        )}
      </div>

      <div data-no-swipe>
        {editor && editingCycle ? (
          <SegmentEditor
            key={`${editor.cycleId}:${editor.segment.id}`}
            segment={editor.segment}
            segments={editingCycle.session?.segments ?? []}
            now={editingCycle.closedAtMs ?? now}
            quickNotes={data.settings.quickNotes}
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
      </div>

      <div data-no-swipe>
        <Sheet open={sheetOpen} title="选择年月" onClose={() => setSheetOpen(false)}>
          <div className="history-year-row">
            <button
              type="button"
              className="btn ghost history-year-btn"
              onClick={() => setSheetYear((y) => y - 1)}
              aria-label="上一年"
            >
              ‹
            </button>
            <b>{sheetYear}</b>
            <button
              type="button"
              className="btn ghost history-year-btn"
              onClick={() => setSheetYear((y) => y + 1)}
              aria-label="下一年"
            >
              ›
            </button>
          </div>
          <div className="history-month-grid">
            {Array.from({ length: 12 }, (_, i) => {
              const has = months.has(`${sheetYear}-${i}`);
              const active = activeMonth.year === sheetYear && activeMonth.month === i;
              return (
                <button
                  type="button"
                  key={i}
                  className={`history-month-option ${has ? 'has-data' : ''}`}
                  aria-current={active ? 'true' : undefined}
                  aria-label={`${sheetYear}年${i + 1}月${has ? '，有记录' : '，无记录'}`}
                  onClick={() => chooseMonth(sheetYear, i)}
                >
                  {i + 1}月{has ? <i aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
        </Sheet>
      </div>

      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
