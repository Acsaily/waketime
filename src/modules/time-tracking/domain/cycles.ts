import { PRE_SLEEP_CATEGORY } from '../../classification/index';
import type { Cycle, Segment } from './model';
import { categoryOf, repairWakeGap, sanitizeSegments } from './segments';

/** 旧数据自愈：把一天里所有段洗干净 */
export function sanitizeCycle(cycle: Cycle): Cycle {
  if (!cycle.session) return cycle;
  const segments = repairWakeGap(
    sanitizeSegments(cycle.session.segments ?? []),
    cycle.wakeAtMs,
    cycle.id,
  );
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

function clipSegment(segment: Segment, closedAtMs: number): Segment[] {
  const endAtMs = Math.min(segment.endAtMs || closedAtMs, closedAtMs);
  if (segment.startAtMs >= endAtMs) return [];
  return [segment.endAtMs === endAtMs ? segment : { ...segment, endAtMs }];
}

export function sealCycle(cycle: Cycle, closedAtMs: number, nowMs: number, bedtime = false): Cycle {
  if (!Number.isFinite(closedAtMs) || closedAtMs < cycle.wakeAtMs)
    throw new Error('结束时间不能早于起床时间');
  const source = cycle.session?.segments ?? [];
  const tail = bedtime
    ? source
        .filter((segment) => !segment.endAtMs && segment.startAtMs < closedAtMs)
        .sort((first, second) => second.startAtMs - first.startAtMs)[0]
    : undefined;
  const segments = source.flatMap((segment) => {
    const tagged =
      segment === tail && categoryOf(segment) === 'unclassified'
        ? { ...segment, category: PRE_SLEEP_CATEGORY }
        : segment;
    return clipSegment(tagged, closedAtMs);
  });
  return {
    ...cycle,
    closedAtMs,
    session: cycle.session ? { ...cycle.session, status: 'ended', segments } : null,
    updatedAtMs: nowMs,
  };
}

export function closeForNextSleep(cycle: Cycle, sleepAtMs: number, nowMs: number): Cycle {
  if (cycle.closedAtMs !== null || cycle.wakeAtMs >= sleepAtMs) return cycle;
  return sealCycle(cycle, sleepAtMs, nowMs, true);
}

export function findOverrunSegments(cycles: Cycle[]) {
  return cycles.flatMap(({ id, wakeAtMs, closedAtMs, session }) => {
    if (closedAtMs === null || !session) return [];
    return session.segments
      .filter((segment) => segment.endAtMs > closedAtMs)
      .map((segment) => ({
        cycleId: id,
        wakeAtMs,
        closedAtMs,
        segment,
        overrunMs: segment.endAtMs - Math.max(segment.startAtMs, closedAtMs),
        repairedMs: Math.max(0, closedAtMs - segment.startAtMs),
      }));
  });
}

export function repairOverrunSegments(cycles: Cycle[], nowMs?: number): Cycle[] {
  return cycles.map((cycle) => {
    const { session, closedAtMs } = cycle;
    if (
      !session ||
      closedAtMs === null ||
      !session.segments.some((segment) => segment.endAtMs > closedAtMs)
    )
      return cycle;
    const segments = session.segments.flatMap((segment) =>
      segment.endAtMs > closedAtMs ? clipSegment(segment, closedAtMs) : [segment],
    );
    return { ...cycle, updatedAtMs: nowMs ?? cycle.updatedAtMs, session: { ...session, segments } };
  });
}
