import { useEffect, useState, useSyncExternalStore } from 'react';
import { DAY_MS } from '../modules/time-tracking/index';
import type { Application, AppApi, LiveState } from '../application/index';
import { application, subscribeLiveChanges } from './runtime';

export type { AppApi, NewSleepInput } from '../application/index';

// Schedule a read, not a client-side freeze. A wall-clock read may still
// precede the native elapsed-time boundary, even on a non-anomalous clock.
function nextReviewReadAt(live: LiveState | null) {
  if (
    !live ||
    live.status === 'idle' ||
    live.lifecycle === 'needs-review' ||
    live.maintenanceOperationId
  )
    return null;
  const limit = live.reviewBoundary?.limitAtMs ?? live.wakeAtMs + DAY_MS;
  if (live.observedAtMs !== undefined && live.effectiveAtMs !== undefined)
    return live.observedAtMs + (limit - live.effectiveAtMs);
  return live.clockAnomaly ? null : limit;
}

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
  // A new clock pair can move the deadline without changing revision.
  // Repeated samples of the same deadline do not retrigger this effect.
  const cycleId = live?.cycleId;
  const revision = live?.revision;
  const deadline = snapshot.ready ? nextReviewReadAt(live) : null;
  useEffect(() => {
    if (!cycleId || deadline === null) return;
    const timeout = window.setTimeout(
      () => {
        setNow(Date.now());
        void app.refreshLive({ cycleId, revision });
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [app, cycleId, revision, deadline]);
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
