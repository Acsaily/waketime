import { buildBackupJson, networkAnalysisTimeZone } from './exportFormat';
import { defaultData, validateCycles, type AppData } from './recordCodec';
import {
  parseCategories,
  isCategoryId,
  type CategoryDefinition,
} from '../modules/classification/index';
import {
  validUnknownIntervals,
  type Cycle,
  type DayResolution,
  type UnconfirmedInterval,
} from '../modules/time-tracking/index';

/** Portable business records; no device preferences, screenshots or native state. */
export interface Mirror {
  schemaVersion: 4;
  categories: CategoryDefinition[];
  cycles: Cycle[];
  unknownIntervals: UnconfirmedInterval[];
  dayResolutions: DayResolution[];
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

export function cycleContent(cycle: Cycle): string {
  return canonicalJson({ ...cycle, updatedAtMs: undefined });
}

// Explicit allowlists also protect against extra runtime fields in older native payloads.
function interval(u: UnconfirmedInterval): UnconfirmedInterval {
  return {
    id: u.id,
    cycleId: u.cycleId,
    startAtMs: u.startAtMs,
    endAtMs: u.endAtMs,
    reason: u.reason,
  };
}
function portableCycle(c: Cycle): Cycle {
  return {
    id: c.id,
    timeZone: c.timeZone,
    sleepAtMs: c.sleepAtMs,
    wakeAtMs: c.wakeAtMs,
    sleepDurationMs: c.sleepDurationMs,
    awakeBudgetMs: c.awakeBudgetMs,
    targetAtMs: c.targetAtMs,
    sleepMetrics: {
      score: c.sleepMetrics.score,
      reportedTotalMs: c.sleepMetrics.reportedTotalMs,
      note: c.sleepMetrics.note,
    },
    screenshotPath: null,
    source: c.source,
    session:
      c.session === null
        ? null
        : {
            id: c.session.id,
            status: c.session.status,
            startedAtMs: c.session.startedAtMs,
            segments: c.session.segments.map((s) => ({
              id: s.id,
              seq: s.seq,
              startAtMs: s.startAtMs,
              endAtMs: s.endAtMs,
              note: s.note,
              source: s.source,
              ...(s.category !== undefined ? { category: s.category } : {}),
              ...(s.origin !== undefined ? { origin: s.origin } : {}),
              ...(s.confirmation !== undefined ? { confirmation: s.confirmation } : {}),
              ...(s.splitFromId !== undefined ? { splitFromId: s.splitFromId } : {}),
            })),
          },
    closedAtMs: c.closedAtMs,
    flags: [...c.flags],
    createdAtMs: c.createdAtMs,
    updatedAtMs: c.updatedAtMs,
    ...(c.lifecycle !== undefined ? { lifecycle: c.lifecycle } : {}),
    ...(c.unknownIntervals !== undefined
      ? { unknownIntervals: c.unknownIntervals.map(interval) }
      : {}),
    ...(c.reviewBoundary !== undefined
      ? {
          reviewBoundary: {
            limitAtMs: c.reviewBoundary.limitAtMs,
            ...(c.reviewBoundary.blockedAtMs !== undefined
              ? { blockedAtMs: c.reviewBoundary.blockedAtMs }
              : {}),
            ...(c.reviewBoundary.blockedDuringNap !== undefined
              ? { blockedDuringNap: c.reviewBoundary.blockedDuringNap }
              : {}),
            confirmations: c.reviewBoundary.confirmations.map((r) => ({
              startAtMs: r.startAtMs,
              endAtMs: r.endAtMs,
              resumeAtMs: r.resumeAtMs,
            })),
          },
        }
      : {}),
  };
}
function portableCategory(c: CategoryDefinition): CategoryDefinition {
  return {
    id: c.id,
    name: c.name,
    archived: c.archived,
    ...(c.color !== undefined ? { color: c.color } : {}),
    ...(c.parentId !== undefined ? { parentId: c.parentId } : {}),
  };
}
export function projectMirror(data: AppData): Mirror {
  return {
    schemaVersion: 4,
    categories: data.settings.categories.map(portableCategory),
    cycles: data.cycles.map(portableCycle),
    unknownIntervals: (data.unknownIntervals ?? []).map(interval),
    dayResolutions: (data.dayResolutions ?? []).map((r) => ({
      dateKey: r.dateKey,
      disposition: r.disposition,
    })),
  };
}

const nullableNumber = (n: unknown) => n === null || (typeof n === 'number' && Number.isFinite(n));
const text = (s: unknown) => typeof s === 'string';

/** Validate the complete assembled mirror before a receiver transaction commits. Never repair wire data. */
export function validateMirror(input: unknown): Mirror {
  const fail = () => {
    throw new Error('Invalid business mirror');
  };
  try {
    if (!input || typeof input !== 'object') return fail();
    const m = input as Mirror;
    if (
      m.schemaVersion !== 4 ||
      !Array.isArray(m.cycles) ||
      !Array.isArray(m.categories) ||
      !validUnknownIntervals(m.unknownIntervals) ||
      m.unknownIntervals.some((u) => u.cycleId !== null) ||
      !Array.isArray(m.dayResolutions) ||
      m.dayResolutions.some(
        (r) =>
          !r ||
          !/^\d{4}-\d{2}-\d{2}$/.test(r.dateKey) ||
          !['unknown', 'deferred'].includes(r.disposition),
      )
    )
      return fail();
    const parsedCategories = parseCategories(m.categories);
    const parsedCycles = validateCycles(m.cycles);
    if (!parsedCategories || !parsedCycles) return fail();
    // The file decoder intentionally repairs legacy inputs. Network snapshots
    // come from the normalized store and must already preserve those facts.
    if (
      canonicalJson(parsedCategories) !== canonicalJson(m.categories) ||
      canonicalJson(parsedCycles.map(portableCycle)) !== canonicalJson(m.cycles)
    )
      return fail();
    const ids = new Set(m.categories.map((c) => c.id));
    if (!['unclassified', 'sleep', 'pre-sleep'].every((id) => ids.has(id))) return fail();
    for (const c of m.categories) {
      if (c.color !== undefined && !/^#[\da-fA-F]{6}$/.test(c.color)) return fail();
      if (c.parentId && (!ids.has(c.parentId) || c.parentId === c.id)) return fail();
    }
    for (const c of m.cycles) {
      if (
        !text(c.timeZone) ||
        !['manual', 'ocr', 'backfill'].includes(c.source) ||
        c.screenshotPath !== null ||
        ![
          c.sleepAtMs,
          c.wakeAtMs,
          c.sleepDurationMs,
          c.awakeBudgetMs,
          c.targetAtMs,
          c.createdAtMs,
          c.updatedAtMs,
        ].every(Number.isFinite) ||
        !nullableNumber(c.closedAtMs) ||
        !c.sleepMetrics ||
        !nullableNumber(c.sleepMetrics.score) ||
        !nullableNumber(c.sleepMetrics.reportedTotalMs) ||
        (c.sleepMetrics.note !== null && !text(c.sleepMetrics.note)) ||
        !Array.isArray(c.flags) ||
        !c.flags.every(text)
      )
        return fail();
      if (
        c.reviewBoundary?.blockedDuringNap !== undefined &&
        typeof c.reviewBoundary.blockedDuringNap !== 'boolean'
      )
        return fail();
      if (c.session !== null) {
        if (!c.session || !text(c.session.id) || !Number.isFinite(c.session.startedAtMs))
          return fail();
        const segments = new Set<string>();
        for (const s of c.session.segments) {
          if (
            segments.has(s.id) ||
            !s.id ||
            !Number.isSafeInteger(s.seq) ||
            !text(s.note) ||
            !['app', 'notification'].includes(s.source) ||
            (s.endAtMs !== 0 && s.endAtMs <= s.startAtMs) ||
            (s.category !== undefined && (!isCategoryId(s.category) || !ids.has(s.category)))
          )
            return fail();
          segments.add(s.id);
        }
      }
    }
    const portable = projectMirror({
      ...defaultData(),
      settings: { ...defaultData().settings, categories: m.categories },
      cycles: m.cycles,
      unknownIntervals: m.unknownIntervals,
      dayResolutions: m.dayResolutions,
    });
    if (canonicalJson(portable) !== canonicalJson(m)) return fail();
    return portable;
  } catch {
    return fail();
  }
}

/** Complete business history, not a native-state restoration backup. */
export function serializeMirror(mirror: Mirror, at: number): string {
  const validated = validateMirror(mirror);
  const settings = { ...defaultData().settings, categories: validated.categories };
  const analysisTimeZone = networkAnalysisTimeZone(validated.cycles);
  const payload = JSON.parse(
    buildBackupJson(validated.cycles, settings, () => at, 'history', validated, analysisTimeZone),
  );
  return JSON.stringify(
    {
      ...payload,
      analysisTimeZone,
      settings: { categories: validated.categories },
      unknownIntervals: validated.unknownIntervals,
      dayResolutions: validated.dayResolutions,
    },
    null,
    2,
  );
}
