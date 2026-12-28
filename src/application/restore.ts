import {
  completeCategories,
  validateStrategies,
  defaultValueTiers,
  type ValueTierDefinition,
  type CategoryDefinition,
} from '../modules/classification/index';
import { parseDataText, type AppData } from './recordCodec';
import type { Cycle } from '../modules/time-tracking/index';
import { dayFileName } from './exportFormat';

export interface RestoreBackup {
  cycles: Cycle[];
  categories: CategoryDefinition[];
  valueTiers?: ValueTierDefinition[];
  partial?: true;
}
export type RestoreMode = 'overwrite' | 'merge';
export type CategoryResolutions = Record<string, 'local' | 'backup'>;
export interface CategoryConflict {
  id: string;
  local: CategoryDefinition;
  backup: CategoryDefinition;
}

export function readRestoreBackup(
  input: unknown,
  now: () => number = Date.now,
  filename?: string,
): RestoreBackup {
  // 兼容旧的纯周期数组；有 schema 的文件必须严格按支持的版本校验。
  const raw = Array.isArray(input) ? { schemaVersion: 1, cycles: input } : input;
  const parsed = parseDataText(JSON.stringify(raw), now);
  if (!parsed) throw new Error('备份结构、分类目录或版本不兼容，没有改动任何数据');
  const hasScope =
    typeof raw === 'object' && raw !== null && ('exportRange' in raw || 'exportScope' in raw);
  const legacySingleCycle =
    parsed.cycles.length === 1 && filename === dayFileName(parsed.cycles[0].id, 'json');
  return {
    cycles: parsed.cycles,
    categories: parsed.settings.categories,
    ...(parsed.settings.valueTiers ? { valueTiers: parsed.settings.valueTiers } : {}),
    ...(hasScope || legacySingleCycle ? { partial: true } : {}),
  };
}

export function categoryConflicts(
  local: CategoryDefinition[],
  backup: CategoryDefinition[],
): CategoryConflict[] {
  return backup.flatMap((b) => {
    const a = local.find((c) => c.id === b.id);
    return a &&
      (a.name !== b.name ||
        a.note !== b.note ||
        a.strategy !== b.strategy ||
        !!a.strategyActive !== !!b.strategyActive ||
        a.valueTierId !== b.valueTierId ||
        a.archived !== b.archived ||
        (a.color ?? null) !== (b.color ?? null) ||
        (a.parentId ?? null) !== (b.parentId ?? null))
      ? [{ id: b.id, local: a, backup: b }]
      : [];
  });
}

/** 先在隔离对象中完成校验和冲突处理，调用方安全写盘后才发布。 */
export function buildRestoredData(
  current: AppData,
  backup: RestoreBackup,
  mode: RestoreMode,
  resolutions: CategoryResolutions = {},
  protectedCycleId?: string,
): AppData {
  if (mode === 'overwrite' && backup.partial) {
    throw new Error('局部导出的记录只能合并恢复；覆盖恢复请使用全量备份');
  }
  if (mode === 'overwrite' && !backup.cycles.length && current.cycles.length) {
    throw new Error('备份没有周期记录，只能合并分类，不能用它清空现有记录');
  }
  const conflicts = categoryConflicts(current.settings.categories, backup.categories);
  if (conflicts.some((c) => !['local', 'backup'].includes(resolutions[c.id]))) {
    throw new Error('请先确认每个冲突分类使用本机还是备份的名称与停用状态');
  }
  const categories = current.settings.categories.map((c) => ({ ...c }));
  for (const incoming of backup.categories) {
    const index = categories.findIndex((c) => c.id === incoming.id);
    if (index < 0) categories.push({ ...incoming });
    else if (!conflicts.some((c) => c.id === incoming.id) || resolutions[incoming.id] === 'backup')
      categories[index] = { ...incoming };
  }
  validateStrategies(categories);
  const map = new Map(
    (mode === 'merge'
      ? current.cycles
      : current.cycles.filter((c) => c.id === protectedCycleId)
    ).map((c) => [c.id, c]),
  );
  for (const cycle of backup.cycles) {
    if (cycle.id !== protectedCycleId) map.set(cycle.id, cycle);
  }
  const cycles = [...map.values()].sort((a, b) => b.wakeAtMs - a.wakeAtMs);
  const local = current.settings.valueTiers;
  const incoming = backup.valueTiers;
  let valueTiers = local;
  if (incoming && (local || JSON.stringify(incoming) !== JSON.stringify(defaultValueTiers()))) {
    valueTiers =
      mode === 'merge' && local
        ? [...local, ...incoming.filter((tier) => !local.some((item) => item.id === tier.id))].map(
            (tier, order) => ({ ...tier, order }),
          )
        : incoming;
  }
  return {
    ...current,
    settings: {
      ...current.settings,
      ...(valueTiers ? { valueTiers } : {}),
      categories: completeCategories(
        categories,
        cycles.flatMap((c) => c.session?.segments ?? []),
      ),
    },
    cycles,
  };
}
