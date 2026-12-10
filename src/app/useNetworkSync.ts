import { useEffect, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import type { Application } from '../application/index';
import type { SyncCoordinator } from '../sync/index';

export function useNetworkSync(app: Application): SyncCoordinator | null {
  const [coordinator, setCoordinator] = useState<SyncCoordinator | null>(null);
  useEffect(() => {
    if (!import.meta.env.VITE_NETWORK_VARIANT || !app.isNativePlatform) return;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void Promise.all([
      import('../sync/index'),
      import('../sync/native'),
      import('../sync/scheduler'),
    ]).then(async ([{ createSyncCoordinator }, { nativeSyncPort }, { createSyncScheduler }]) => {
      if (disposed) return;
      const sync = createSyncCoordinator({
        port: nativeSyncPort,
        readSnapshot: app.readSyncSnapshot,
        requestId: () => crypto.randomUUID(),
      });
      const scheduler = createSyncScheduler(async () => {
        if (!sync.getSnapshot().dataset) return true;
        if (!sync.getSnapshot().unpairing) {
          if (app.getSnapshot().recoveryReviewRequired) return true;
          if (!app.getSnapshot().ready) return false;
        }
        await sync.syncNow();
        const s = sync.getSnapshot();
        return !s.unpairing && (!s.pending || s.blocked || s.emptyConfirmationRequired || s.paused);
      });
      let previous = app.getSnapshot();
      const unsubscribe = app.subscribe(() => {
        const next = app.getSnapshot();
        if (
          next.data !== previous.data ||
          next.ready !== previous.ready ||
          next.recoveredFrom !== previous.recoveredFrom ||
          next.recoveryReviewRequired !== previous.recoveryReviewRequired
        ) {
          sync.markDirty();
          scheduler.changed();
        }
        previous = next;
      });
      let last = sync.getSnapshot();
      const unsubscribeSync = sync.subscribe(() => {
        const next = sync.getSnapshot();
        if (
          next.dataset?.id !== last.dataset?.id ||
          (last.paused && !next.paused) ||
          (next.unpairing && !last.unpairing)
        )
          scheduler.changed();
        last = next;
      });
      let activeChanged = false;
      const lifecycle = CapApp.addListener('appStateChange', ({ isActive }) => {
        activeChanged = true;
        scheduler.foreground(isActive);
      });
      const online = () => scheduler.changed();
      window.addEventListener('online', online);
      cleanup = () => {
        unsubscribe();
        unsubscribeSync();
        scheduler.dispose();
        window.removeEventListener('online', online);
        void lifecycle.then((handle) => handle.remove());
      };
      setCoordinator(sync);
      await sync.initialize();
      const initialState = await CapApp.getState();
      if (!disposed && !activeChanged) scheduler.foreground(initialState.isActive);
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [app]);
  return coordinator;
}
