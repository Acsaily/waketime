import { defaultCategories } from '../../src/modules/classification/index';
import { cycle, H, segment } from '../fixtures';

export const january = (day: number, hour = 0) => new Date(2024, 0, day, hour).getTime();

export function recordedDay(day: number, sleepHours: number, ...spans: [string, number][]) {
  const wake = january(day, 8);
  const sleep = wake - sleepHours * H;
  let cursor = wake;
  const segments = spans.map(([category, hours], index) => {
    const start = cursor;
    cursor += hours * H;
    return { ...segment(`${day}-${index}`, start, cursor, category), seq: index + 1 };
  });
  const record = cycle(segments, `cycle-${day}`);
  return {
    ...record,
    wakeAtMs: wake,
    sleepAtMs: sleep,
    sleepDurationMs: sleepHours * H,
    targetAtMs: sleep + 24 * H,
    awakeBudgetMs: (24 - sleepHours) * H,
    closedAtMs: cursor,
    createdAtMs: wake,
    updatedAtMs: cursor,
    session: { ...record.session!, id: `session-${day}`, startedAtMs: wake },
  };
}

export function boardWeek() {
  const categories = defaultCategories();
  categories.push(
    { id: 'study', name: '研读', archived: false, parentId: 'work' },
    { id: 'break', name: '茶歇', archived: false, parentId: 'work', valueTierId: 'leisure' },
    { id: 'games', name: '游戏', archived: false, valueTierId: 'leisure' },
  );
  const cycles = [
    recordedDay(-6, 8, ['work', 1], ['daily', 7]),
    recordedDay(0, 8, ['games', 4]),
    recordedDay(1, 8, ['study', 2], ['work', 2], ['sleep', 1], ['daily', 3]),
    recordedDay(6, 6, ['daily', 1], ['break', 2]),
  ];
  return { cycles, categories, now: january(7, 23) };
}
