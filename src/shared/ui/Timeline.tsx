import type { Segment } from '../../modules/time-tracking/index';
import { categoryOf } from '../../modules/time-tracking/index';
import { formatClock, formatHuman } from '../../modules/time-tracking/index';
import {
  categoryPath,
  defaultCategories,
  type CategoryDefinition,
} from '../../modules/classification/index';
import { categoryColor } from '../../modules/classification/index';

export function Timeline({
  segments,
  now,
  onEdit,
  disabled = false,
  window,
  categories = defaultCategories(),
  emptyHint = '还没有计次记录，点上面的「计次」开始记录',
}: {
  segments: Segment[];
  now: number;
  window?: { startAtMs: number; endAtMs: number };
  onEdit?: (segment: Segment) => void;
  disabled?: boolean;
  categories?: CategoryDefinition[];
  emptyHint?: string;
}) {
  if (segments.length === 0) return <p className="hint">{emptyHint}</p>;
  return (
    <div className="timeline">
      {segments.map((s) => {
        const running = s.endAtMs === 0;
        const end = running ? now : s.endAtMs;
        const duration = Math.max(
          0,
          Math.min(window?.endAtMs ?? end, end) - Math.max(window?.startAtMs ?? 0, s.startAtMs),
        );
        const crossDay = new Date(s.startAtMs).toDateString() !== new Date(end).toDateString();
        const category = categoryOf(s);
        const time = (ms: number) =>
          `${crossDay ? `${new Date(ms).getMonth() + 1}/${new Date(ms).getDate()} ` : ''}${formatClock(ms)}`;
        const content = (
          <>
            <div className="timeline-time">
              {time(s.startAtMs)} – {running ? '现在' : time(s.endAtMs)}
              {crossDay ? <span className="tag">跨日</span> : null}
            </div>
            <div className="timeline-note">
              <span
                className={`segment-category category-${category}`}
                style={{ color: categoryColor(category, categories) }}
              >
                {categoryPath(category, categories)}
              </span>
              <span className="segment-note">
                {s.note || (
                  <span className="muted">
                    {running ? (category === 'sleep' ? '补觉中…' : '进行中…') : '没有备注'}
                  </span>
                )}
              </span>
              {onEdit ? (
                <span className="timeline-edit-hint">
                  {s.backfilled ? '补记 · 更正或撤销' : '编辑 / 拆分 / 合并'}
                </span>
              ) : null}
            </div>
            <div className="timeline-duration">
              {window && crossDay ? '当日 ' : ''}
              {duration < 60_000 ? '<1m' : formatHuman(duration)}
            </div>
          </>
        );
        return onEdit ? (
          <button
            key={s.id}
            className={`timeline-row ${running ? 'running' : ''}`}
            disabled={disabled}
            onClick={() => onEdit(s)}
            aria-label={`编辑第 ${s.seq} 段，${categoryPath(category, categories)}，${formatClock(s.startAtMs)} 开始`}
          >
            {content}
          </button>
        ) : (
          <div key={s.id} className={`timeline-row ${running ? 'running' : ''}`}>
            {content}
          </div>
        );
      })}
    </div>
  );
}
