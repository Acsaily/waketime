import { beforeEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  loadRecoveryReview: vi.fn<() => Promise<unknown>>(),
  markRecoveryReview: vi.fn<() => Promise<void>>(),
  clearRecoveryReview: vi.fn<() => Promise<void>>(),
}));
vi.mock('@capacitor/core', () => ({ registerPlugin: () => bridge }));
import { nativeRecoveryReview } from '../../src/sync/native';

beforeEach(() => vi.resetAllMocks());
it('fails closed if the recovery marker is unreadable or the bridge gives an invalid response', async () => {
  bridge.loadRecoveryReview.mockRejectedValueOnce(new Error('keystore read failed'));
  await expect(nativeRecoveryReview.load()).rejects.toThrow('keystore read failed');
  bridge.loadRecoveryReview.mockResolvedValueOnce({});
  await expect(nativeRecoveryReview.load()).rejects.toThrow('恢复核对状态无法安全读取');
  bridge.loadRecoveryReview.mockResolvedValueOnce({ required: true });
  await expect(nativeRecoveryReview.load()).resolves.toBe(true);
  bridge.loadRecoveryReview.mockResolvedValueOnce({ required: false });
  await expect(nativeRecoveryReview.load()).resolves.toBe(false);
});
it('never claims a durable marker transition when native persistence rejects', async () => {
  bridge.markRecoveryReview.mockRejectedValueOnce(new Error('disk error'));
  await expect(nativeRecoveryReview.mark()).rejects.toThrow('disk error');
  bridge.clearRecoveryReview.mockRejectedValueOnce(new Error('disk error'));
  await expect(nativeRecoveryReview.clear()).rejects.toThrow('disk error');
});
