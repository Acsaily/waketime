import { APP_VERSION, SCHEMA_VERSION, defaultData, type Settings } from './recordCodec';
import type { Cycle } from '../modules/time-tracking/index';
import {
  categoryName,
  categoryPath,
  childrenOf,
  completeCategories,
  defaultCategories,
  type CategoryDefinition,
} from '../modules/classification/index';
import { categoryOf, summarizeCycle } from '../modules/time-tracking/index';
import {
  formatClock,
  formatDate,
  formatDuration,
  formatHuman,
} from '../modules/time-tracking/index';
import {
  buildTrend,
  formatSigned,
  summarizeTrend,
  coverageOf,
  cycleAttribution,
  type AttributionContext,
} from '../modules/analytics/index';
import { normalizeAttribution, knownDuration } from '../modules/time-tracking/index';

export function attributionText(cycle: Cycle, nowMs: number): string {
  const { completeness } = coverageOf(cycle, nowMs);
  const a = cycleAttribution(cycle, nowMs);
  return `归属完整度：${completeness === null ? '—' : `${Math.round(completeness * 100)}%`}；主睡眠来源 ${cycle.source}；起床后来源：旧记录 ${formatHuman(a.legacyMs)}、明确 ${formatHuman(a.explicitMs)}、推定 ${formatHuman(a.inferredMs)}、系统补齐 ${formatHuman(a.systemGapMs)}。完整度仅表示时间归属；未结束或待确认周期的总睡眠为已知值。`;
}

export function segmentObservedEnd(cycle: Cycle, nowMs: number) {
  return normalizeAttribution(cycle, cycle.unknownIntervals ?? [], nowMs);
}

function segmentLines(cycle: Cycle, nowMs: number, categories: CategoryDefinition[]): string[] {
  const segs = cycle.session?.segments ?? [];
  if (segs.length === 0) return ['（当天没有计次记录）'];
  return segs.map((s) => {
    const a = segmentObservedEnd(cycle, nowMs);
    const end = Math.min(s.endAtMs || a.end, a.end);
    const dur = knownDuration(s.startAtMs, end, a.unknownSpans);
    const note = s.note?.trim() ? s.note.trim() : '（无备注）';
    return `${formatClock(s.startAtMs)}-${formatClock(end)}  ${formatHuman(dur).padEnd(6)}  [${categoryPath(categoryOf(s), categories)}] ${note}${s.endAtMs ? '' : '  [进行中]'}`;
  });
}

export function categorySummaryText(
  totals: ReturnType<typeof summarizeCycle>,
  categories: CategoryDefinition[],
): string {
  const catalog = completeCategories(
    categories,
    Object.keys(totals.categoryMs).map((category) => ({ category })),
  );
  const parts: string[] = [];
  for (const root of catalog.filter((c) => !c.parentId && c.id !== 'sleep')) {
    const own = totals.categoryMs[root.id] ?? 0;
    const kids = childrenOf(catalog, root.id).filter((c) => (totals.categoryMs[c.id] ?? 0) > 0);
    const total = own + kids.reduce((sum, c) => sum + (totals.categoryMs[c.id] ?? 0), 0);
    if (total <= 0 && root.id !== 'unclassified') continue;
    const label = `${root.name}${root.archived ? '（已停用）' : ''}`;
    if (kids.length > 0) {
      const detail = [
        ...kids.map((c) => `${c.name} ${formatHuman(totals.categoryMs[c.id] ?? 0)}`),
        ...(own > 0 ? [`未细分 ${formatHuman(own)}`] : []),
      ].join('；');
      parts.push(`${label} ${formatHuman(total)}（${detail}）`);
    } else {
      parts.push(`${label} ${formatHuman(total)}`);
    }
  }
  return parts.join('；');
}

export function buildDayTxt(
  cycle: Cycle,
  allCycles: Cycle[] = [cycle],
  categories: CategoryDefinition[] = defaultCategories(),
  now: () => number = Date.now,
  scope: 'all' | 'range' = 'all',
  context: AttributionContext = {},
): string {
  const segs = cycle.session?.segments ?? [];
  const nowMs = now();
  const totals = summarizeCycle(cycle, nowMs);
  const noNote = segs.filter((s) => !s.note?.trim() && s.endAtMs).length;
  const m = cycle.sleepMetrics;
  const lines: string[] = [];
  lines.push('清醒时光 · 单日记录');
  lines.push(`导出时间：${formatDate(nowMs)} ${formatClock(nowMs)}`);
  lines.push(`日期：${cycle.id}（${cycle.timeZone}）`);
  lines.push('');
  lines.push('== 睡眠 ==');
  lines.push(`昨晚睡着：${formatClock(cycle.sleepAtMs)}`);
  lines.push(`今早醒来：${formatClock(cycle.wakeAtMs)}`);
  lines.push(
    `主睡眠：${formatHuman(totals.mainSleepMs)}；补觉：${formatHuman(totals.napMs)}；总睡眠：${formatHuman(totals.totalSleepMs)}`,
  );
  lines.push(`清醒预算：${formatHuman(Math.max(0, 86_400_000 - totals.totalSleepMs))}`);
  lines.push(`参考截止：${formatClock(cycle.targetAtMs)}`);
  if (m.score !== null) lines.push(`睡眠得分：${m.score}`);
  if (m.reportedTotalMs !== null) lines.push(`手表记录总时长：${formatHuman(m.reportedTotalMs)}`);
  if (m.note) lines.push(`睡眠备注：${m.note}`);
  lines.push('');
  lines.push('== 时间轴（含补觉） ==');
  lines.push('时间段             时长    备注');
  lines.push(...segmentLines(cycle, nowMs, categories));
  lines.push('');
  lines.push(
    `实际清醒：${formatHuman(totals.awakeMs)}；${categorySummaryText(totals, categories)}`,
  );
  if (totals.unknownMs > 0)
    lines.push(`待确认：${formatHuman(totals.unknownMs)}（不计清醒或睡眠）`);
  lines.push(
    `共 ${segs.length} 段，其中 ${noNote} 段没有备注。未分类含暂停空档，补觉不计清醒；参考截止固定。`,
  );
  if (cycle.closedAtMs) lines.push(`本次记录已于 ${formatClock(cycle.closedAtMs)} 结束`);
  if (cycle.flags.length > 0) lines.push(`异常标记：${cycle.flags.join(', ')}`);
  // 波动 / 超时：相对上一周期的睡眠变化、相对参考截止的超时或提前
  lines.push(attributionText(cycle, nowMs));
  const trend = buildTrend(allCycles.length > 0 ? allCycles : [cycle], nowMs, context);
  const idx = trend.findIndex((d) => d.id === cycle.id);
  if (idx >= 0) {
    const d = trend[idx];
    lines.push('');
    lines.push('== 波动与超时 ==');
    lines.push(
      '距本次起床：' +
        formatDuration(Math.max(0, Math.min(cycle.closedAtMs ?? nowMs, nowMs) - cycle.wakeAtMs)),
    );
    lines.push('本周期睡眠时长：' + formatHuman(totals.totalSleepMs));
    if (d.durationDeltaMs !== null) {
      lines.push(
        '与上一周期相比睡眠：' +
          formatSigned(d.durationDeltaMs) +
          (d.durationDeltaMs > 0 ? '（睡久了）' : '（睡少了）'),
      );
    }
    if (d.driftMs !== null) {
      lines.push(
        '相对参考截止：' +
          formatSigned(d.driftMs) +
          (d.driftMs > 0 ? '（超时/熬夜）' : d.driftMs < 0 ? '（提前睡/缩减）' : '（刚好）'),
      );
    } else {
      lines.push(
        scope === 'range'
          ? '相对参考截止：所选范围内没有下一周期，无法计算'
          : '相对参考截止：还没有下一个周期，无法计算（等下一次录入后自动补上）',
      );
    }
    const s = summarizeTrend(trend);
    lines.push(
      '累计：超时 ' +
        formatSigned(s.totalOverrunMs) +
        ' / 提前 ' +
        formatSigned(s.totalShrinkMs) +
        ' / 平均睡眠 ' +
        (s.avgSleepMs === null ? '—' : formatHuman(s.avgSleepMs)) +
        (s.sleepSamples !== undefined ? `（${s.sleepSamples} 个有效样本）` : ''),
    );
  }
  lines.push('');
  lines.push('（时间为本地时间；本文件由「清醒时光」App 导出，可交给 AI 做作息分析）');
  return lines.join('\n');
}

/** Network history uses the most recently recorded wake day's timezone for all
 * analysis. An empty mirror or invalid timezone has a deterministic UTC fallback. */
export function networkAnalysisTimeZone(cycles: readonly Cycle[]): string {
  const latest = [...cycles].sort(
    (a, b) => b.wakeAtMs - a.wakeAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )[0];
  const zone = latest?.timeZone;
  if (!zone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return 'UTC';
  }
}

export function buildBackupJson(
  cycles: Cycle[],
  settings: Settings = defaultData().settings,
  now: () => number = Date.now,
  exportScope?: 'cycle' | 'history' | 'range',
  context: AttributionContext = {},
  analysisTimeZone?: string,
): string {
  const categories = completeCategories(
    settings.categories,
    cycles.flatMap((c) => c.session?.segments ?? []),
  );
  const nowMs = now();
  const trend = buildTrend(cycles, nowMs, context, analysisTimeZone);
  const summary = summarizeTrend(trend, analysisTimeZone);
  return JSON.stringify(
    {
      schemaVersion: SCHEMA_VERSION,
      appVersion: APP_VERSION,
      exportedAtMs: nowMs,
      statisticsVersion: 2,
      ...(exportScope ? { exportScope } : {}),
      settings: { ...settings, categories },
      cycles,
      cycleSummaries: cycles.map((c) => {
        const totals = summarizeCycle(c, nowMs);
        return {
          cycleId: c.id,
          ...totals,
          ...coverageOf(c, nowMs),
          mainSleepSource: c.source,
          attribution: cycleAttribution(c, nowMs),
          categorySummaries: Object.entries(totals.categoryMs).map(([id, durationMs]) => {
            const cat = categories.find((item) => item.id === id);
            const parent = cat?.parentId
              ? categories.find((item) => item.id === cat.parentId)
              : null;
            return {
              id,
              name: categoryName(id, categories),
              archived: cat?.archived ?? true,
              durationMs,
              parentId: cat?.parentId ?? null,
              parentName: parent?.name ?? null,
              color: cat?.color ?? null,
            };
          }),
        };
      }),
      // 给 AI 的分析字段：每天睡眠时长/入睡/起床/超时或提前，以及汇总
      trend,
      trendSummary: summary,
    },
    null,
    2,
  );
}

export function dayFileName(cycleId: string, ext: string): string {
  return `waketime-${cycleId}.${ext}`;
}
