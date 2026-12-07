import { describe, expect, it } from 'vitest';
import {
  latestRecordedBoundary,
  type Cycle,
  type Segment,
} from '../../src/modules/time-tracking/index';

const T = Date.UTC(2026, 10, 5, 16); // 2026-11-06 00:00 Asia/Shanghai
const H = 3_600_000;

function segment(id: string, startAtMs: number, endAtMs: number): Segment {
  return { id, seq: 1, startAtMs, endAtMs, note: '', source: 'app', category: 'work' };
}

function cycle(overrides: Partial<Cycle> = {}): Cycle {
  return {
    id: 'cycle',
    timeZone: 'Asia/Shanghai',
    sleepAtMs: T - 8 * H,
    wakeAtMs: T,
    sleepDurationMs: 8 * H,
    awakeBudgetMs: 16 * H,
    targetAtMs: T + 16 * H,
    sleepMetrics: { score: null, reportedTotalMs: null, note: null },
    screenshotPath: null,
    source: 'manual',
    session: {
      id: 'session',
      status: 'running',
      startedAtMs: T,
      segments: [segment('open', T, 0)],
    },
    closedAtMs: null,
    flags: [],
    createdAtMs: T,
    updatedAtMs: T,
    ...overrides,
  };
}

describe('latestRecordedBoundary', () => {
  it('没有记录时返回 null', () => {
    expect(latestRecordedBoundary([])).toBeNull();
  });

  it('取周期起床、关闭时刻和段边界的最大值', () => {
    const first = cycle({
      wakeAtMs: T,
      closedAtMs: T + 9 * H,
      session: {
        id: 's1',
        status: 'ended',
        startedAtMs: T,
        segments: [segment('a', T, T + 2 * H)],
      },
    });
    const second = cycle({
      id: 'second',
      wakeAtMs: T + 10 * H,
      closedAtMs: null,
      session: {
        id: 's2',
        status: 'running',
        startedAtMs: T + 10 * H,
        segments: [segment('closed', T + 10 * H, T + 11 * H), segment('open', T + 12 * H, 0)],
      },
    });
    expect(latestRecordedBoundary([first, second])).toBe(T + 12 * H);
  });

  it('给出活动周期时只看该周期，忽略更晚的异常历史关闭时刻', () => {
    const old = cycle({
      id: 'old',
      wakeAtMs: T,
      closedAtMs: T + 9 * H,
      session: {
        id: 'old-s',
        status: 'ended',
        startedAtMs: T,
        segments: [segment('a', T, T + 2 * H)],
      },
    });
    const active = cycle({
      id: 'active',
      wakeAtMs: T + 1 * H,
      closedAtMs: null,
      session: {
        id: 'active-s',
        status: 'running',
        startedAtMs: T + 1 * H,
        segments: [segment('open', T + 2 * H, 0)],
      },
    });
    expect(latestRecordedBoundary([old, active])).toBe(T + 9 * H);
    expect(latestRecordedBoundary([old, active], 'active')).toBe(T + 2 * H);
  });

  it('开放段用起点而非 0 作为边界', () => {
    const only = cycle({
      session: {
        id: 's',
        status: 'running',
        startedAtMs: T,
        segments: [segment('open', T + 3 * H, 0)],
      },
    });
    expect(latestRecordedBoundary([only])).toBe(T + 3 * H);
  });

  it('忽略非有限值，没有有效边界时返回 null', () => {
    const broken = cycle({
      wakeAtMs: Number.NaN,
      closedAtMs: null,
      session: { id: 's', status: 'ended', startedAtMs: T, segments: [] },
    });
    expect(latestRecordedBoundary([broken])).toBeNull();
  });
});
