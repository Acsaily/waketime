import { categoryColor } from '../../modules/classification/index';
import { Granularity, Options } from '../../shared/ui/PeriodControls';
import {
  comparisonCoverage,
  coverage,
  display,
  difference,
  views,
  type BoardControls,
} from './boardControls';
import { SeriesChart } from './TimeTrend';

export function ValueComposition(controls: BoardControls & { previous: string }) {
  const { board, preferences, choose, focus, select, settings, measure, previous } = controls;
  const { value, layer } = preferences;
  const dimension = value === 'board' ? layer : 'tier';
  const rows = board.layers(dimension);
  const focused = board.composition.rows.find((row) => row.id === focus.tier);
  const max = Math.max(
    1,
    ...rows.flatMap((row) => [row.work ?? 0, row.rest ?? 0, Math.abs(row.delta ?? 0)]),
  );
  const pick = (id: string) =>
    dimension === 'tier'
      ? select({ tier: focus.tier === id ? undefined : id, slot: focus.slot }, 'parent')
      : select({ category: { id, level: 'parent' }, slot: focus.slot }, 'child');
  const summary = board.whole;
  const priorCoverage = comparisonCoverage(board);
  return (
    <section className="section value-chart" aria-label="时间价值构成">
      <button className="section-head value-heading" onClick={() => select({}, 'parent')}>
        <span>时间价值构成</span>
        <small>{board.selected || focus.slot ? '↺ 恢复全部' : '点色层看明细'}</small>
      </button>
      <Options
        label="价值视角"
        options={views.value}
        value={value}
        onChange={(next) => choose({ value: next })}
      />
      {value === 'board' && (
        <Options
          label="色板分层"
          options={views.layer}
          value={layer}
          onChange={(next) => choose({ layer: next })}
        />
      )}
      {(focus.slot || priorCoverage) && (
        <div className="board-caption">
          {focus.slot && (
            <span>
              {focus.slot.label} · {coverage(summary)}
            </span>
          )}
          {priorCoverage && (
            <span>
              {previous} · {priorCoverage}
            </span>
          )}
        </div>
      )}
      {summary.days > 0 && (
        <div className="value-summary">
          <b>{display(summary.full / summary.days)}</b>日均 · 清醒与睡眠合计 {display(summary.full)}
        </div>
      )}
      {value === 'trend' && <Granularity {...controls.granularity} />}
      {!summary.days ? (
        <p className="hint">这段时间还没有记录。</p>
      ) : (
        <>
          {value === 'trend' && (
            <SeriesChart controls={controls} kind="composition" dimension="tier" />
          )}
          {value === 'split' && focus.slot && (
            <div className="board-caption">
              <span>工作日 · {coverage(board.weekdays)}</span>
              <span>周末 · {coverage(board.weekends)}</span>
            </div>
          )}
          <div className={value === 'board' ? 'layer-board' : ''}>
            {value === 'board' && (
              <div className="value-stack" role="group" aria-label="按色块选择档位">
                {rows
                  .filter((row) => row.ms > 0)
                  .map((row) => (
                    <button
                      key={row.id}
                      aria-label={`${row.name}色块 ${row.percent}%`}
                      aria-pressed={row.selected}
                      style={{ background: row.color, flexGrow: row.ms }}
                      onClick={() => pick(row.id)}
                    />
                  ))}
              </div>
            )}
            <div>
              {rows
                .filter(
                  (row) =>
                    !focused || dimension !== 'tier' || value !== 'board' || row.id === focused.id,
                )
                .map((row) => (
                  <button
                    key={row.id}
                    className={`value-row layer-label${measure === 'share' ? ' share-only' : ''}`}
                    aria-pressed={row.selected}
                    aria-label={`${row.name} ${display(row.value, measure)}${measure === 'share' ? '' : ` ${row.percent}%`}`}
                    onClick={() => pick(row.id)}
                  >
                    <i style={{ background: row.color }} />
                    <span>{row.name}</span>
                    <strong>{display(row.value, measure)}</strong>
                    {measure !== 'share' && <b>{row.percent}%</b>}
                    {measure === 'share' && value !== 'delta' && (
                      <small>
                        合计 {display(row.ms)} · 日均 {display(row.average)}
                      </small>
                    )}
                    {value === 'split' ? (
                      <div className="split-comparison">
                        {[row.work, row.rest].map((amount, index) => (
                          <span key={index}>
                            {index ? '周末' : '工作日'}日均 {display(amount)}
                            <em
                              style={{
                                width: `${(100 * (amount ?? 0)) / max}%`,
                                background: row.color,
                              }}
                            />
                          </span>
                        ))}
                      </div>
                    ) : value === 'delta' ? (
                      <small>
                        较{previous} {difference(row.delta, measure)}
                        <em
                          style={{
                            width: `${(100 * Math.abs(row.delta ?? 0)) / max}%`,
                            background: (row.delta ?? 0) < 0 ? '#efa676' : '#52d7b0',
                          }}
                        />
                      </small>
                    ) : (
                      measure !== 'share' && (
                        <small>
                          日均 {display(row.average)} · 较{previous} {difference(row.avgDelta)}
                        </small>
                      )
                    )}
                  </button>
                ))}
            </div>
          </div>
          {focused && (
            <div className="value-groups">
              <p className="tiny">档位内大类占比</p>
              {focused.groups.length ? (
                focused.groups.map((group) => (
                  <button
                    className="value-row"
                    key={group.id}
                    aria-pressed={focus.category?.id === group.id}
                    onClick={() =>
                      select({ ...focus, category: { id: group.id, level: 'parent' } }, 'child')
                    }
                  >
                    <i style={{ background: categoryColor(group.id, settings.categories) }} />
                    <span>{group.name}</span>
                    <span>{display(group.ms)}</span>
                    <b>{group.percent}%</b>
                  </button>
                ))
              ) : (
                <p className="hint">本期该档位没有记录。</p>
              )}
            </div>
          )}
          {focus.category && (
            <p className="tiny">
              已聚焦 {settings.categories.find((item) => item.id === focus.category?.id)?.name} ·{' '}
              {display(board.current.total)} · 日均 {display(board.current.total / summary.days)} ·{' '}
              {display((100 * board.current.total) / summary.full, 'share')}
            </p>
          )}
        </>
      )}
    </section>
  );
}
