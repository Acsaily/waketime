import { registerPlugin } from '@capacitor/core';
import type { SyncPort } from './index';

interface MirrorSyncPlugin {
  loadState(): Promise<{ text: string | null }>;
  saveState(options: { text: string }): Promise<void>;
  loadRecoveryReview(): Promise<{ required: boolean }>;
  markRecoveryReview(): Promise<void>;
  clearRecoveryReview(): Promise<void>;
  request(options: {
    url: string;
    certificatePem?: string;
    path: string;
    token?: string;
    body?: string;
  }): Promise<{ status: number; body: unknown }>;
}
const bridge = registerPlugin<MirrorSyncPlugin>('MirrorSync');
export const nativeRecoveryReview = {
  load: async () => {
    const result = await bridge.loadRecoveryReview();
    if (typeof result.required !== 'boolean') throw new Error('恢复核对状态无法安全读取');
    return result.required;
  },
  mark: () => bridge.markRecoveryReview(),
  clear: () => bridge.clearRecoveryReview(),
};
export const nativeSyncPort: SyncPort = {
  load: async () => (await bridge.loadState()).text,
  save: (text) => bridge.saveState({ text }),
  request: ({ url, certificatePem, path, token, body }) =>
    bridge.request({
      url,
      certificatePem,
      path,
      token,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
};
