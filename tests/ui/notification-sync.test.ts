// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { subscribeLiveChanges } from '../../src/app/runtime';

const lifecycle = vi.hoisted(() => ({
  callbacks: [] as Array<(event: { isActive: boolean }) => void>,
  remove: vi.fn(),
}));
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (_name: string, callback: (event: { isActive: boolean }) => void) => {
      lifecycle.callbacks.push(callback);
      return { remove: lifecycle.remove };
    },
  },
}));
vi.mock('../../src/infrastructure/wakeTimer', () => ({
  timerPort: { isNativePlatform: true },
  devicePort: {},
}));

it('detaches the prior window before async Capacitor removal completes', async () => {
  const old = vi.fn();
  const current = vi.fn();
  const detach = subscribeLiveChanges(old);
  detach();
  const close = subscribeLiveChanges(current);
  try {
    lifecycle.callbacks.forEach((receive) => receive({ isActive: false }));
    expect(current).not.toHaveBeenCalled();
    lifecycle.callbacks.forEach((receive) => receive({ isActive: true }));
    window.dispatchEvent(new Event('wakeTimerNotificationChanged'));
    expect(old).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledTimes(2);
  } finally {
    close();
  }
  window.dispatchEvent(new Event('wakeTimerNotificationChanged'));
  await Promise.resolve();
  expect(current).toHaveBeenCalledTimes(2);
  expect(lifecycle.remove).toHaveBeenCalledTimes(2);
});
