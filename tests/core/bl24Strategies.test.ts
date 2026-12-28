import { describe, expect, it } from 'vitest';
import {
  activeStrategies,
  changeCategories,
  changeValueTiers,
  defaultCategories,
  defaultValueTiers,
  strategyFor,
  STRATEGY_FULL,
  STRATEGY_LIMIT,
  validateStrategies,
  type CategoryCatalog,
} from '../../src/modules/classification/index';

const note = '🌙'.repeat(120);
const strategy = '读'.repeat(80);
const guidance = { kind: 'guidance', id: 'work', note, strategy, strategyActive: true } as const;
const unused = new Set<string>();

describe('BL-24 分类备注和轻策略', () => {
  it('去首尾空白后按 Unicode 码点允许 120 字备注和 80 字策略，清空不留字段', () => {
    const original = defaultCategories();
    const saved = changeCategories(
      original,
      { ...guidance, note: ` ${note} `, strategy: `\n${strategy}` },
      unused,
    );
    expect(strategyFor(saved, 'work')).toMatchObject({ note, strategy, strategyActive: true });
    const cleared = changeCategories(
      saved,
      { ...guidance, note: ' ', strategy: '', strategyActive: false },
      unused,
    );
    expect(cleared).toEqual(original);
    expect(activeStrategies(original)).toEqual([]);
  });

  it.each([
    [{ note: note + '字' }, '备注最多 120 字'],
    [{ strategy: strategy + '字' }, '策略最多 80 字'],
    [{ strategy: ' \n ' }, '请先启用分类并填写策略'],
  ] as const)('无效指导 %s 不修改原目录', (patch, message) => {
    const original = defaultCategories();
    expect(() => changeCategories(original, { ...guidance, ...patch }, unused)).toThrow(message);
    expect(original).toEqual(defaultCategories());
  });

  it('恰好三条仍可编辑，第四条被拒绝，停用释放名额且保留文案', () => {
    expect(STRATEGY_LIMIT).toBe(3);
    const full = ['work', 'daily', 'sleep'].reduce(
      (categories, id) => changeCategories(categories, { ...guidance, id }, unused),
      defaultCategories(),
    );
    const updated = changeCategories(full, { ...guidance, strategy: '先写计划' }, unused);
    expect(activeStrategies(updated)).toHaveLength(3);
    const fourth = { ...guidance, id: 'unclassified' };
    expect(() => changeCategories(updated, fourth, unused)).toThrow(STRATEGY_FULL);
    const released = changeCategories(updated, { ...guidance, strategyActive: false }, unused);
    expect(released.find((item) => item.id === 'work')).toMatchObject({
      strategy,
      strategyActive: false,
    });
    expect(
      activeStrategies(changeCategories(released, fourth, unused)).map((item) => item.id),
    ).toEqual(['daily', 'unclassified', 'sleep']);
  });

  it('有引用的分类归档自动停用，禁止再启用，恢复分类后仍需手动启用', () => {
    const references = new Set(['work']);
    const enabled = changeCategories(defaultCategories(), guidance, references);
    const archived = changeCategories(enabled, { kind: 'delete', id: 'work' }, references);
    expect(archived.find((item) => item.id === 'work')).toMatchObject({
      archived: true,
      strategyActive: false,
      note,
      strategy,
    });
    expect(() => changeCategories(archived, guidance, references)).toThrow(
      '请先启用分类并填写策略',
    );
    const restored = changeCategories(archived, { kind: 'restore', id: 'work' }, references);
    expect(strategyFor(restored, 'work')).toBeUndefined();
    expect(activeStrategies(changeCategories(restored, guidance, references))).toHaveLength(1);
  });

  it('细分优先自身策略，其次继承大类，归档、未知、空分类不触发', () => {
    const catalog: CategoryCatalog = [
      { id: 'work', name: '工作', archived: false, strategy: '计划', strategyActive: true },
      {
        id: 'study',
        name: '研读',
        archived: false,
        parentId: 'work',
        strategy: '摘录',
        strategyActive: true,
      },
    ];
    expect(strategyFor(catalog, 'study')?.strategy).toBe('摘录');
    catalog[1].strategyActive = false;
    expect(strategyFor(catalog, 'study')?.strategy).toBe('计划');
    catalog[1].archived = true;
    for (const id of ['study', 'unknown', null]) expect(strategyFor(catalog, id)).toBeUndefined();
    catalog[0].archived = true;
    expect(activeStrategies(catalog)).toEqual([]);
    expect(() => validateStrategies(catalog)).toThrow('请先启用分类并填写策略');
  });

  it('价值档位同样限制 120 字，切换模板按 ID 保留备注，可显式清空', () => {
    const settings = { categories: defaultCategories() };
    const edit = { ...defaultValueTiers()[0], kind: 'edit' as const, note };
    const saved = changeValueTiers(settings, edit);
    const steady = changeValueTiers(saved, { kind: 'preset', template: 'steady' });
    expect(steady.valueTiers.find((tier) => tier.id === 'high')?.note).toBe(note);
    expect(() => changeValueTiers(saved, { ...edit, note: note + '字' })).toThrow(
      '备注最多 120 字',
    );
    expect(changeValueTiers(saved, { ...edit, note: ' ' }).valueTiers[0]).not.toHaveProperty(
      'note',
    );
  });
});
