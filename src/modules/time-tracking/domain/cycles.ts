import { PRE_SLEEP_CATEGORY } from '../../classification/index';
import type { Cycle, Segment, TimerSession } from './model';
import { categoryOf, repairWakeGap, sanitizeSegments } from './segments';

/** 旧数据自愈：把一天里所有段洗干净 */
export function sanitizeCycle(cycle: Cycle): Cycle {
  if (!cycle.session) return cycle;
  const segments = repairWakeGap(
    sanitizeSegments(cycle.session.segments ?? []),
    cycle.wakeAtMs,
    cycle.id,
    cycle.unknownIntervals,
  );
  if (cycle.lifecycle === 'closed' && cycle.closedAtMs !== null && cycle.session.status === 'ended')
    return { ...cycle, session: endedSession(cycle, cycle.closedAtMs, segments) };
  // 数量没变也可能顺序/内容变了，这里统一返回新对象，保证调用方拿到干净数据
  return { ...cycle, session: { ...cycle.session, segments } };
}

/**
 * 已有记录里最后一个被占用到的时间点：周期起床、关闭时刻，以及每个段的结束
 * （开放段用起点）。新的入睡时刻必须严格晚于它，否则会把已记录的清醒时段
 * 包进睡眠，或把开放段压成零长度。给出活动周期 ID 时只看该周期；没有记录时
 * 返回 null。
 */
export function latestRecordedBoundary(
  cycles: readonly Cycle[],
  activeCycleId?: string | null,
): number | null {
  let latest: number | null = null;
  const consider = (ms: number | null | undefined) => {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return;
    latest = latest === null ? ms : Math.max(latest, ms);
  };
  // 有活动周期时只看它：历史周期在正常数据里都更早；只看活动周期可避免
  // 合成/异常数据里“更晚的已关闭历史周期”把新入睡时刻推到未来。
  const active = activeCycleId ? cycles.find((c) => c.id === activeCycleId) : undefined;
  for (const cycle of active ? [active] : cycles) {
    consider(cycle.wakeAtMs);
    consider(cycle.closedAtMs);
    for (const segment of cycle.session?.segments ?? []) {
      consider(segment.startAtMs);
      if (segment.endAtMs > 0) consider(segment.endAtMs);
    }
  }
  return latest;
}

/** A later restart can belong to time cut away by the newly recorded night. */
export function endedSession(c: Cycle, close: number, segments: Segment[]): TimerSession | null {
  if (!c.session) return null;
  const original = c.session.startedAtMs;
  const startedAtMs =
    original >= c.wakeAtMs && original <= close
      ? original
      : (segments.find((s) => s.startAtMs >= c.wakeAtMs && s.startAtMs < close)?.startAtMs ??
        c.wakeAtMs);
  return { ...c.session, status: 'ended', startedAtMs, segments };
}

/** 新周期开始时封口旧周期，且只给最后的未分类开放尾段标记睡前时间。 */
export function closeForNextSleep(c: Cycle, sleepAtMs: number, nowMs: number): Cycle {
  if (c.closedAtMs !== null || c.wakeAtMs >= sleepAtMs) return c;
  const source = c.session?.segments ?? [];
  const openTailId = source
    .filter((s) => s.endAtMs === 0)
    .sort((a, b) => b.startAtMs - a.startAtMs)[0]?.id;
  const segs = source.map((s) => {
    if (s.endAtMs !== 0) return { ...s };
    const unknownStart =
      c.unknownIntervals
        ?.filter((u) => u.startAtMs >= s.startAtMs && u.startAtMs < sleepAtMs)
        .reduce((min, u) => Math.min(min, u.startAtMs), sleepAtMs) ?? sleepAtMs;
    const endAtMs = Math.max(s.startAtMs, unknownStart);
    const bedtime =
      s.id === openTailId && categoryOf(s) === 'unclassified' && endAtMs > s.startAtMs;
    return { ...s, endAtMs, category: bedtime ? PRE_SLEEP_CATEGORY : s.category };
  });
  return {
    ...c,
    closedAtMs: sleepAtMs,
    ...(c.lifecycle ? { lifecycle: 'closed' as const } : {}),
    ...(c.unknownIntervals
      ? {
          unknownIntervals: c.unknownIntervals
            .map((u) => ({ ...u, endAtMs: Math.min(u.endAtMs ?? sleepAtMs, sleepAtMs) }))
            .filter((u) => u.endAtMs > u.startAtMs),
        }
      : {}),
    session: endedSession(c, sleepAtMs, segs),
    updatedAtMs: nowMs,
  };
}
