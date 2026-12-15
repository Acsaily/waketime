import type { AppData } from '../../application/index';
import {
  addLocalDaysMs,
  buildCalendarDayTotals,
  dateKeyOfMs,
  formatDateShort,
} from '../../modules/analytics/index';
import {
  observedCycle,
  formatClock,
  formatHuman,
  unionWithin,
  type Segment,
  type TimeSpan,
} from '../../modules/time-tracking/index';
import type { ActivityDraft } from '../../shared/ui/ActivityDialog';
import { Timeline } from '../../shared/ui/Timeline';

interface Row extends TimeSpan {
  cycleId?: string;
  segment?: Segment;
  sleep?: boolean;
  open?: boolean;
  gap?: boolean;
}
export interface TimelineActions {
  onEdit: (cycleId: string | null, segment: Segment) => void;
  onActivity: (draft: ActivityDraft) => void;
}

/** Show each source once per date. The row duration is clipped; the editor uses the original fact. */
function rowsFor(data: AppData, start: number, end: number, now: number) {
  const rows: Row[] = [];
  const unknown: TimeSpan[] = [];
  const push = (row: Row) => {
    if (row.startAtMs < end && row.endAtMs > start) rows.push(row);
  };
  for (const original of data.cycles) {
    if (original.sleepAtMs >= end || (original.closedAtMs ?? now) <= start) continue;
    const c = observedCycle(original, now);
    push({ startAtMs: c.sleepAtMs, endAtMs: c.wakeAtMs, sleep: true });
    for (const s of c.session?.segments ?? [])
      push({ cycleId: c.id, segment: s, startAtMs: s.startAtMs, endAtMs: s.endAtMs || now });
    for (const u of c.unknownIntervals ?? [])
      unknown.push({
        startAtMs: u.startAtMs,
        endAtMs: Math.min(c.closedAtMs ?? Infinity, u.endAtMs ?? Infinity),
      });
  }
  for (const s of data.activities ?? [])
    push({ segment: s, startAtMs: s.startAtMs, endAtMs: s.endAtMs });
  for (const u of data.unknownIntervals ?? [])
    unknown.push({ startAtMs: u.startAtMs, endAtMs: u.endAtMs ?? Infinity });
  // Explicit unknown takes precedence over inferred gaps. Respect each boundary of a known fact.
  const gaps = unionWithin(unknown, -Infinity, Infinity);
  const empty: Row[] = [];
  let cursor = start;
  function addGap(stop: number) {
    if (stop <= cursor) return;
    for (const gap of gaps) {
      if (gap.endAtMs <= cursor || gap.startAtMs >= stop) continue;
      if (gap.startAtMs > cursor) empty.push({ startAtMs: cursor, endAtMs: gap.startAtMs });
      const until = Math.min(stop, gap.endAtMs);
      empty.push({
        startAtMs: cursor === start ? gap.startAtMs : Math.max(cursor, gap.startAtMs),
        endAtMs: until === end ? Math.min(now, gap.endAtMs) : until,
        open: gap.endAtMs === Infinity && until === end,
        gap: true,
      });
      cursor = until;
    }
    if (cursor < stop) empty.push({ startAtMs: cursor, endAtMs: stop, open: stop === now });
  }
  for (const row of rows.sort((a, b) => a.startAtMs - b.startAtMs)) {
    addGap(row.startAtMs);
    cursor = Math.max(cursor, row.endAtMs);
  }
  addGap(end);
  return [...rows, ...empty].sort((a, b) => a.startAtMs - b.startAtMs);
}
export function DayTimeline({
  data,
  dateMs,
  now,
  onEdit,
  onActivity,
}: { data: AppData; dateMs: number; now: number } & TimelineActions) {
  const end = Math.min(now, addLocalDaysMs(dateMs, 1));
  const rows = rowsFor(data, dateMs, end, now);
  const totals = buildCalendarDayTotals(
    data.cycles,
    now,
    data.unknownIntervals,
    dateMs,
    data.activities,
  ).get(dateKeyOfMs(dateMs));
  return (
    <div className="day-timeline">
      <div className="section-head">
        <span>当天时间轴</span>
        <span className="small muted">
          清醒 {formatHuman(totals?.totalMs ?? 0)}
          {totals?.unknownMs ? ` · 待确认 ${formatHuman(totals.unknownMs)}` : ''}
        </span>
      </div>
      <div className="timeline">
        {rows.map((r) => {
          const a = Math.max(dateMs, r.startAtMs),
            b = Math.min(end, r.endAtMs);
          if (b <= a) return null;
          const key = `${r.cycleId ?? ''}:${r.segment?.id ?? a}`;
          if (r.segment) {
            const s = r.segment;
            return (
              <Timeline
                key={key}
                categories={data.settings.categories}
                segments={[s]}
                now={now}
                window={{ startAtMs: dateMs, endAtMs: end }}
                onEdit={() => onEdit(r.cycleId ?? null, s)}
              />
            );
          }
          const cross = dateKeyOfMs(r.startAtMs) !== dateKeyOfMs(r.endAtMs);
          const time = (ms: number) =>
            `${cross ? formatDateShort(ms) + ' ' : ''}${formatClock(ms)}`;
          const range = `${time(a)} – ${r.open && b === now ? '现在' : time(b)}`;
          if (r.sleep)
            return (
              <div key={key} className="timeline-row main-sleep">
                <span className="timeline-time">{range}</span>
                <span className="timeline-duration">主睡眠</span>
              </div>
            );
          return (
            <button
              key={key}
              className={`timeline-row activity-gap ${r.gap ? 'unknown' : ''}`}
              onClick={() => onActivity({ startAtMs: a, endAtMs: b, open: r.open && b === now })}
            >
              <span className="timeline-time">{range}</span>
              <span className="timeline-duration">
                {b - a < 60000 ? '<1m' : formatHuman(b - a)}
              </span>
              <span className="timeline-note">
                <span>
                  {r.gap ? '待确认' : '未计时'}
                  {r.endAtMs > b ? ' · 延续至次日' : r.startAtMs < a ? ' · 接上日' : ''}
                </span>
                <span>补记活动 ›</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
