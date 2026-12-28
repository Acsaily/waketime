import { useState } from 'react';
import type { AppApi } from '../../application/index';
import {
  TIER_TEMPLATES,
  defaultValueTiers,
  type ValueTierAction,
  type ValueTierDefinition,
} from '../../modules/classification/index';
import { Sheet } from './Sheet';
import { CategoryList } from './CategoryList';

const modules = { tiers: '价值模块', roots: '大类模块', children: '细分模块' };

export function ValueTierManager({ api, inline = false }: { api: AppApi; inline?: boolean }) {
  const { categories, valueTiers = defaultValueTiers() } = api.data.settings;
  const active = valueTiers.filter((tier) => !tier.archived);
  const [panel, setPanel] = useState<keyof typeof modules | null>(inline ? 'tiers' : null);
  const [draft, setDraft] = useState<Pick<
    ValueTierDefinition,
    'id' | 'name' | 'color' | 'note'
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => {
    setError('');
    if (draft) setDraft(null);
    else setPanel(null);
  };
  const apply = async (action: ValueTierAction) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.manageValueTier(action);
      setDraft(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const notice = error && (
    <p role="alert" className="error">
      {error}
    </p>
  );
  const editor = draft && (
    <>
      {notice}
      <label className="field">
        档位名称
        <input
          maxLength={16}
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </label>
      <label className="field">
        口径备注（选填，最多 120 字）
        <input
          value={draft.note ?? ''}
          disabled={busy}
          onChange={(event) =>
            setDraft({ ...draft, note: Array.from(event.target.value).slice(0, 120).join('') })
          }
        />
      </label>
      <label className="switch-row">
        档位颜色
        <input
          type="color"
          value={draft.color}
          onChange={(event) => setDraft({ ...draft, color: event.target.value })}
        />
      </label>
      <button
        className="btn primary block"
        disabled={busy || !draft.name.trim()}
        onClick={() =>
          void apply({
            kind: draft.id ? 'edit' : 'add',
            id: draft.id || `tier-${crypto.randomUUID()}`,
            name: draft.name,
            note: draft.note,
            color: draft.color,
          })
        }
      >
        保存档位
      </button>
    </>
  );
  const manager = (
    <div className="module-manager">
      <div className="stats-mode-toggle" role="group" aria-label="管理层级">
        {(Object.keys(modules) as Array<keyof typeof modules>).map((key) => (
          <button
            key={key}
            type="button"
            className={panel === key ? 'active' : ''}
            aria-pressed={panel === key}
            disabled={busy}
            onClick={() => {
              setError('');
              setPanel(key);
            }}
          >
            {modules[key]}
          </button>
        ))}
      </div>
      {panel === 'tiers' ? (
        <section className="section">
          {!draft && notice}
          <div className="section-head">情景模板</div>
          <div className="tier-presets">
            {(Object.keys(TIER_TEMPLATES) as Array<keyof typeof TIER_TEMPLATES>).map((template) => (
              <button
                key={template}
                className="chip"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`应用「${TIER_TEMPLATES[template]}」并重置内置五档？`))
                    void apply({ kind: 'preset', template });
                }}
              >
                {TIER_TEMPLATES[template]}
              </button>
            ))}
          </div>
          <p className="hint">切换模板会重置内置五档，保留自建档位和分类归属。</p>
          <div className="section-head">
            价值档位<span className="small muted">点名称改名或改色</span>
          </div>
          {[...active, ...valueTiers.filter((tier) => tier.archived)].map((tier, index) => (
            <div className="tier-edit" key={tier.id}>
              <button
                className="tier-name"
                disabled={busy}
                onClick={() => {
                  setError('');
                  setDraft(tier);
                }}
              >
                <i style={{ background: tier.color }} />
                <span>
                  {tier.name}
                  {tier.note && <small className="definition-note">{tier.note}</small>}
                </span>
              </button>
              {!tier.archived && (
                <>
                  <button
                    aria-label={`上移${tier.name}`}
                    disabled={busy || !index}
                    onClick={() => void apply({ kind: 'up', id: tier.id })}
                  >
                    ↑
                  </button>
                  <button
                    aria-label={`下移${tier.name}`}
                    disabled={busy || index === active.length - 1}
                    onClick={() => void apply({ kind: 'down', id: tier.id })}
                  >
                    ↓
                  </button>
                </>
              )}
              <button
                disabled={busy}
                onClick={() =>
                  void apply({ kind: tier.archived ? 'restore' : 'archive', id: tier.id })
                }
              >
                {tier.archived ? '恢复' : '归档'}
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(`删除「${tier.name}」并清除指向它的映射？分类和原记录会保留。`)
                  )
                    void apply({ kind: 'delete', id: tier.id });
                }}
              >
                删除
              </button>
            </div>
          ))}
          <button
            className="btn block tier-add"
            disabled={busy}
            onClick={() => {
              setError('');
              setDraft({ id: '', name: '', color: '#52d7b0' });
            }}
          >
            ＋ 新建档位
          </button>
          <p className="tiny">归档后暂用自动映射，恢复后沿用原指定档位。</p>
        </section>
      ) : (
        <CategoryList key={panel} api={api} child={panel === 'children'} />
      )}
    </div>
  );
  return (
    <div
      className={inline ? 'tier-manager' : 'section tier-manager'}
      data-no-swipe={inline ? undefined : true}
    >
      {inline ? (
        manager
      ) : (
        <button className="tier-launch" onClick={() => setPanel('tiers')}>
          <span className="section-head">
            时间价值模板与映射<span className="small">管理 ›</span>
          </span>
          <span className="tier-preview">
            <span aria-hidden="true">
              {active.slice(0, 7).map((tier) => (
                <i key={tier.id} style={{ background: tier.color }} />
              ))}
            </span>
            {active.length} 个档位 · {categories.length} 个分类
          </span>
        </button>
      )}
      <div data-no-swipe>
        <Sheet
          open={inline ? !!draft : !!panel}
          busy={busy}
          onClose={close}
          title={draft ? (draft.id ? '编辑档位' : '新建档位') : '时间价值模板与映射'}
        >
          {editor ?? manager}
        </Sheet>
      </div>
    </div>
  );
}
