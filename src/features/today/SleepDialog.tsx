import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Sheet } from '../../shared/ui/Sheet';
import type { NextDayReview } from '../../application/index';
import { categoryName, type CategoryDefinition } from '../../modules/classification/index';
import {
  formatClock,
  formatDateTime,
  formatHuman,
  toLocalInputValue,
  validateDuration,
} from '../../modules/time-tracking/index';

export interface SleepFormValue {
  wakeAtMs: number;
  sleepDurationMs: number;
  /** 手动选择入睡时刻时提供；不提供表示沿用原“按睡眠时长反推”的语义。 */
  sleepAtMs?: number;
  score: number | null;
  note: string | null;
  screenshot: File | null;
}

const QUICK: Array<{ label: string; minutes: number }> = [
  { label: '6h', minutes: 360 },
  { label: '6.5h', minutes: 390 },
  { label: '7h', minutes: 420 },
  { label: '7.5h', minutes: 450 },
  { label: '8h', minutes: 480 },
];

function durationErrorMessage(error: ReturnType<typeof validateDuration>): string {
  return error === 'too-short' || error === 'too-long'
    ? '睡眠时长看起来不太对（应在 1~24 小时之间）'
    : '睡眠时长要大于 0';
}

/**
 * 录入只做两件事：点一下"起床"（默认现在），填昨晚睡了多久，入睡时间自动反推。
 * 需要更准的入睡时刻时，直接改入睡框；两个时刻会一起预览并一起提交。
 * 得分不自己评：需要的话从手表截图抄，或者干脆留着以后 OCR。
 */
export function SleepDialog({
  open,
  onClose,
  onSave,
  initialWake,
  initialDurationMs,
  earliestSleepAtMs = null,
  categories,
}: {
  open: boolean;
  onClose: () => void;
  onSave: (value: SleepFormValue, approved?: NextDayReview) => void | Promise<void | NextDayReview>;
  categories?: CategoryDefinition[];
  initialWake: number;
  /** 默认睡眠时长：开启第二天时沿用上一次，少改一个数 */
  initialDurationMs?: number;
  /** 已有记录占用到的最后时间点；手动入睡必须严格晚于它。 */
  earliestSleepAtMs?: number | null;
}) {
  const [wake, setWake] = useState(toLocalInputValue(initialWake));
  const [hours, setHours] = useState('7');
  const [minutes, setMinutes] = useState('30');
  const [manualSleep, setManualSleep] = useState<string | null>(null);
  const [score, setScore] = useState('');
  const [note, setNote] = useState('');
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<NextDayReview | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);

  useEffect(() => {
    if (open) {
      const totalMinutes =
        initialDurationMs && initialDurationMs > 0 ? Math.round(initialDurationMs / 60_000) : 450;
      setWake(toLocalInputValue(initialWake));
      setHours(String(Math.floor(totalMinutes / 60)));
      setMinutes(String(totalMinutes % 60));
      setManualSleep(null);
      setScore('');
      setNote('');
      setScreenshot(null);
      setPreview(null);
      setError(null);
      setReview(null);
    }
  }, [open, initialWake, initialDurationMs]);

  useEffect(() => {
    if (!screenshot) {
      setPreview(null);
      return undefined;
    }
    const url = URL.createObjectURL(screenshot);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [screenshot]);

  const durationMs = useMemo(() => {
    const h = Number(hours || '0');
    const m = Number(minutes || '0');
    if (!Number.isFinite(h) || !Number.isFinite(m)) return NaN;
    return (h * 60 + m) * 60_000;
  }, [hours, minutes]);

  const wakeAtMs = useMemo(() => new Date(wake).getTime(), [wake]);
  const autoSleepAtMs =
    Number.isFinite(wakeAtMs) && Number.isFinite(durationMs) && durationMs > 0
      ? wakeAtMs - durationMs
      : NaN;
  const manual = manualSleep !== null;
  const manualSleepAtMs = manual ? new Date(manualSleep).getTime() : NaN;
  const sleepAtMs = manual ? manualSleepAtMs : autoSleepAtMs;
  const effectiveDurationMs = manual
    ? Number.isFinite(wakeAtMs) && Number.isFinite(manualSleepAtMs)
      ? wakeAtMs - manualSleepAtMs
      : NaN
    : durationMs;
  const sleepInputValue = manual
    ? manualSleep
    : Number.isFinite(autoSleepAtMs)
      ? toLocalInputValue(autoSleepAtMs)
      : '';
  const wakeFuture = Number.isFinite(wakeAtMs) && wakeAtMs > Date.now() + 60_000;
  const sleepErrorId = useId();

  // 手动模式即时给出顺序和时长提示；自动和手动都要即时提示与已有记录的
  // 重叠，否则推算值会压掉旧周期的开放尾段。自动模式的时长错误仍在提交时提示。
  const sleepConflict = useMemo(() => {
    if (manual) {
      if (!Number.isFinite(manualSleepAtMs)) return '请选择有效的入睡时间';
      if (!Number.isFinite(wakeAtMs)) return '请先点一下"我现在起床了"或选择起床时间';
      if (manualSleepAtMs >= wakeAtMs) return '起床时间要晚于入睡时间';
      const durationError = validateDuration(wakeAtMs - manualSleepAtMs);
      if (durationError) return durationErrorMessage(durationError);
    } else if (validateDuration(durationMs) !== null) {
      return null;
    }
    const onset = manual ? manualSleepAtMs : autoSleepAtMs;
    if (Number.isFinite(onset) && earliestSleepAtMs !== null && onset <= earliestSleepAtMs) {
      return manual
        ? `入睡时间不能早于或等于已有记录的最后时间（${formatDateTime(earliestSleepAtMs)}），会和当前活动重叠。`
        : `推算的入睡时间（${formatDateTime(onset)}）早于已有记录的最后时间（${formatDateTime(earliestSleepAtMs)}），请改短睡眠时长或手动选择入睡时间。`;
    }
    return null;
  }, [manual, manualSleepAtMs, wakeAtMs, autoSleepAtMs, durationMs, earliestSleepAtMs]);

  const setQuick = (m: number) => {
    setHours(String(Math.floor(m / 60)));
    setMinutes(String(m % 60));
  };

  const changeSleep = (value: string) => {
    setManualSleep(value === '' ? null : value);
    setError(null);
  };

  const revertToDuration = () => {
    if (Number.isFinite(effectiveDurationMs) && effectiveDurationMs > 0) {
      const totalMinutes = Math.round(effectiveDurationMs / 60_000);
      setHours(String(Math.floor(totalMinutes / 60)));
      setMinutes(String(totalMinutes % 60));
    }
    setManualSleep(null);
    setError(null);
  };

  const submit = async (approved?: NextDayReview) => {
    if (locked.current) return;
    setError(null);
    if (!Number.isFinite(wakeAtMs)) {
      setError('请先点一下"我现在起床了"或选择起床时间');
      return;
    }
    if (wakeAtMs > Date.now() + 60_000) {
      setError('起床时间不能是未来');
      return;
    }
    if (manual) {
      // 冲突提示已经在字段下方实时显示，提交只负责不往下走。
      if (sleepConflict) return;
    } else {
      const durErr = validateDuration(durationMs);
      if (durErr) {
        setError(durationErrorMessage(durErr));
        return;
      }
      if (sleepConflict) return;
    }
    locked.current = true;
    setBusy(true);
    try {
      const value = {
        wakeAtMs,
        ...(manual ? { sleepAtMs: manualSleepAtMs } : {}),
        sleepDurationMs: manual ? wakeAtMs - manualSleepAtMs : durationMs,
        score: score.trim() === '' ? null : Number(score),
        note: note.trim() === '' ? null : note.trim(),
        screenshot,
      };
      const nextReview = await (approved ? onSave(value, approved) : onSave(value));
      setReview(nextReview ?? null);
      if (approved && nextReview) setError('计时记录已更新，请核对下面的记录。');
    } catch (e) {
      setError(
        '保存失败：' + (e instanceof Error ? e.message : String(e)) + '。输入已保留，请重试。',
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const shownError = error ?? sleepConflict;

  return (
    <Sheet open={open} title="记录睡眠" busy={busy} onClose={onClose}>
      <fieldset className="editor-fields" disabled={busy || !!review} hidden={!!review}>
        <button
          className="btn primary block"
          style={{ marginBottom: 12 }}
          onClick={() => setWake(toLocalInputValue(Date.now()))}
        >
          我现在起床了（{formatClock(Date.now())}）
        </button>

        <label className="field">
          <span>或者手动选起床时间</span>
          <input
            type="datetime-local"
            value={wake}
            aria-invalid={wakeFuture ? true : undefined}
            onChange={(e) => {
              setWake(e.target.value);
              setError(null);
            }}
          />
        </label>

        <label className="field">
          <span>入睡时间（{manual ? '手动选择' : '默认按时长推算，可直接改'}）</span>
          <input
            type="datetime-local"
            value={sleepInputValue}
            aria-invalid={sleepConflict ? true : undefined}
            aria-describedby={!error && sleepConflict ? sleepErrorId : undefined}
            onChange={(e) => changeSleep(e.target.value)}
          />
        </label>

        {manual ? (
          <div className="field">
            <span>睡眠时长（按起止时间计算）</span>
            <p className="hint" style={{ margin: 0 }}>
              {Number.isFinite(effectiveDurationMs) && effectiveDurationMs > 0
                ? formatHuman(effectiveDurationMs)
                : '—'}
            </p>
            <button className="link" onClick={revertToDuration}>
              改为按时长推算
            </button>
          </div>
        ) : (
          <div className="field">
            <span>睡了多久</span>
            <div className="duration-row">
              <input
                inputMode="numeric"
                value={hours}
                onChange={(e) => {
                  setHours(e.target.value.replace(/[^\d]/g, ''));
                  setError(null);
                }}
                aria-label="小时"
              />
              <span className="muted">小时</span>
              <input
                inputMode="numeric"
                value={minutes}
                onChange={(e) => {
                  setMinutes(e.target.value.replace(/[^\d]/g, ''));
                  setError(null);
                }}
                aria-label="分钟"
              />
              <span className="muted">分钟</span>
            </div>
            <div className="chips" style={{ marginTop: 8 }}>
              {QUICK.map((q) => (
                <button key={q.label} className="chip" onClick={() => setQuick(q.minutes)}>
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {manual &&
        Number.isFinite(sleepAtMs) &&
        Number.isFinite(wakeAtMs) &&
        effectiveDurationMs > 0 ? (
          <p className="hint">
            手动：<b>{formatDateTime(sleepAtMs)}</b> 入睡 → <b>{formatDateTime(wakeAtMs)}</b>{' '}
            起床（睡了 {formatHuman(effectiveDurationMs)}）
          </p>
        ) : !manual && Number.isFinite(autoSleepAtMs) ? (
          <p className="hint">
            推算：<b>{formatDateTime(autoSleepAtMs)}</b> 入睡 → <b>{formatDateTime(wakeAtMs)}</b>{' '}
            起床（睡了 {formatHuman(durationMs)}）
          </p>
        ) : null}

        <div className="field">
          <span>小米睡眠截图（选填，存着以后自动识别）</span>
          <input
            type="file"
            accept="image/*"
            onChange={(e) => setScreenshot(e.target.files?.[0] ?? null)}
          />
          {preview ? <img className="shot-preview" src={preview} alt="睡眠截图预览" /> : null}
        </div>

        <div className="two-col">
          <label className="field">
            <span>睡眠得分（照抄手表，选填）</span>
            <input
              inputMode="numeric"
              placeholder="如 82"
              value={score}
              onChange={(e) => setScore(e.target.value)}
            />
          </label>
          <label className="field">
            <span>一句话备注（选填）</span>
            <input
              placeholder="睡得怎么样"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        </div>
      </fieldset>
      {shownError ? (
        <p className="error" role="alert" id={sleepErrorId}>
          {shownError}
        </p>
      ) : null}
      {review ? (
        <>
          <h3>有记录与这次睡眠重叠</h3>
          <p className="hint">
            {formatDateTime(review.sleepAtMs)} 入睡 → {formatDateTime(review.wakeAtMs)} 起床
          </p>
          <ul>
            {review.conflicts.map((fact) => (
              <li key={fact.id}>
                {formatDateTime(fact.startAtMs)} –{' '}
                {fact.endAtMs ? formatDateTime(fact.endAtMs) : '计时尚未结束'} ·{' '}
                {categoryName(fact.category, categories)}
                {fact.note ? <div>{fact.note}</div> : null}
              </li>
            ))}
          </ul>
          <p className="hint">
            按睡眠保存会用主睡眠覆盖重叠时间，并保留两侧已有记录。
            {review.conflicts.some((fact) => fact.category === 'sleep' && !fact.endAtMs)
              ? '仍在进行的补觉会随本次起床结束。'
              : ''}
            原记录会存入本机恢复检查点。
          </p>
        </>
      ) : null}
      <div className="sheet-actions">
        <button
          className="btn ghost"
          disabled={busy}
          onClick={
            review
              ? () => {
                  setReview(null);
                  setError(null);
                }
              : onClose
          }
        >
          {review ? '返回修改' : '取消'}
        </button>
        <button
          className="btn primary"
          disabled={busy}
          onClick={() => void submit(review ?? undefined)}
        >
          {busy ? '正在保存…' : review ? '按睡眠保存' : '保存并开始计时'}
        </button>
      </div>
    </Sheet>
  );
}
