import { useEffect, useState, useSyncExternalStore } from 'react';
import { DAY_MS } from '../modules/time-tracking/index';
import type { Application, AppApi } from '../application/index';
import { application, subscribeLiveChanges } from './runtime';

export type { AppApi, NewSleepInput } from '../application/index';

/** React renders a snapshot and owns only the display clock and lifecycle. */
export function useApp(
  app: Application = application,
  onLiveChange = subscribeLiveChanges,
): AppApi {
  const { getSnapshot, subscribe, initialize, ...actions } = app;
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    void initialize();
  }, [initialize]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(
    () =>
      onLiveChange(() => {
        setNow(Date.now());
        void app.refreshLive();
      }),
    [app, onLiveChange],
  );
  const live = snapshot.live;
  const reached =
    live &&
    live.status !== 'idle' &&
    live.lifecycle !== 'needs-review' &&
    !live.maintenanceOperationId &&
    !live.clockAnomaly &&
    now >= (live.reviewBoundary?.limitAtMs ?? live.wakeAtMs + DAY_MS);
  useEffect(() => {
    if (reached) void app.refreshLive();
  }, [reached, app]);
  // Bind edits to the revision rendered by this window, not one read later in the queue.
  const displayedRevision = (id: string | null) =>
    live?.cycleId === id ? live?.revision : undefined;
  return {
    ...snapshot,
    ...actions,
    now,
    updateSegment: (id, segment, patch, revision = displayedRevision(id)) =>
      actions.updateSegment(id, segment, patch, revision),
    mergeSegments: (id, first, second, category, revision = displayedRevision(id)) =>
      actions.mergeSegments(id, first, second, category, revision),
  };
}
