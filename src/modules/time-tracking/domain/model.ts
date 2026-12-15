import type { CategoryId } from '../../classification/index';

export interface UnconfirmedInterval {
  id: string;
  startAtMs: number;
  endAtMs: number | null;
  reason: 'missed-recording' | 'migration-gap' | 'clock-uncertain';
  cycleId: string | null;
}

export interface ReviewBoundary {
  limitAtMs: number;
  blockedAtMs?: number;
  blockedDuringNap?: boolean;
  confirmations: { startAtMs: number; endAtMs: number; resumeAtMs: number }[];
}

export interface DayResolution {
  dateKey: string;
  disposition: 'deferred' | 'unknown';
}

export interface Segment {
  /** Only user-entered, bounded activity can be returned to unknown. */
  backfilled?: boolean;
  origin?: 'legacy' | 'explicit' | 'inferred' | 'system-gap';
  confirmation?: 'legacy' | 'confirmed' | 'inferred';
  /** 旧备份缺省时按未分类读取，不根据备注猜测。 */
  category?: CategoryId;
  id: string;
  seq: number;
  startAtMs: number;
  /** 0 = 这一段还没结束 */
  endAtMs: number;
  note: string;
  /** 手动拆分的最初来源段，保留 source 原有的 app/notification 语义。 */
  splitFromId?: string;
  source: 'app' | 'notification';
}

export interface TimerSession {
  id: string;
  status: 'running' | 'ended';
  startedAtMs: number;
  segments: Segment[];
}

export interface SleepMetrics {
  score: number | null;
  reportedTotalMs: number | null;
  note: string | null;
}

export interface Cycle {
  /** Detached running segment with zero observed duration; never contributes time. */
  detachedIntent?: Segment;
  /** Missing in legacy records; closedAtMs continues to denote a factual boundary. */
  lifecycle?: 'active' | 'needs-review' | 'closed';
  unknownIntervals?: UnconfirmedInterval[];
  reviewBoundary?: ReviewBoundary;
  id: string;
  timeZone: string;
  sleepAtMs: number;
  wakeAtMs: number;
  sleepDurationMs: number;
  awakeBudgetMs: number;
  targetAtMs: number;
  sleepMetrics: SleepMetrics;
  screenshotPath: string | null;
  source: 'manual' | 'ocr' | 'backfill';
  session: TimerSession | null;
  closedAtMs: number | null;
  flags: string[];
  createdAtMs: number;
  updatedAtMs: number;
}
