import { describe, expect, it } from 'vitest';
import {
  defaultData,
  projectMirror,
  validateMirror,
  serializeMirror,
  cycleContent,
  readRestoreBackup,
} from '../../src/application/index';
import { cycle, segment, T, H } from '../fixtures';

function example() {
  const data = defaultData();
  data.settings.quickNotes = ['private preference'];
  const entry = cycle([segment('a', T, 0, 'work', 'persisted note')]);
  entry.closedAtMs = null;
  entry.lifecycle = 'active';
  entry.screenshotPath = '/local/path/photo.png';
  entry.sleepMetrics.score = 85;
  entry.session!.segments[0].origin = 'explicit';
  entry.session!.segments[0].confirmation = 'confirmed';
  data.cycles = [entry];
  data.unknownIntervals = [
    {
      id: 'u',
      cycleId: null,
      startAtMs: T - 10 * H,
      endAtMs: T - 8 * H,
      reason: 'missed-recording',
    },
  ];
  data.dayResolutions = [{ dateKey: '2026-11-04', disposition: 'unknown' }];
  return data;
}

describe('network business mirror', () => {
  it('projects only authorized business fields and retains attribution and open facts', () => {
    const data = example();
    Object.assign(data.cycles[0].session!.segments[0], { startMonoMs: 123 });
    const mirror = projectMirror(data);
    expect(mirror).toEqual({
      schemaVersion: 4,
      categories: data.settings.categories,
      cycles: [
        {
          ...data.cycles[0],
          screenshotPath: null,
          session: {
            ...data.cycles[0].session!,
            segments: [
              {
                ...segment('a', T, 0, 'work', 'persisted note'),
                origin: 'explicit',
                confirmation: 'confirmed',
              },
            ],
          },
        },
      ],
      unknownIntervals: data.unknownIntervals,
      dayResolutions: data.dayResolutions,
    });
    expect(data.cycles[0].screenshotPath).toBe('/local/path/photo.png');
    expect(validateMirror(JSON.parse(JSON.stringify(mirror)))).toEqual(mirror);
  });
  it('compares business content independent of refresh timestamp but detects note edits', () => {
    const original = projectMirror(example()).cycles[0];
    const refreshed = { ...original, updatedAtMs: T + H };
    expect(cycleContent(refreshed)).toBe(cycleContent(original));
    refreshed.sleepMetrics = { ...refreshed.sleepMetrics, note: 'changed' };
    expect(cycleContent(refreshed)).not.toBe(cycleContent(original));
  });
  it('exports schema4 history consumable by existing restore parser without device settings', () => {
    const mirror = projectMirror(example());
    const download = JSON.parse(serializeMirror(mirror, T + H));
    expect(download).toMatchObject({
      schemaVersion: 4,
      exportScope: 'history',
      statisticsVersion: 2,
      analysisTimeZone: 'Asia/Shanghai',
      unknownIntervals: mirror.unknownIntervals,
      dayResolutions: mirror.dayResolutions,
    });
    expect(Object.keys(download.settings)).toEqual(['categories']);
    expect(download.timerState).toBeUndefined();
    expect(download.cycleSummaries[0].cycleId).toBe('c');
    const restored = readRestoreBackup(download, () => T + H);
    expect(restored.complete).not.toBe(true);
    expect(restored.cycles[0].sleepMetrics.score).toBe(85);
    expect(restored.cycles[0].session!.segments[0].confirmation).toBe('confirmed');
  });
  it('rejects malformed or non-business payloads rather than silently repairing them', () => {
    const mirror = projectMirror(example());
    expect(() => validateMirror({ ...mirror, timerState: {} })).toThrow();
    expect(() =>
      validateMirror({
        ...mirror,
        categories: mirror.categories.map((c) =>
          c.id === 'work' ? { ...c, parentId: 'sleep' } : c,
        ),
      }),
    ).toThrow();
    expect(() =>
      validateMirror({
        ...mirror,
        cycles: [
          {
            ...mirror.cycles[0],
            session: {
              ...mirror.cycles[0].session!,
              segments: [{ ...mirror.cycles[0].session!.segments[0], seq: 7 }],
            },
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      validateMirror({ ...mirror, cycles: [mirror.cycles[0], mirror.cycles[0]] }),
    ).toThrow();
    expect(() =>
      validateMirror({ ...mirror, cycles: [{ ...mirror.cycles[0], screenshotPath: 'local.png' }] }),
    ).toThrow();
    expect(() =>
      validateMirror({
        ...mirror,
        cycles: [{ ...mirror.cycles[0], sleepMetrics: { score: 'invalid' } }],
      }),
    ).toThrow();
    expect(() =>
      validateMirror({
        ...mirror,
        unknownIntervals: [{ ...mirror.unknownIntervals[0], cycleId: 'c' }],
      }),
    ).toThrow();
  });
});
