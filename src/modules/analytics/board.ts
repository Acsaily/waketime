import {
  categoryColor,
  categoryName,
  defaultValueTiers,
  resolveValueTier,
  type CategoryCatalog,
  type ValueTierDefinition,
} from '../classification/index';
import { summarizeCycle } from '../time-tracking/index';
import {
  addLocalDaysMs,
  dateKeyOfMs,
  formatWeekday,
  startOfLocalDayMs,
  type DayMetric,
} from './history';
import {
  categoryEntries,
  percentMap,
  rootIdOf,
  shiftPeriod,
  type CategoryPeriod,
  type StatsLevel,
} from './categoryStats';
import { timeSlots, type Grain, type TimeSlot } from './periods';
import { valueComposition } from './valueComposition';

export type Measure = 'total' | 'average' | 'share';
export type Dimension = 'tier' | 'root';
export interface BoardFocus {
  tier?: string;
  category?: { id: string; level: StatsLevel };
  slot?: TimeSlot;
}

interface Sample {
  days: number;
  capacity: number;
  totals: Record<string, number>;
  counts: Record<string, number>;
  total: number;
  full: number;
}

export function measureValue(ms: number, sample: Sample, measure: Measure) {
  if (!sample.days) return null;
  if (measure === 'average') return ms / sample.days;
  if (measure === 'share') return sample.full ? (100 * ms) / sample.full : null;
  return ms;
}

function compare(ms: number, before: number, current: Sample, previous: Sample, measure: Measure) {
  const value = measureValue(ms, current, measure);
  const prior = measureValue(before, previous, measure);
  return value === null || prior === null ? null : value - prior;
}

function dailySamples(days: Map<string, DayMetric>, now: number, dates: number[]) {
  const result = new Map<number, Sample>();
  for (const date of new Set(dates)) {
    const day = days.get(dateKeyOfMs(date));
    if (!day || date > now) continue;
    const totals: Record<string, number> = Object.create(null);
    const counts: Record<string, number> = Object.create(null);
    let total = 0;
    const add = (id: string, ms: number) => {
      if (ms <= 0) return;
      totals[id] = (totals[id] ?? 0) + ms;
      counts[id] = (counts[id] ?? 0) + 1;
      total += ms;
    };
    for (const cycle of day.cycles) {
      const summary = summarizeCycle(cycle, now, add);
      add('sleep', summary.mainSleepMs);
    }
    if (total > 0) result.set(date, { days: 1, capacity: 1, totals, counts, total, full: total });
  }
  return result;
}

export function buildBoard(
  days: Map<string, DayMetric>,
  period: CategoryPeriod,
  now: number,
  settings: { categories: CategoryCatalog; valueTiers?: ValueTierDefinition[] },
  grain: Grain,
  measure: Measure,
  focus: BoardFocus,
  level: StatsLevel,
) {
  const { categories } = settings;
  const valueTiers = [...(settings.valueTiers ?? defaultValueTiers())].sort(
    (first, second) => first.order - second.order,
  );
  const { mode, startMs } = period;
  const slots = timeSlots(mode, startMs, grain);
  const all = slots.flatMap((slot) => slot.dates);
  const previousSlots = timeSlots(mode, shiftPeriod(mode, startMs, -1), grain);
  const priorDates = previousSlots.flatMap((slot) => slot.dates);
  const previous = period.ongoing
    ? priorDates.slice(0, all.filter((date) => date <= now).length)
    : priorDates;
  const lead = Array.from({ length: 6 }, (_, index) => addLocalDaysMs(startMs, index - 6));
  const daily = dailySamples(days, now, [...all, ...previous, ...lead]);
  const roots = new Map(categories.map((item) => [item.id, rootIdOf(item.id, categories)]));
  const tiers = new Map(
    categories.map((item) => [
      item.id,
      resolveValueTier(item.id, categories, valueTiers)?.id ?? '',
    ]),
  );
  const root = (id: string) => roots.get(id) ?? id;
  const tier = (id: string) => tiers.get(id) ?? '';
  const inTier = (id: string) => focus.tier === undefined || tier(id) === focus.tier;
  const inCategory = (id: string) =>
    !focus.category || (focus.category.level === 'parent' ? root(id) : id) === focus.category.id;
  const matches = (id: string) => inTier(id) && inCategory(id);
  const sample = (dates: number[], include: (id: string) => boolean = () => true): Sample => {
    const totals: Record<string, number> = Object.create(null);
    const counts: Record<string, number> = Object.create(null);
    let recorded = 0,
      total = 0,
      full = 0;
    for (const date of dates) {
      const data = daily.get(date);
      if (!data) continue;
      recorded++;
      full += data.full;
      for (const [id, ms] of Object.entries(data.totals)) {
        if (!include(id)) continue;
        totals[id] = (totals[id] ?? 0) + ms;
        counts[id] = (counts[id] ?? 0) + data.counts[id];
        total += ms;
      }
    }
    return { days: recorded, capacity: dates.length, totals, counts, total, full };
  };
  const dates = focus.slot?.dates ?? all;
  const slotIndex = slots.findIndex((slot) => slot.key === focus.slot?.key);
  const corresponding =
    slotIndex >= 0
      ? (previousSlots[slotIndex]?.dates ?? []).filter((date) => previous.includes(date))
      : focus.slot
        ? previous.filter((date) => new Date(date).getDay() === new Date(dates[0]).getDay())
        : previous;
  const whole = sample(dates);
  const before = sample(corresponding);
  const current = sample(dates, matches);
  const compositionOf = (data: Sample) => {
    const { sleep = 0, ...awake } = data.totals;
    return valueComposition(awake, sleep, categories, valueTiers);
  };
  const composition = compositionOf(whole);
  const weekend = (date: number) => [0, 6].includes(new Date(date).getDay());
  const weekdays = sample(dates.filter((date) => !weekend(date)));
  const weekends = sample(dates.filter(weekend));
  const layers = (dimension: Dimension) => {
    const groups = (data: Sample) => {
      if (dimension === 'tier') return compositionOf(data).rows;
      const amounts = new Map<string, number>();
      for (const [id, ms] of Object.entries(data.totals))
        amounts.set(root(id), (amounts.get(root(id)) ?? 0) + ms);
      const rows = Array.from(amounts, ([id, ms]) => ({ id, ms })).sort(
        (first, second) => second.ms - first.ms,
      );
      const shares = percentMap(rows, data.total);
      return rows.map((row) => ({
        ...row,
        name: row.id === 'sleep' ? '主睡眠与补觉' : categoryName(row.id, categories),
        color: categoryColor(row.id, categories),
        percent: shares.get(row.id) ?? 0,
      }));
    };
    const prior = groups(before);
    const work = groups(weekdays);
    const rest = groups(weekends);
    const list = groups(whole);
    for (const row of prior)
      if (!list.some((item) => item.id === row.id)) list.push({ ...row, ms: 0, percent: 0 });
    return list.map((row) => {
      const old = prior.find((item) => item.id === row.id)?.ms ?? 0;
      return {
        ...row,
        selected:
          dimension === 'tier'
            ? focus.tier === row.id ||
              (focus.tier === undefined &&
                !!focus.category &&
                Object.keys(current.totals).some((id) => tier(id) === row.id))
            : focus.category
              ? root(focus.category.id) === row.id
              : focus.tier !== undefined &&
                Object.keys(current.totals).some((id) => root(id) === row.id),
        average: measureValue(row.ms, whole, 'average'),
        value: measureValue(row.ms, whole, measure),
        avgDelta: compare(row.ms, old, whole, before, 'average'),
        delta: compare(row.ms, old, whole, before, measure),
        work: measureValue(work.find((item) => item.id === row.id)?.ms ?? 0, weekdays, 'average'),
        rest: measureValue(rest.find((item) => item.id === row.id)?.ms ?? 0, weekends, 'average'),
      };
    });
  };
  const bucketMeasure =
    mode === 'month' && grain === 'week' && measure !== 'share' ? 'average' : measure;
  const selected = focus.category !== undefined || focus.tier !== undefined;
  const forTrend = (id: string) => (selected ? matches(id) : id !== 'sleep');
  const series = (
    kind: 'bars' | 'rolling' | 'cumulative' | 'weekday' | 'composition',
    dimension: Dimension,
  ) => {
    const order = new Map(
      (dimension === 'tier' ? valueTiers : categories).map((item, index) => [item.id, index]),
    );
    const rank = (id: string) => order.get(id) ?? order.size;
    const axis =
      kind === 'weekday'
        ? Array.from({ length: 7 }, (_, index) => {
            const dates = all.filter((date) => (new Date(date).getDay() + 6) % 7 === index);
            return { dates, key: `weekday-${index}`, label: formatWeekday(dates[0]) };
          })
        : slots;
    return axis.map((slot) => {
      const end = Math.min(slot.dates.at(-1)!, startOfLocalDayMs(now));
      const inside = sample(slot.dates);
      const range =
        kind === 'rolling'
          ? Array.from({ length: 7 }, (_, index) => addLocalDaysMs(end, index - 6))
          : kind === 'cumulative'
            ? all.filter((date) => date <= end)
            : slot.dates;
      const data = sample(
        inside.days ? range : slot.dates,
        kind === 'composition' ? () => true : forTrend,
      );
      const unit =
        kind === 'rolling' || kind === 'weekday'
          ? measure === 'share'
            ? 'share'
            : 'average'
          : kind === 'cumulative'
            ? measure
            : bucketMeasure;
      const values = new Map<string, number>();
      for (const [id, ms] of Object.entries(data.totals)) {
        const key =
          dimension === 'tier'
            ? tier(id)
            : level === 'child' && kind !== 'composition'
              ? id
              : root(id);
        values.set(key, (values.get(key) ?? 0) + ms);
      }
      const stack = Array.from(values, ([id, ms]) => {
        const definition = valueTiers.find((item) => item.id === id);
        return {
          id,
          ms,
          color:
            dimension === 'tier' ? (definition?.color ?? '#9099ac') : categoryColor(id, categories),
          name:
            dimension === 'tier' ? (definition?.name ?? '未映射') : categoryName(id, categories),
          dim:
            kind === 'composition' &&
            selected &&
            !Object.keys(current.totals).some(
              (key) => (dimension === 'tier' ? tier(key) : root(key)) === id,
            ),
        };
      }).sort(
        (first, second) => rank(first.id) - rank(second.id) || first.id.localeCompare(second.id),
      );
      const sleep = sample(inside.days ? range : slot.dates, (id) => id === 'sleep');
      return {
        ...slot,
        data,
        stack,
        unit,
        value: measureValue(data.total, data, unit),
        sleep: selected ? null : measureValue(sleep.total, sleep, unit),
        highlighted: !!focus.slot && slot.dates.some((date) => dates.includes(date)),
      };
    });
  };
  const categoryFilter = (id: string) =>
    inTier(id) && (focus.tier !== undefined || focus.category?.id === 'sleep' || id !== 'sleep');
  const parent = focus.category?.level === 'parent' && level === 'child' ? focus.category.id : null;
  const entriesFor = (range: number[]) => {
    const data = sample(range, (id) => categoryFilter(id) && (!parent || root(id) === parent));
    const rows = categoryEntries({ ...period, totals: data.totals }, categories, level, parent);
    const percentages = percentMap(rows, data.total);
    return { data: { ...data, full: data.total }, rows, percentages };
  };
  const present = entriesFor(dates);
  const past = entriesFor(corresponding);
  const shares = [
    ...present.rows,
    ...past.rows
      .filter((row) => !present.rows.some((item) => item.id === row.id))
      .map((row) => ({ ...row, ms: 0 })),
  ].map((row) => {
    const count = Object.entries(present.data.counts).reduce(
      (sum, [id, amount]) => sum + ((level === 'parent' ? root(id) : id) === row.id ? amount : 0),
      0,
    );
    const old = past.rows.find((item) => item.id === row.id)?.ms ?? 0;
    return {
      ...row,
      name: row.id === 'sleep' ? '主睡眠与补觉' : row.name,
      count,
      perVisit: count ? row.ms / count : null,
      value: measureValue(row.ms, present.data, measure),
      average: measureValue(row.ms, present.data, 'average'),
      percent: present.percentages.get(row.id) ?? 0,
      delta: compare(row.ms, old, present.data, past.data, measure),
      selected:
        !!focus.category &&
        (level === 'parent' ? root(focus.category.id) === row.id : inCategory(row.id)),
    };
  });
  const previousCoverage = focus.slot ? sample(previous) : before;
  return {
    whole,
    before,
    previousCoverage,
    current,
    composition,
    layers,
    weekdays,
    weekends,
    series,
    shares,
    slots,
    bucketMeasure,
    shareTotal: present.data.total,
    percentages: present.percentages,
    coverage: sample(all),
    selected,
  };
}

export type Board = ReturnType<typeof buildBoard>;
