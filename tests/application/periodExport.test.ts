import { describe, expect, it } from 'vitest';
import {
  buildDayTxt,
  buildPdfBlocks,
  buildBackupJson,
  periodRange,
  previewPeriod,
  defaultData,
} from '../../src/application/index';
import { buildPeriodExport } from '../../src/application/periodExport';
import { cycle, H } from '../fixtures';
import type { Cycle } from '../../src/modules/time-tracking/index';

const local = (day: number, hour = 8) => new Date(2026, 10, day, hour).getTime();
function record(day: number, id: string, hour = 8, open = false): Cycle {
  const wake = local(day, hour);
  return {
    ...cycle([], id),
    sleepAtMs: wake - 8 * H,
    wakeAtMs: wake,
    closedAtMs: open ? null : wake + 16 * H,
  };
}

describe('period export selection', () => {
  it('exports independent facts, known coverage and source metadata with one fixed as-of', () => {
    const c = record(9, 'open', 8, true);
    const now = local(9, 12);
    const settings = defaultData().settings;
    c.unknownIntervals = [
      {
        id: 'gap',
        startAtMs: c.wakeAtMs + H,
        endAtMs: c.wakeAtMs + 3 * H,
        reason: 'migration-gap',
        cycleId: c.id,
      },
    ];
    const range = { startDate: '2026-11-09', endDate: '2026-11-09' };
    const p = previewPeriod([c], range, now);
    expect(p).toMatchObject({ unknownMs: 2 * H, completeness: 10 / 12, sleepSamples: 0 });
    const raw = JSON.parse(
      (buildPeriodExport('json', [c], settings, range, now) as { text: string }).text,
    );
    expect(raw.cycleSummaries[0]).toMatchObject({
      completeness: 10 / 12,
      knownMs: 10 * H,
      mainSleepSource: 'manual',
      attribution: { inferredMs: 2 * H },
    });
    expect(raw.trendSummary).toMatchObject({
      sleepSamples: 0,
      mainSleepSamples: 1,
      timeSamples: 1,
    });
    expect(buildDayTxt(c, [c], settings.categories, () => now)).toContain('归属完整度');
    expect(
      buildPdfBlocks(c, [c], settings.categories, () => now).some((b) =>
        b.text?.includes('归属完整度'),
      ),
    ).toBe(true);
    let calls = 0;
    expect(JSON.parse(buildBackupJson([c], settings, () => now + calls++)).exportedAtMs).toBe(now);
    expect(calls).toBe(1);
  });
  it('has a reportable missing date after records started, but not a future-only range', () => {
    const records = [record(9, 'first')];
    const missing = previewPeriod(
      records,
      { startDate: '2026-11-10', endDate: '2026-11-10' },
      local(12),
    );
    expect(missing.cycles).toEqual([]);
    expect(missing.hasInformation).toBe(true);
    expect(missing.dailyCoverage[0].status).toBe('missing');
    const report = buildPeriodExport(
      'json',
      records,
      defaultData().settings,
      { startDate: '2026-11-10', endDate: '2026-11-10' },
      local(12),
    );
    expect(JSON.parse((report as { text: string }).text)).toMatchObject({
      cycles: [],
      exportScope: 'range',
      dailyCoverage: [{ status: 'missing' }],
      trendSummary: { avgSleepMs: null, sleepSamples: 0 },
    });
    const futureRange = { startDate: '2026-11-13', endDate: '2026-11-13' };
    expect(
      previewPeriod([...records, record(13, 'future')], futureRange, local(12), {
        dayResolutions: [{ dateKey: '2026-11-13', disposition: 'deferred' }],
      }).hasInformation,
    ).toBe(false);
    expect(
      previewPeriod(records, { startDate: '2026-11-13', endDate: '2026-11-13' }, local(12))
        .hasInformation,
    ).toBe(false);
  });
  it('includes both wake dates, same-day cycles and complete overnight intervals', () => {
    const now = local(12, 12);
    const records = [
      record(13, 'outside'),
      record(12, 'open', 8, true),
      record(9, 'suffix-2', 10),
      record(8, 'outside-start'),
      record(9, 'unrelated-id'),
    ];
    const preview = previewPeriod(records, { startDate: '2026-11-09', endDate: '2026-11-12' }, now);
    expect(preview.cycles.map((c) => c.id)).toEqual(['unrelated-id', 'suffix-2', 'open']);
    expect(preview.recordedDays).toBe(2);
    expect(preview.openCycles).toBe(1);
    expect(preview.totalSleepMs).toBe(24 * H);
    expect(preview.awakeMs).toBe(36 * H);
  });
  it('rejects missing, impossible and reversed dates, but allows empty valid ranges', () => {
    for (const startDate of ['', '2026-02-30', '2026-13-01', '2026-1-1', '2026-12-01']) {
      expect(() => previewPeriod([], { startDate, endDate: '2026-11-12' }, local(12))).toThrow();
    }
    expect(
      previewPeriod([], { startDate: '2026-11-12', endDate: '2026-11-12' }, local(12)).cycles,
    ).toEqual([]);
  });
  it('includes both sides of a month boundary without including surrounding wake dates', () => {
    const records = [
      record(-1, 'oct-30'),
      record(0, 'oct-31'),
      record(1, 'nov-1'),
      record(2, 'nov-2'),
    ];
    expect(
      previewPeriod(
        records,
        { startDate: '2026-10-31', endDate: '2026-11-01' },
        local(3),
      ).cycles.map((c) => c.id),
    ).toEqual(['oct-31', 'nov-1']);
  });
  it('uses local calendar boundaries for shortcuts including rollover and leap February', () => {
    const n = new Date(2024, 2, 1, 10).getTime();
    expect(periodRange('this-week', n)).toEqual({ startDate: '2024-02-26', endDate: '2024-03-03' });
    expect(periodRange('last-week', n)).toEqual({ startDate: '2024-02-19', endDate: '2024-02-25' });
    expect(periodRange('this-month', n)).toEqual({
      startDate: '2024-03-01',
      endDate: '2024-03-31',
    });
    expect(periodRange('last-month', n)).toEqual({
      startDate: '2024-02-01',
      endDate: '2024-02-29',
    });
    expect(periodRange('last-7-days', n)).toEqual({
      startDate: '2024-02-24',
      endDate: '2024-03-01',
    });
  });
});
