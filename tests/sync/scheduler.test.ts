import { afterEach, expect, it, vi } from 'vitest';
import { createSyncScheduler } from '../../src/sync/scheduler';

afterEach(() => vi.useRealTimers());
it('debounces business changes and retries failures only while foregrounded', async () => {
  vi.useFakeTimers();
  let attempts = 0;
  const scheduler = createSyncScheduler(async () => {
    attempts++;
    return attempts > 1;
  });
  scheduler.foreground(true);
  scheduler.changed();
  scheduler.changed();
  await vi.advanceTimersByTimeAsync(749);
  expect(attempts).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts).toBe(1);
  scheduler.foreground(false);
  await vi.advanceTimersByTimeAsync(60000);
  expect(attempts).toBe(1);
  scheduler.foreground(true);
  await vi.advanceTimersByTimeAsync(750);
  expect(attempts).toBe(2);
  await vi.advanceTimersByTimeAsync(60000);
  expect(attempts).toBe(2);
  scheduler.dispose();
});

it('recovers after a prolonged receiver outage on an unchanged connected network', async () => {
  vi.useFakeTimers();
  let attempts = 0;
  let reachable = false;
  const scheduler = createSyncScheduler(async () => {
    attempts++;
    if (!reachable) throw new Error('receiver unavailable');
    return true;
  });
  scheduler.foreground(true);
  await vi.advanceTimersByTimeAsync(52_750);
  expect(attempts).toBe(5);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(attempts).toBe(5);
  reachable = true;
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts).toBe(6);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(attempts).toBe(6);
  scheduler.dispose();
});
