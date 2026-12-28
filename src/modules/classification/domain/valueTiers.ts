import { isCategoryId, isHexColor, shortText, type CategoryCatalog } from './categories';

export interface ValueTierDefinition {
  id: string;
  name: string;
  color: string;
  order: number;
  archived?: boolean;
  note?: string;
}

export const TIER_TEMPLATES = {
  default: '默认五档',
  gap: 'Gap 自主进阶模板',
  steady: '上班稳态模板',
};
type Template = keyof typeof TIER_TEMPLATES;

export function defaultValueTiers(template: Template = 'default'): ValueTierDefinition[] {
  const tiers = [
    { id: 'high', name: '高价值产出', color: '#52d7b0' },
    { id: 'necessary', name: '必要日常', color: '#5ba6ff' },
    { id: 'leisure', name: '主动娱乐', color: '#ffc36a' },
    { id: 'low', name: '低价值消耗', color: '#f08795' },
    { id: 'recovery', name: '睡眠恢复', color: '#aa98ff' },
  ];
  if (template === 'gap') {
    tiers[0].name = '自主学习与创作';
    tiers[1].name = '生活照料';
    tiers[2].name = '兴趣探索';
  }
  if (template === 'steady') {
    tiers[0].name = '专注工作';
    tiers[1].name = '通勤与日常';
    tiers[2].name = '下班放松';
    tiers.splice(1, 0, tiers.pop()!);
  }
  return tiers.map((tier, order) => ({ ...tier, order }));
}

export function parseValueTiers(input: unknown): ValueTierDefinition[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const tiers: ValueTierDefinition[] = [];
  for (const item of input) {
    if (
      !item ||
      !isCategoryId(item.id) ||
      tiers.some((tier) => tier.id === item.id) ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      !isHexColor(item.color) ||
      !Number.isFinite(item.order)
    )
      return undefined;
    const note = shortText(item.note, 120);
    tiers.push({
      ...(note ? { note } : {}),
      id: item.id,
      name: item.name.trim(),
      color: item.color,
      order: item.order,
      ...(typeof item.archived === 'boolean' ? { archived: item.archived } : {}),
    });
  }
  return tiers.sort((first, second) => first.order - second.order);
}

export function resolveValueTier(
  id: string,
  categories: CategoryCatalog,
  tiers = defaultValueTiers(),
) {
  const category = categories.find((item) => item.id === id);
  const root = categories.find((item) => item.id === category?.parentId) ?? category;
  const available = (key?: string) => tiers.find((tier) => !tier.archived && tier.id === key);
  const explicit = available(category?.valueTierId) ?? available(root?.valueTierId);
  if (explicit) return explicit;
  const name = root?.name ?? '';
  const key = root?.id ?? id;
  if (key === 'sleep') return available('recovery');
  if (key === 'unclassified') return available('low');
  if (key === 'work' || /自我提升|学习|工作|创作/.test(name)) return available('high');
  if (/娱乐|游戏/.test(name)) return available('leisure');
  if (key === 'daily' || /日常|通勤|家务/.test(name)) return available('necessary');
  return available('low');
}

export type ValueTierAction =
  | { kind: 'preset'; template: Template }
  | { kind: 'map'; categoryId: string; valueTierId: string | null }
  | { kind: 'add' | 'edit'; id: string; name: string; color: string; note?: string }
  | { kind: 'up' | 'down' | 'archive' | 'restore' | 'delete'; id: string };

export function changeValueTiers(
  settings: { categories: CategoryCatalog; valueTiers?: ValueTierDefinition[] },
  action: ValueTierAction,
) {
  const categories = settings.categories.map((category) => ({ ...category }));
  let tiers = (settings.valueTiers ?? defaultValueTiers()).map((tier) => ({ ...tier }));
  if (action.kind === 'preset') {
    const preset = defaultValueTiers(action.template);
    for (const item of preset) {
      const note = tiers.find((tier) => tier.id === item.id)?.note;
      if (note) item.note = note;
    }
    tiers = [...preset, ...tiers.filter((item) => !preset.some((tier) => tier.id === item.id))];
  } else if (action.kind === 'map') {
    const category = categories.find((item) => item.id === action.categoryId);
    if (!category) throw new Error('分类已变更，请重新选择');
    if (action.valueTierId === null) delete category.valueTierId;
    else {
      if (!tiers.some((tier) => tier.id === action.valueTierId && !tier.archived))
        throw new Error('档位不可用，请重新选择');
      category.valueTierId = action.valueTierId;
    }
  } else {
    const index = tiers.findIndex((tier) => tier.id === action.id);
    if (action.kind !== 'add' && index < 0) throw new Error('档位已变更，请重新选择');
    const tier = tiers[index];
    switch (action.kind) {
      case 'add':
      case 'edit': {
        const name = action.name.trim();
        if (!name || Array.from(name).length > 16 || !isHexColor(action.color))
          throw new Error('请填写 1–16 个字的名称并选择颜色');
        if (tiers.some((item) => item.id !== action.id && item.name === name))
          throw new Error('已有同名档位');
        if (action.kind === 'add') {
          if (tier || !isCategoryId(action.id)) throw new Error('档位 ID 不可用');
          tiers.push({ id: action.id, name, color: action.color, order: tiers.length });
        } else tiers[index] = { ...tier, name, color: action.color };
        if (action.note !== undefined) {
          const note = action.note.trim();
          if (Array.from(note).length > 120) throw new Error('备注最多 120 字');
          const target = tiers[action.kind === 'add' ? tiers.length - 1 : index];
          if (note) target.note = note;
          else delete target.note;
        }
        break;
      }
      case 'up':
      case 'down': {
        const step = action.kind === 'up' ? -1 : 1;
        let target = index + step;
        while (tiers[target]?.archived) target += step;
        if (tiers[target]) [tiers[target], tiers[index]] = [tier, tiers[target]];
        break;
      }
      case 'archive':
      case 'restore':
        tier.archived = action.kind === 'archive';
        break;
      case 'delete':
        tiers.splice(index, 1);
        for (const category of categories)
          if (category.valueTierId === action.id) delete category.valueTierId;
        break;
    }
  }
  return { categories, valueTiers: tiers.map((tier, order) => ({ ...tier, order })) };
}
