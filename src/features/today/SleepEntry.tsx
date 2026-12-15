import { useState } from 'react';
import type { AppApi, NextDayReview } from '../../application/index';
import { latestRecordedBoundary } from '../../modules/time-tracking/index';
import { SleepDialog, type SleepFormValue } from './SleepDialog';

export function SleepEntry({ api }: { api: AppApi }) {
  const [defaults, setDefaults] = useState<{
    wake: number;
    duration?: number;
    cycleId?: string;
  } | null>(null);
  const activeId =
    api.live && api.live.status !== 'idle' ? api.live.cycleId || undefined : undefined;
  const latest = [...api.data.cycles].sort((a, b) => b.wakeAtMs - a.wakeAtMs)[0];
  const localArchive =
    latest &&
    (latest.session?.status === 'ended' ||
      latest.lifecycle === 'needs-review' ||
      latest.closedAtMs !== null);
  const open = () => {
    const now = Date.now();
    const wake = new Date(now);
    if (!activeId) {
      wake.setHours(7, 0, 0, 0);
      if (wake.getTime() > now) wake.setDate(wake.getDate() - 1);
    }
    setDefaults({
      wake: wake.getTime(),
      duration: api.data.cycles.find((c) => c.id === activeId)?.sleepDurationMs,
      cycleId: activeId,
    });
  };
  const save = async (value: SleepFormValue, approved?: NextDayReview) => {
    if (defaults?.cycleId !== activeId) throw new Error('当前作息周期已变化，请关闭表单后重新打开');
    const review =
      activeId || localArchive || api.data.activities?.length
        ? await api.beginNextCycle(value, approved, activeId)
        : await api.startCycle(value);
    if (!review) setDefaults(null);
    return review;
  };
  return (
    <>
      <button className="header-action" disabled={!api.ready || api.loadFailed} onClick={open}>
        记录睡眠
      </button>
      {defaults && (
        <SleepDialog
          open
          onClose={() => setDefaults(null)}
          onSave={save}
          initialWake={defaults.wake}
          initialDurationMs={defaults.duration}
          earliestSleepAtMs={
            defaults.cycleId || localArchive ? null : latestRecordedBoundary(api.data.cycles)
          }
          categories={api.data.settings.categories}
        />
      )}
    </>
  );
}
