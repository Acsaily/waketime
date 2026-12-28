import { useState } from 'react';
import type { AppApi } from '../../application/index';
import {
  DEFAULT_SLEEP_ANCHOR,
  sleepAnchorState,
  type SleepAnchor,
} from '../../modules/time-tracking/index';
import { Sheet } from '../../shared/ui/Sheet';
import { StrategyPreview } from './StrategyPreview';
import { activeStrategies } from '../../modules/classification/index';

export function SleepAnchorBar({ api, wakeAtMs }: { api: AppApi; wakeAtMs?: number }) {
  const anchor = api.data.settings.sleepAnchor ?? DEFAULT_SLEEP_ANCHOR;
  const [draft, setDraft] = useState<SleepAnchor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { phase, minutes, targetTime, night } = sleepAnchorState(api.now, anchor, wakeAtMs);
  const [onlyTonight, setOnlyTonight] = useState(false);
  const save = async () => {
    if (!draft || busy || !draft.targetTime) return;
    setBusy(true);
    try {
      const sleepAnchor: SleepAnchor = {
        enabled: draft.enabled,
        remindBeforeMinutes: draft.remindBeforeMinutes,
        targetTime: onlyTonight ? anchor.targetTime : draft.targetTime,
        ...(onlyTonight ? { tonight: { night, targetTime: draft.targetTime } } : {}),
      };
      await api.updateSettings({ sleepAnchor });
      setDraft(null);
    } catch (reason) {
      setError(`保存失败，${String(reason)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={`sleep-anchor ${phase}`}
        onClick={() => {
          setError('');
          setOnlyTonight(anchor.tonight?.night === night);
          setDraft({ ...anchor, targetTime });
        }}
      >
        <span className="anchor-title">
          <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
            <path d="M21 15A10 10 0 0 1 9 3a9.7 9.7 0 1 0 12 12Z" />
            <path d="m17 2 1.2 3.8L22 7l-3.8 1.2L17 12l-1.2-3.8L12 7l3.8-1.2Z" />
          </svg>
          想几点睡
          {activeStrategies(api.data.settings.categories).length > 0 && <small>睡觉 · 预演</small>}
          {phase === 'soon' && <small>准备休息</small>}
          <span>{phase === 'off' ? '提醒已关闭' : '调整'} ›</span>
        </span>
        {phase !== 'off' && (
          <span className="anchor-copy">
            {phase === 'late' ? (
              <>
                已超过目标入睡 <b>{minutes || '不足 1'} 分钟</b> · {targetTime}
              </>
            ) : (
              <>
                距离今晚目标入睡 <b>{targetTime}</b> 还剩{' '}
                <b>
                  {minutes >= 60 && `${Math.floor(minutes / 60)} 小时 `}
                  {minutes % 60} 分
                </b>
              </>
            )}
          </span>
        )}
      </button>
      <Sheet open={!!draft} title="想几点睡" busy={busy} onClose={() => setDraft(null)}>
        {draft && (
          <>
            <StrategyPreview categories={api.data.settings.categories} />
            <label className="switch-row">
              今日页提醒
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
              />
            </label>
            <label className="field">
              目标入睡时间
              <input
                type="time"
                disabled={busy}
                value={draft.targetTime}
                onChange={(event) => setDraft({ ...draft, targetTime: event.target.value })}
              />
            </label>
            <label className="switch-row">
              仅今晚调整目标时间
              <input
                type="checkbox"
                checked={onlyTonight}
                disabled={busy}
                onChange={(event) => setOnlyTonight(event.target.checked)}
              />
            </label>
            <label className="field">
              提前提醒
              <select
                className="select"
                value={draft.remindBeforeMinutes}
                disabled={busy}
                onChange={(event) =>
                  setDraft({ ...draft, remindBeforeMinutes: Number(event.target.value) })
                }
              >
                {[...new Set([10, 15, 30, 45, 60, draft.remindBeforeMinutes])]
                  .sort((first, second) => first - second)
                  .map((value) => (
                    <option key={value} value={value}>
                      {value} 分钟
                    </option>
                  ))}
              </select>
            </label>
            <p className="hint">
              {onlyTonight ? `下次恢复 ${anchor.targetTime}。` : '每天沿用这个目标。'}
              仅在今日页提醒，参考截止和计时保持不变。
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button
              className="btn primary block"
              disabled={busy || !draft.targetTime}
              onClick={() => void save()}
            >
              保存提醒
            </button>
          </>
        )}
      </Sheet>
    </>
  );
}
