import {
  categoryName,
  defaultValueTiers,
  resolveValueTier,
  type CategoryCatalog,
} from '../classification/index';
import {
  percentMap,
  rangeSleepMs,
  rootIdOf,
  type CategoryDayTotal,
  type CategoryPeriod,
} from './categoryStats';

export function bucketSleepTotals(
  period: CategoryPeriod,
  dayTotals: Map<string, CategoryDayTotal>,
) {
  return period.buckets.map((bucket) => rangeSleepMs(dayTotals, bucket.startMs, bucket.endMs));
}

export function tierTrend(
  period: CategoryPeriod,
  sleepTotals: number[],
  tierId: string,
  categories: CategoryCatalog,
  tiers = defaultValueTiers(),
) {
  const matches = (id: string) => (resolveValueTier(id, categories, tiers)?.id ?? '') === tierId;
  const ids = Object.keys(period.totals).filter(matches);
  const includesSleep = matches('sleep');
  return period.buckets.map((bucket, index) => {
    const sleepMs = sleepTotals[index];
    const totalMs = bucket.totalMs + sleepMs;
    const ms = ids.reduce(
      (sum, id) => sum + (bucket.categoryMs[id] ?? 0),
      includesSleep ? sleepMs : 0,
    );
    return { ms, percent: totalMs ? (ms / totalMs) * 100 : null };
  });
}

export function valueComposition(
  categoryMs: Record<string, number>,
  sleepMs: number,
  categories: CategoryCatalog,
  tiers = defaultValueTiers(),
) {
  const rows = tiers
    .filter((tier) => !tier.archived)
    .map((tier) => ({ ...tier, ms: 0, roots: new Map<string, number>() }));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const unmapped = {
    id: '',
    name: '未映射',
    color: '#9099ac',
    order: rows.length,
    ms: 0,
    roots: new Map<string, number>(),
  };
  for (const [id, duration] of [...Object.entries(categoryMs), ['sleep', sleepMs] as const]) {
    if (!duration) continue;
    const tier = resolveValueTier(id, categories, tiers);
    const row = tier ? byId.get(tier.id)! : unmapped;
    row.ms += duration;
    const root = rootIdOf(id, categories);
    row.roots.set(root, (row.roots.get(root) ?? 0) + duration);
  }
  if (unmapped.ms > 0) rows.push(unmapped);
  const totalMs = rows.reduce((sum, row) => sum + row.ms, 0);
  const percentages = percentMap(rows, totalMs);
  return {
    totalMs,
    rows: rows.map(({ roots, ...row }) => {
      const entries = Array.from(roots, ([id, ms]) => ({ id, ms })).sort(
        (first, second) => second.ms - first.ms,
      );
      const shares = percentMap(entries, row.ms);
      return {
        ...row,
        percent: percentages.get(row.id) ?? 0,
        groups: entries.map(({ id, ms }) => ({
          id,
          ms,
          name: id === 'sleep' ? '主睡眠与补觉' : categoryName(id, categories),
          percent: shares.get(id) ?? 0,
        })),
      };
    }),
  };
}
