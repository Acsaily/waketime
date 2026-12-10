import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { networkAnalysisTimeZone } from '../../src/application/exportFormat';
import { buildTrend } from '../../src/modules/analytics/index';
import type { Cycle, UnconfirmedInterval } from '../../src/modules/time-tracking/index';

// Run the same schema4 business export in cold Node processes. Vite's existing
// SSR loader resolves the project's extensionless TypeScript module imports.
const script = `
import { createServer } from 'vite';
const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null }, appType: 'custom' });
try {
  const { buildBackupJson, networkAnalysisTimeZone } = await vite.ssrLoadModule('/src/application/exportFormat.ts');
  const { defaultData } = await vite.ssrLoadModule('/src/application/recordCodec.ts');
  const at = Date.parse('2026-01-02T22:00:00Z');
  const wake = Date.parse('2026-01-01T16:30:00Z');
  const sleep = wake - 8 * 3600000;
  const cycle = { id: 'near-midnight', timeZone: 'Asia/Shanghai', sleepAtMs: sleep, wakeAtMs: wake,
    sleepDurationMs: 8*3600000, awakeBudgetMs: 16*3600000, targetAtMs: sleep + 86400000,
    sleepMetrics: { score: null, reportedTotalMs: null, note: null }, screenshotPath: null,
    source: 'manual', session: null, closedAtMs: wake + 16*3600000, flags: [], createdAtMs: wake, updatedAtMs: wake };
  const context = { dayResolutions: [{ dateKey: '2026-01-02', disposition: 'deferred' }],
    unknownIntervals: [] };
  const timezone = networkAnalysisTimeZone([cycle]);
  const explicit = JSON.parse(buildBackupJson([cycle], defaultData().settings, () => at, 'history', context, timezone));
  const ambient = JSON.parse(buildBackupJson([cycle], defaultData().settings, () => at, 'history', context));
  console.log(JSON.stringify({ explicit, ambient }));
} finally { await vite.close(); }
`;

describe('network history analysis timezone', () => {
  it('produces identical explicit exports in UTC and Asia/Shanghai processes, preserving ambient defaults', () => {
    function run(tz: string) {
      return JSON.parse(
        execFileSync(process.execPath, ['--input-type=module', '-e', script], {
          encoding: 'utf8',
          env: { ...process.env, TZ: tz },
        }),
      );
    }
    const utc = run('UTC');
    const shanghai = run('Asia/Shanghai');
    expect(utc.explicit).toEqual(shanghai.explicit);
    expect(utc.explicit.trend[0].wakeDate).toBe('2026-01-02');
    expect(utc.explicit.trend[0].metricEligibility.totalSleepMs).toBeNull();
    expect(utc.explicit.trendSummary.avgSleepMinutes).toBe(16 * 60 + 30);
    expect(utc.explicit.trendSummary.avgWakeMinutes).toBe(30);
    expect(utc.ambient.trend[0].wakeDate).toBe('2026-01-01');
    expect(utc.ambient.trend[0].metricEligibility.totalSleepMs).toBe(8 * 3600000);
    expect(shanghai.ambient).toEqual(shanghai.explicit);
  }, 30000);

  function cycle(id: string, timeZone: string, wakeAtMs: number): Cycle {
    const sleepAtMs = wakeAtMs - 8 * 3600000;
    return {
      id,
      timeZone,
      sleepAtMs,
      wakeAtMs,
      sleepDurationMs: 8 * 3600000,
      awakeBudgetMs: 16 * 3600000,
      targetAtMs: sleepAtMs + 86400000,
      sleepMetrics: { score: null, reportedTotalMs: null, note: null },
      screenshotPath: null,
      source: 'manual',
      session: null,
      closedAtMs: wakeAtMs + 2 * 3600000,
      flags: [],
      createdAtMs: wakeAtMs,
      updatedAtMs: wakeAtMs,
    };
  }

  it('selects latest wake timezone rather than array position, with deterministic UTC fallback', () => {
    const older = cycle('older', 'Asia/Shanghai', 1);
    const latest = cycle('latest', 'America/New_York', 2);
    expect(networkAnalysisTimeZone([latest, older])).toBe('America/New_York');
    expect(networkAnalysisTimeZone([older, latest])).toBe('America/New_York');
    expect(networkAnalysisTimeZone([])).toBe('UTC');
    expect(networkAnalysisTimeZone([older, { ...latest, timeZone: 'invalid' }])).toBe('UTC');
  });

  it('treats a DST-short wake day as its actual civil day with half-open unknown intervals', () => {
    // New York March 8, 2026 is a 23-hour day (05:00Z to next day 04:00Z).
    const wake = Date.parse('2026-03-08T13:00:00Z');
    const c = cycle('dst', 'America/New_York', wake);
    const dayStart = Date.parse('2026-03-08T05:00:00Z');
    const dayEnd = Date.parse('2026-03-09T04:00:00Z');
    const asOf = dayEnd + 2 * 3600000;
    const interval = (startAtMs: number, endAtMs: number): UnconfirmedInterval => ({
      id: 'unknown',
      cycleId: null,
      reason: 'missed-recording',
      startAtMs,
      endAtMs,
    });
    const sleep = (u: UnconfirmedInterval) =>
      buildTrend([c], asOf, { unknownIntervals: [u] }, c.timeZone)[0].metricEligibility
        ?.totalSleepMs;
    expect(sleep(interval(dayStart - 3600000, dayStart))).toBe(8 * 3600000);
    expect(sleep(interval(dayEnd, dayEnd + 3600000))).toBe(8 * 3600000);
    expect(sleep(interval(dayEnd - 1, dayEnd))).toBeNull();
  });
});
