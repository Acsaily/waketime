import {
  DAY_MS,
  sanitizeCycle,
  reconcileGlobalUnknown,
  validUnknownIntervals,
  type Cycle,
  type Segment,
  type DayResolution,
  type UnconfirmedInterval,
} from '../modules/time-tracking/index';
import {
  completeCategories,
  defaultCategories,
  isCategoryId,
  parseCategories,
  type CategoryDefinition,
} from '../modules/classification/index';

// schema 4 adds explicit unknown attribution; schema 1–3 remain readable.
export const SCHEMA_VERSION = 4;
export const APP_VERSION = '0.9.0';

export interface Settings {
  notificationsEnabled: boolean;
  quickNotes: string[];
  categories: CategoryDefinition[];
  /** 分段工具与计次的触感/音效；旧数据没有字段时默认开启。 */
  hapticsEnabled: boolean;
  soundEnabled: boolean;
}

export interface AppData {
  schemaVersion: number;
  appVersion: string;
  settings: Settings;
  cycles: Cycle[];
  /** Bounded activities without a known main sleep. Never a timer session. */
  activities?: Segment[];
  /** Intervals not assigned to any cycle; cycle-owned intervals live on Cycle. */
  unknownIntervals?: UnconfirmedInterval[];
  dayResolutions?: DayResolution[];
}

export function defaultData(): AppData {
  return {
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION,
    settings: {
      notificationsEnabled: true,
      quickNotes: ['工作', '吃饭', '休息', '刷手机'],
      categories: defaultCategories(),
      hapticsEnabled: true,
      soundEnabled: true,
    },
    cycles: [],
  };
}

function normalize(raw: unknown, now: () => number): AppData {
  const d = defaultData();
  const parsed = raw as Partial<AppData>;
  const settings = parsed.settings;
  const cycles = (validateCycles(parsed.cycles, now) ?? []).map((cycle) => {
    if (
      cycle.closedAtMs !== null &&
      cycle.closedAtMs - cycle.wakeAtMs > DAY_MS &&
      !cycle.reviewBoundary
    ) {
      return { ...cycle, flags: [...new Set([...cycle.flags, 'legacy_long_cycle'])] };
    }
    return cycle;
  });
  const categories = completeCategories(
    settings?.categories ? parseCategories(settings.categories)! : defaultCategories(),
    [...cycles.flatMap((c) => c.session?.segments ?? []), ...(parsed.activities ?? [])],
  );
  return reconcileGlobalUnknown({
    ...d,
    ...(parsed.activities ? { activities: parsed.activities } : {}),
    ...(parsed.unknownIntervals ? { unknownIntervals: parsed.unknownIntervals } : {}),
    ...(parsed.dayResolutions ? { dayResolutions: parsed.dayResolutions } : {}),
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION,
    settings: {
      notificationsEnabled:
        typeof settings?.notificationsEnabled === 'boolean'
          ? settings.notificationsEnabled
          : d.settings.notificationsEnabled,
      quickNotes: Array.isArray(settings?.quickNotes)
        ? settings.quickNotes.filter((s): s is string => typeof s === 'string').slice(0, 8)
        : d.settings.quickNotes,
      categories,
      hapticsEnabled:
        typeof settings?.hapticsEnabled === 'boolean'
          ? settings.hapticsEnabled
          : d.settings.hapticsEnabled,
      soundEnabled:
        typeof settings?.soundEnabled === 'boolean'
          ? settings.soundEnabled
          : d.settings.soundEnabled,
    },
    cycles,
  });
}

export class DataCorruptError extends Error {
  tried: string[];

  constructor(message: string, tried: string[] = []) {
    super(message);
    this.tried = tried;
  }
}

export interface LoadResult {
  data: AppData;
  /** 非 null 表示主文件坏了，是从这个候选恢复的 */
  recoveredFrom: string | null;
}

/** 解析一份数据文本；结构不合法返回 null（恢复候选校验用，不抛错） */
export function parseDataText(
  text: string | null | undefined,
  now: () => number = Date.now,
): AppData | null {
  if (!text || typeof text !== 'string') return null;
  try {
    const raw = JSON.parse(text) as Partial<AppData>;
    if (!raw || typeof raw !== 'object') return null;
    if (![1, 2, 3, SCHEMA_VERSION].includes(raw.schemaVersion!)) return null;
    if (
      raw.unknownIntervals !== undefined &&
      (!validUnknownIntervals(raw.unknownIntervals) ||
        raw.unknownIntervals.some((u) => u.cycleId !== null))
    )
      return null;
    if (
      raw.dayResolutions !== undefined &&
      (!Array.isArray(raw.dayResolutions) ||
        raw.dayResolutions.some(
          (r) =>
            !r ||
            !/^\d{4}-\d{2}-\d{2}$/.test(r.dateKey) ||
            !['deferred', 'unknown'].includes(r.disposition),
        ))
    )
      return null;
    if (
      ((raw.schemaVersion ?? 0) >= 3 || raw.settings?.categories !== undefined) &&
      !parseCategories(raw.settings?.categories)
    )
      return null;
    if (!Array.isArray(raw.cycles)) return null;
    if (raw.activities !== undefined) {
      if (!Array.isArray(raw.activities)) return null;
      const ids = new Set<string>();
      let end = 0;
      for (const s of raw.activities) {
        if (
          !s ||
          typeof s.id !== 'string' ||
          !s.id ||
          ids.has(s.id) ||
          s.backfilled !== true ||
          s.source !== 'app' ||
          s.origin !== 'explicit' ||
          s.confirmation !== 'confirmed' ||
          typeof s.note !== 'string' ||
          !isCategoryId(s.category) ||
          s.category === 'sleep' ||
          !Number.isSafeInteger(s.startAtMs) ||
          !Number.isSafeInteger(s.endAtMs) ||
          s.startAtMs < end ||
          s.endAtMs <= s.startAtMs ||
          raw.cycles.some(
            (c) => c.sleepAtMs < s.endAtMs && (c.closedAtMs ?? Infinity) > s.startAtMs,
          )
        )
          return null;
        end = s.endAtMs;
        ids.add(s.id);
      }
    }
    // 空记录是合法的新用户状态；非空但结构损坏才拒绝，走恢复路径。
    if (raw.cycles.length > 0 && !validateCycles(raw.cycles, now)) return null;
    return normalize(raw, now);
  } catch {
    return null;
  }
}

/** 从候选里挑第一个可用且有内容的（纯函数，便于单测） */
export function pickRecoveredData(
  candidates: Array<{ name: string; text: string | null }>,
  now: () => number = Date.now,
): { name: string; data: AppData } | null {
  for (const candidate of candidates) {
    const data = parseDataText(candidate.text, now);
    if (data && (data.cycles.length > 0 || data.activities?.length))
      return { name: candidate.name, data };
  }
  return null;
}

/** 主文件来自未来版本时，不能回退旧备份后再覆盖它。 */
export function rejectFutureSchema(text: string | null): void {
  if (!text) return;
  try {
    const raw = JSON.parse(text);
    if (raw && typeof raw.schemaVersion === 'number' && raw.schemaVersion > SCHEMA_VERSION) {
      throw new DataCorruptError(
        '数据来自更新版本，已停止保存；请使用对应版本的 App，不要降级覆盖',
        ['waketime/data.json'],
      );
    }
  } catch (e) {
    if (e instanceof DataCorruptError) throw e;
  }
}

/** 校验从备份文件里读出来的 cycles（结构、类型、时间不变式） */
export function validateCycles(input: unknown, now: () => number = Date.now): Cycle[] | null {
  if (!Array.isArray(input)) return null;
  const out: Cycle[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return null;
    const c = raw as Partial<Cycle>;
    if (typeof c.id !== 'string' || !c.id) return null;
    if (!Number.isFinite(c.sleepAtMs) || !Number.isFinite(c.wakeAtMs)) return null;
    if ((c.wakeAtMs as number) <= (c.sleepAtMs as number)) return null;
    if (out.some((existing) => existing.id === c.id)) return null;
    if (
      c.closedAtMs != null &&
      (!Number.isFinite(c.closedAtMs) || c.closedAtMs < (c.wakeAtMs as number))
    )
      return null;
    if (
      c.unknownIntervals !== undefined &&
      (!validUnknownIntervals(c.unknownIntervals) ||
        c.unknownIntervals.some((u) => u.cycleId !== c.id))
    )
      return null;
    if (c.lifecycle !== undefined && !['active', 'closed', 'needs-review'].includes(c.lifecycle))
      return null;
    if (
      c.reviewBoundary !== undefined &&
      (!c.reviewBoundary ||
        !Number.isSafeInteger(c.reviewBoundary.limitAtMs) ||
        (c.reviewBoundary.blockedAtMs !== undefined &&
          !Number.isSafeInteger(c.reviewBoundary.blockedAtMs)) ||
        !Array.isArray(c.reviewBoundary.confirmations) ||
        c.reviewBoundary.confirmations.some(
          (r) =>
            !r ||
            !Number.isSafeInteger(r.startAtMs) ||
            !Number.isSafeInteger(r.endAtMs) ||
            !Number.isSafeInteger(r.resumeAtMs) ||
            r.endAtMs <= r.startAtMs ||
            r.resumeAtMs < r.endAtMs,
        ))
    )
      return null;
    if (c.detachedIntent !== undefined) {
      const s = c.detachedIntent;
      if (
        !s ||
        typeof s.id !== 'string' ||
        !s.id ||
        s.endAtMs !== 0 ||
        !Number.isSafeInteger(s.startAtMs) ||
        typeof s.note !== 'string' ||
        !isCategoryId(s.category) ||
        !['app', 'notification'].includes(s.source) ||
        c.session?.segments.some((a) => a.id === s.id)
      )
        return null;
    }
    if (c.session != null) {
      if (!Array.isArray(c.session.segments) || !['running', 'ended'].includes(c.session.status))
        return null;
      if (
        c.lifecycle !== undefined ||
        c.unknownIntervals !== undefined ||
        c.reviewBoundary !== undefined
      ) {
        const ids = new Set<string>();
        for (const s of c.session.segments) {
          if (!s || !s.id || ids.has(s.id) || (s.endAtMs !== 0 && s.endAtMs <= s.startAtMs))
            return null;
          ids.add(s.id);
        }
      }
      for (const s of c.session.segments) {
        if (
          !s ||
          typeof s.id !== 'string' ||
          !Number.isFinite(s.startAtMs) ||
          !Number.isFinite(s.endAtMs)
        )
          return null;
        if (
          s.backfilled !== undefined &&
          (typeof s.backfilled !== 'boolean' || (s.backfilled && !s.endAtMs))
        )
          return null;
        if (s.category !== undefined && !isCategoryId(s.category)) return null;
        if (
          s.origin !== undefined &&
          !['legacy', 'explicit', 'inferred', 'system-gap'].includes(s.origin)
        )
          return null;
        if (
          s.confirmation !== undefined &&
          !['legacy', 'confirmed', 'inferred'].includes(s.confirmation)
        )
          return null;
        if (s.splitFromId !== undefined && (typeof s.splitFromId !== 'string' || !s.splitFromId))
          return null;
      }
    }
    out.push(
      sanitizeCycle({
        id: c.id,
        ...(c.detachedIntent ? { detachedIntent: c.detachedIntent } : {}),
        ...(c.lifecycle ? { lifecycle: c.lifecycle } : {}),
        ...(c.unknownIntervals ? { unknownIntervals: c.unknownIntervals } : {}),
        ...(c.reviewBoundary ? { reviewBoundary: c.reviewBoundary } : {}),
        timeZone:
          typeof c.timeZone === 'string'
            ? c.timeZone
            : Intl.DateTimeFormat().resolvedOptions().timeZone,
        sleepAtMs: c.sleepAtMs as number,
        wakeAtMs: c.wakeAtMs as number,
        sleepDurationMs: Number.isFinite(c.sleepDurationMs)
          ? (c.sleepDurationMs as number)
          : (c.wakeAtMs as number) - (c.sleepAtMs as number),
        awakeBudgetMs: Number.isFinite(c.awakeBudgetMs)
          ? (c.awakeBudgetMs as number)
          : DAY_MS - ((c.wakeAtMs as number) - (c.sleepAtMs as number)),
        targetAtMs: Number.isFinite(c.targetAtMs)
          ? (c.targetAtMs as number)
          : (c.sleepAtMs as number) + DAY_MS,
        sleepMetrics: c.sleepMetrics ?? { score: null, reportedTotalMs: null, note: null },
        screenshotPath: c.screenshotPath ?? null,
        source: c.source ?? 'manual',
        session: c.session ?? null,
        closedAtMs: c.closedAtMs ?? null,
        flags: Array.isArray(c.flags) ? c.flags : [],
        createdAtMs: Number.isFinite(c.createdAtMs) ? (c.createdAtMs as number) : now(),
        updatedAtMs: Number.isFinite(c.updatedAtMs) ? (c.updatedAtMs as number) : now(),
      }),
    );
  }
  return out;
}
