import { useMemo, useRef, useState } from 'react';
import type { AppApi } from '../../application/index';
import {
  CATEGORY_PALETTE,
  activeStrategies,
  STRATEGY_FULL,
  STRATEGY_LIMIT,
  type CategoryAction,
  defaultValueTiers,
  isSystemCategory,
  PRE_SLEEP_CATEGORY,
  resolveValueTier,
  type CategoryDefinition,
  type ValueTierAction,
} from '../../modules/classification/index';
import { categoryColor } from '../../modules/classification/index';

export function CategoryList({ api, child }: { api: AppApi; child: boolean }) {
  const { categories: catalog, valueTiers = defaultValueTiers() } = api.data.settings;
  const active = valueTiers.filter((tier) => !tier.archived);
  const [name, setName] = useState('');
  const [parentForNew, setParentForNew] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [draft, setDraft] = useState<Extract<CategoryAction, { kind: 'guidance' }> | null>(null);
  const strategies = activeStrategies(catalog);
  const [colorTarget, setColorTarget] = useState<string | null>(null);
  const [move, setMove] = useState<{ id: string; parentId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const locked = useRef(false);

  const topUsers = useMemo(
    () => catalog.filter((c) => !isSystemCategory(c.id) && !c.archived && !c.parentId),
    [catalog],
  );
  const activeChildren = (parentId: string) =>
    catalog.filter((c) => c.parentId === parentId && !isSystemCategory(c.id) && !c.archived);
  const archived = catalog.filter((c) => c.archived && Boolean(c.parentId) === child);
  const parentId = topUsers.find((parent) => parent.id === parentForNew)?.id ?? topUsers[0]?.id;

  const perform = async (
    action: Parameters<AppApi['manageCategory']>[0] | Extract<ValueTierAction, { kind: 'map' }>,
    text: string,
  ) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage(null);
    try {
      if (action.kind === 'map') await api.manageValueTier(action);
      else await api.manageCategory(action);
      setMessage({ text, error: false });
      if (action.kind === 'guidance') setDraft(null);
      setEditing(null);
      setMove(null);
      setColorTarget(null);
      if (action.kind === 'add') {
        setName('');
        if (action.parentId) setCollapsed((current) => ({ ...current, [action.parentId!]: false }));
      }
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const isFirstSibling = (c: CategoryDefinition) => {
    const siblings = catalog.filter(
      (x) =>
        !x.archived && !isSystemCategory(x.id) && (x.parentId ?? null) === (c.parentId ?? null),
    );
    return siblings[0]?.id === c.id;
  };
  const isLastSibling = (c: CategoryDefinition) => {
    const siblings = catalog.filter(
      (x) =>
        !x.archived && !isSystemCategory(x.id) && (x.parentId ?? null) === (c.parentId ?? null),
    );
    return siblings.at(-1)?.id === c.id;
  };

  const colorDot = (c: CategoryDefinition) => {
    const swatch = (
      <span
        className="category-color-dot"
        style={{ background: categoryColor(c.id, catalog) }}
        aria-hidden="true"
      />
    );
    if (isSystemCategory(c.id))
      return (
        <span className="category-color-static" title="系统标签颜色固定">
          {swatch}
        </span>
      );
    return (
      <button
        type="button"
        className="category-color-btn"
        aria-label={`修改${c.name}颜色`}
        aria-expanded={colorTarget === c.id}
        disabled={busy}
        onClick={() => setColorTarget((current) => (current === c.id ? null : c.id))}
      >
        {swatch}
      </button>
    );
  };

  const colorPalette = (c: CategoryDefinition) =>
    colorTarget === c.id ? (
      <div className="category-color-palette" role="group" aria-label={`${c.name}的颜色`}>
        {CATEGORY_PALETTE.map((color) => (
          <button
            type="button"
            key={color}
            className={`category-swatch ${(c.color ?? '').toLowerCase() === color ? 'active' : ''}`}
            style={{ background: color }}
            aria-label={`设为 ${color}`}
            disabled={busy}
            onClick={() => void perform({ kind: 'setColor', id: c.id, color }, '颜色已保存')}
          />
        ))}
        <button
          type="button"
          className="chip"
          disabled={busy}
          onClick={() =>
            void perform({ kind: 'setColor', id: c.id, color: null }, '已恢复自动颜色')
          }
        >
          自动
        </button>
      </div>
    ) : null;

  const renameEditor = (c: CategoryDefinition) =>
    editing === c.id ? (
      <div className="category-rename">
        <label className="field">
          <span>改名会同步历史与统计显示</span>
          <input
            aria-label={`修改${c.name}名称`}
            value={editName}
            disabled={busy}
            maxLength={24}
            onChange={(e) => setEditName(e.target.value)}
          />
        </label>
        <div className="sheet-actions">
          <button className="btn ghost" disabled={busy} onClick={() => setEditing(null)}>
            取消
          </button>
          <button
            className="btn"
            disabled={busy || !editName.trim()}
            onClick={() =>
              void perform(
                { kind: 'rename', id: c.id, name: editName },
                '分类已改名，历史显示已同步',
              )
            }
          >
            保存名称
          </button>
        </div>
      </div>
    ) : null;

  const moveEditor = (c: CategoryDefinition) =>
    move?.id === c.id ? (
      <div className="category-move">
        <label className="field">
          <span>选择所属大类</span>
          <select
            aria-label={`${c.name}归属`}
            value={move.parentId}
            disabled={busy}
            onChange={(e) => setMove({ id: c.id, parentId: e.target.value })}
          >
            <option value="">不归大类（作为大类）</option>
            {topUsers
              .filter((p) => p.id !== c.id)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <div className="sheet-actions">
          <button className="btn ghost" disabled={busy} onClick={() => setMove(null)}>
            取消
          </button>
          <button
            className="btn"
            disabled={busy}
            onClick={() =>
              void perform(
                { kind: 'setParent', id: c.id, parentId: move.parentId || null },
                '归属已保存',
              )
            }
          >
            保存归属
          </button>
        </div>
      </div>
    ) : null;

  const guidance = (item: CategoryDefinition) => {
    const full = !item.strategyActive && strategies.length >= STRATEGY_LIMIT;
    if (draft?.id !== item.id)
      return (
        <>
          <button
            type="button"
            className="chip"
            disabled={busy}
            aria-label={`${item.name}备注与策略`}
            onClick={() =>
              setDraft({
                kind: 'guidance',
                id: item.id,
                note: item.note ?? '',
                strategy: item.strategy ?? '',
                strategyActive: !!item.strategyActive,
              })
            }
          >
            {item.strategyActive ? '● 现役策略' : '备注与策略'}
          </button>
          {item.note && <small className="definition-note">{item.note}</small>}
          {item.strategyActive && <small className="definition-note active">{item.strategy}</small>}
        </>
      );
    return (
      <div className="category-rename">
        <label className="field">
          口径备注（选填，最多 120 字）
          <input
            disabled={busy}
            value={draft.note}
            onChange={(event) =>
              setDraft({ ...draft, note: Array.from(event.target.value).slice(0, 120).join('') })
            }
          />
        </label>
        <label className="field">
          策略（选填，最多 80 字）
          <input
            disabled={busy}
            value={draft.strategy}
            onChange={(event) =>
              setDraft({ ...draft, strategy: Array.from(event.target.value).slice(0, 80).join('') })
            }
          />
        </label>
        <label className="switch-row">
          启用现役策略 · {strategies.length} / {STRATEGY_LIMIT}
          <input
            type="checkbox"
            checked={draft.strategyActive}
            disabled={busy || full || item.archived}
            onChange={(event) => setDraft({ ...draft, strategyActive: event.target.checked })}
          />
        </label>
        {full && (
          <p role="status" className="hint">
            {STRATEGY_FULL}（{strategies.map((strategy) => strategy.name).join('、')}）
          </p>
        )}
        {draft.strategyActive && !draft.strategy.trim() && <p className="hint">启用前请填写策略</p>}
        <div className="sheet-actions">
          <button className="btn ghost" disabled={busy} onClick={() => setDraft(null)}>
            取消
          </button>
          <button
            className="btn"
            disabled={busy || (draft.strategyActive && !draft.strategy.trim())}
            onClick={() => void perform(draft, '备注与策略已保存')}
          >
            保存备注与策略
          </button>
        </div>
      </div>
    );
  };

  const mapping = (category: CategoryDefinition) => {
    const assigned = active.find((tier) => tier.id === category.valueTierId);
    const automatic = resolveValueTier(
      category.parentId ?? category.id,
      !child && assigned
        ? catalog.map((item) => (item === category ? { ...item, valueTierId: undefined } : item))
        : catalog,
      valueTiers,
    );
    return (
      <>
        {guidance(category)}
        <label className="tier-map">
          <span>{child ? '价值档位' : '归属价值模块'}</span>
          <select
            aria-label={`${category.name}价值档位`}
            value={assigned?.id ?? ''}
            disabled={busy}
            onChange={(event) =>
              void perform(
                {
                  kind: 'map',
                  categoryId: category.id,
                  valueTierId: event.target.value || null,
                },
                '价值档位已更新',
              )
            }
          >
            <option value="">
              {child ? '继承' : '自动'} · {automatic?.name ?? '未映射'}
            </option>
            {active.map((tier) => (
              <option key={tier.id} value={tier.id}>
                {tier.name}
              </option>
            ))}
          </select>
        </label>
      </>
    );
  };

  const row = (c: CategoryDefinition) => {
    const kids = child ? 0 : activeChildren(c.id).length;
    return (
      <div className={`category-management-row ${child ? 'category-child-row' : ''}`} key={c.id}>
        {editing === c.id ? (
          renameEditor(c)
        ) : (
          <>
            <strong className="category-name">
              {colorDot(c)}
              <span>{c.name}</span>
              {kids > 0 ? <span className="category-child-count">{kids} 个细分</span> : null}
            </strong>
            {colorTarget === c.id ? colorPalette(c) : null}
            {mapping(c)}
            <div className="category-row-actions">
              <button
                className="chip"
                aria-label={`修改${c.name}的归属`}
                disabled={busy || kids > 0}
                onClick={() => setMove({ id: c.id, parentId: c.parentId ?? '' })}
              >
                {child ? '换大类' : '转细分'}
              </button>
              <button
                className="chip"
                aria-label={`上移${c.name}`}
                disabled={busy || isFirstSibling(c)}
                onClick={() => void perform({ kind: 'up', id: c.id }, '顺序已保存')}
              >
                上移
              </button>
              <button
                className="chip"
                aria-label={`下移${c.name}`}
                disabled={busy || isLastSibling(c)}
                onClick={() => void perform({ kind: 'down', id: c.id }, '顺序已保存')}
              >
                下移
              </button>
              <button
                className="chip"
                disabled={busy}
                onClick={() => {
                  setEditing(c.id);
                  setEditName(c.name);
                  setMessage(null);
                }}
              >
                改名
              </button>
              <button
                className="chip"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      `删除“${c.name}”？有历史记录时只会停用：历史名称、备注和时长保留，之后仍可改标或恢复。`,
                    )
                  )
                    void perform(
                      { kind: 'delete', id: c.id },
                      '已从新记录选项中移除，历史引用仍保留',
                    );
                }}
              >
                删除
              </button>
            </div>
          </>
        )}
        {moveEditor(c)}
      </div>
    );
  };

  return (
    <section className="section category-manager" aria-busy={busy}>
      <div className="section-head">{child ? '细分归属' : '大类归属'}</div>
      <p className="hint">
        {child
          ? '细分默认继承大类的价值档位，也可以单独指定。'
          : '为大类选择价值档位，未单独指定的细分会一起更新。'}
      </p>
      {child && !parentId ? (
        <p className="hint">请先到大类模块添加一个大类。</p>
      ) : (
        <div className={`category-add ${child ? '' : 'root-add'}`}>
          <input
            aria-label="新分类名称"
            placeholder={child ? '新细分名称' : '新大类名称，例如工作'}
            value={name}
            maxLength={24}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
          {child && (
            <select
              aria-label="新分类归属"
              value={parentId}
              disabled={busy}
              onChange={(e) => setParentForNew(e.target.value)}
            >
              {topUsers.map((p) => (
                <option key={p.id} value={p.id}>
                  归到：{p.name}
                </option>
              ))}
            </select>
          )}
          <button
            className="btn"
            disabled={busy || !name.trim()}
            onClick={() =>
              void perform(
                {
                  kind: 'add',
                  id: `cat-${crypto.randomUUID()}`,
                  name,
                  parentId: child ? parentId : null,
                },
                child ? '细分已添加' : '大类已添加',
              )
            }
          >
            添加
          </button>
        </div>
      )}
      <div className="category-management-list">
        {child
          ? topUsers.map((parent) => {
              const children = activeChildren(parent.id);
              if (!children.length) return null;
              return (
                <div className="category-group" key={parent.id}>
                  <button
                    type="button"
                    className="category-collapse"
                    aria-expanded={!collapsed[parent.id]}
                    aria-label={`${collapsed[parent.id] ? '展开' : '收起'}${parent.name}的小标签`}
                    onClick={() =>
                      setCollapsed((current) => ({ ...current, [parent.id]: !current[parent.id] }))
                    }
                  >
                    {collapsed[parent.id] ? '▸' : '▾'} {parent.name} · {children.length} 个细分
                  </button>
                  {!collapsed[parent.id] && children.map(row)}
                </div>
              );
            })
          : topUsers.map(row)}
        {!child &&
          catalog
            .filter((item) => isSystemCategory(item.id))
            .map((system) => (
              <div className="category-management-row category-system-row" key={system.id}>
                {editing === system.id ? (
                  renameEditor(system)
                ) : (
                  <>
                    <strong className="category-name">
                      {colorDot(system)}
                      <span>{system.id === 'sleep' ? '主睡眠与补觉' : system.name}</span>
                      <span className="category-system-tag">系统</span>
                    </strong>
                    {system.id === PRE_SLEEP_CATEGORY && (
                      <div className="category-row-actions">
                        <button
                          className="chip"
                          disabled={busy}
                          onClick={() => {
                            setEditing(system.id);
                            setEditName(system.name);
                            setMessage(null);
                          }}
                        >
                          改名
                        </button>
                      </div>
                    )}
                    {mapping(system)}
                  </>
                )}
              </div>
            ))}
      </div>
      <p className="tiny">点色块换颜色。删除已使用的分类只会停用，历史记录仍保留。</p>
      {archived.length ? (
        <details className="archived-categories">
          <summary>已停用分类（历史仍保留）</summary>
          {archived.map((c) => {
            const parent = c.parentId ? catalog.find((p) => p.id === c.parentId) : null;
            return (
              <div className="category-management-row" key={c.id}>
                <span className="category-name">
                  <span className="category-color-static" aria-hidden="true">
                    <span
                      className="category-color-dot"
                      style={{ background: categoryColor(c.id, catalog) }}
                    />
                  </span>
                  <span>{parent ? `${parent.name} / ${c.name}` : c.name}</span>
                </span>
                {mapping(c)}
                <div className="category-row-actions">
                  <button
                    className="chip"
                    disabled={busy}
                    onClick={() => {
                      const next = window.prompt('修改分类名称（同步历史显示）', c.name);
                      if (next !== null)
                        void perform({ kind: 'rename', id: c.id, name: next }, '分类名称已保存');
                    }}
                  >
                    改名
                  </button>
                  <button
                    className="chip"
                    disabled={busy}
                    onClick={() =>
                      void perform({ kind: 'restore', id: c.id }, '分类已恢复，可用于新记录')
                    }
                  >
                    恢复使用
                  </button>
                </div>
              </div>
            );
          })}
        </details>
      ) : null}
      {message ? (
        <p className={message.error ? 'error' : 'status'} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
