import { categoryColor, categoryName } from '../../modules/classification/index';
import { Options } from '../../shared/ui/PeriodControls';
import {
  comparisonCoverage,
  coverage,
  difference,
  display,
  views,
  type BoardControls,
} from './boardControls';
import type { Board } from '../../modules/analytics/index';
import type { ReactNode } from 'react';

type Rows = Board['shares'];
interface Shapes {
  rows: Rows;
  color: (id: string) => string;
  pick: (id: string) => void;
}

function Treemap({ rows, color, pick, wide = true }: Shapes & { wide?: boolean }): ReactNode {
  if (!rows.length) return null;
  if (rows.length === 1) {
    const [row] = rows;
    return (
      <button
        className="map-leaf"
        aria-pressed={row.selected}
        aria-label={`${row.name} ${row.percent}%`}
        style={{ background: color(row.id) }}
        onClick={() => pick(row.id)}
      >
        {row.percent >= 6 && (
          <span>
            {row.name} {row.percent}%
          </span>
        )}
      </button>
    );
  }
  const total = rows.reduce((sum, row) => sum + row.ms, 0);
  let split = 1,
    amount = rows[0].ms;
  while (split < rows.length - 1 && amount + rows[split].ms / 2 < total / 2)
    amount += rows[split++].ms;
  return (
    <div className="map-branch" style={{ flexDirection: wide ? 'row' : 'column' }}>
      {[rows.slice(0, split), rows.slice(split)].map((part, index) => (
        <div key={index} style={{ flexGrow: index === 0 ? amount : total - amount }}>
          <Treemap rows={part} color={color} pick={pick} wide={!wide} />
        </div>
      ))}
    </div>
  );
}

function Donut({ rows, color, pick, total }: Shapes & { total: number }) {
  let offset = 0;
  return (
    <div className="stats-donut-wrap">
      <svg className="stats-donut" viewBox="0 0 100 100" role="img" aria-label="分类占比">
        <circle className="stats-donut-track" cx="50" cy="50" r="40" />
        {rows.map((row) => {
          const share = row.ms / total;
          const start = offset;
          offset += share;
          return (
            <circle
              key={row.id}
              cx="50"
              cy="50"
              r="40"
              strokeWidth="15"
              fill="none"
              stroke={color(row.id)}
              pathLength="100"
              strokeDasharray={`${share * 100} 100`}
              transform={`rotate(${360 * start - 90} 50 50)`}
              onClick={() => pick(row.id)}
            />
          );
        })}
      </svg>
      <div className="stats-donut-center">
        <b>{display(total)}</b>
        <span>所列合计</span>
      </div>
    </div>
  );
}

export function CategoryShare({
  board,
  focus,
  settings,
  measure,
  level,
  select,
  preferences,
  choose,
  previous,
}: BoardControls & { previous: string }) {
  const { share } = preferences;
  const priorCoverage = comparisonCoverage(board);
  const parent = level === 'child' && focus.category?.level === 'parent' ? focus.category.id : null;
  const color = (id: string) => categoryColor(id, settings.categories);
  const pick = (id: string) => {
    const drill = level === 'parent' && settings.categories.some((item) => item.parentId === id);
    select({ ...focus, category: { id, level } }, drill ? 'child' : level);
  };
  const reset = (next: 'parent' | 'child') => select({ ...focus, category: undefined }, next);
  const positive = board.shares.filter((row) => row.ms > 0);
  const rows =
    share === 'delta'
      ? [...board.shares].sort((first, second) => (second.delta ?? 0) - (first.delta ?? 0))
      : share === 'frequency'
        ? [...positive].sort((first, second) => second.count - first.count)
        : positive;
  const max = Math.max(
    1,
    ...rows.map((row) =>
      share === 'delta' ? Math.abs(row.delta ?? 0) : share === 'frequency' ? row.count : row.ms,
    ),
  );
  return (
    <section className="section stats-share">
      <div className="section-head">
        <span>
          {parent
            ? `${categoryName(parent, settings.categories)}的细分占比`
            : level === 'parent'
              ? '大类占比'
              : '细分占比'}
        </span>
        {focus.slot && <small className="muted">{coverage(board.whole)}</small>}
      </div>
      <Options
        label="分类视角"
        options={views.share}
        value={share}
        onChange={(next) => choose({ share: next })}
      />
      <Options
        label="统计层级"
        options={{ parent: '大类', child: '细分' }}
        value={level}
        onChange={reset}
      />
      {level === 'child' && (
        <button className="chip" onClick={() => reset('parent')}>
          ‹ 全部大类
        </button>
      )}
      {share === 'rank' && positive.length > 0 && (
        <div className="rank-head">
          <Donut rows={positive} total={board.shareTotal} color={color} pick={pick} />
          <p className="hint">
            占比按所列分类合计计算。
            <br />
            点击大类查看细分。
          </p>
        </div>
      )}
      {share === 'map' && positive.length > 0 && (
        <div className="area-map">
          <Treemap rows={positive} color={color} pick={pick} />
        </div>
      )}
      {share === 'frequency' && (
        <p className="tiny">按有效分段计次，未分类空档单独计次。均长为总时长除以次数。</p>
      )}
      {share === 'delta' && (
        <p className="tiny">
          较{previous}
          {priorCoverage && ` · ${priorCoverage}`} · 由增加到减少
        </p>
      )}
      {!rows.length && <p className="hint">这个范围没有分类记录。</p>}
      {rows.map((row) => {
        const drill = level === 'parent' && !!row.childCount;
        const magnitude =
          share === 'delta' ? Math.abs(row.delta ?? 0) : share === 'frequency' ? row.count : row.ms;
        return (
          <button
            className="rank-entry"
            key={row.id}
            aria-pressed={row.selected}
            aria-label={drill ? `查看${row.name}的细分` : undefined}
            onClick={() => pick(row.id)}
          >
            <span>
              <i style={{ background: color(row.id) }} />
              {row.name}
              {row.archived ? ' · 已停用' : row.preSleep ? ' · 待分配' : ''}
              {drill ? ` · ${row.childCount} 个细分 ›` : ''}
            </span>
            <strong>
              {share === 'delta'
                ? difference(row.delta, measure)
                : share === 'frequency'
                  ? `${row.count} 次 · 均 ${display(row.perVisit)}`
                  : display(row.value, measure)}
            </strong>
            <div>
              <em
                style={{
                  width: `${(magnitude / max) * 100}%`,
                  background:
                    share === 'delta'
                      ? (row.delta ?? 0) < 0
                        ? '#efa676'
                        : '#52d7b0'
                      : color(row.id),
                }}
              />
            </div>
            <small>
              {row.percent}% · 合计 {display(row.ms)} · 日均 {display(row.average)} · Δ{' '}
              {difference(row.delta, measure)}
            </small>
          </button>
        );
      })}
    </section>
  );
}
