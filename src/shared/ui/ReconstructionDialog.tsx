import { useState } from 'react';
import type { AppApi } from '../../application/index';
import {
  toLocalInputValue,
  formatHuman,
  summarizeCycle,
  type SleepBackfillInput,
} from '../../modules/time-tracking/index';
import { Sheet } from './Sheet';

export function ReconstructionDialog({
  api,
  initialDate,
  onClose,
}: {
  api: AppApi;
  initialDate: number;
  onClose: () => void;
}) {
  const [rows, setRows] = useState([
    {
      sleep: toLocalInputValue(initialDate - 8 * 3_600_000),
      wake: toLocalInputValue(initialDate),
      kind: 'main' as const as SleepBackfillInput['kind'],
    },
  ]);
  const [plan, setPlan] = useState<Awaited<ReturnType<AppApi['previewReconstruction']>> | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [confirmedSegments, setConfirmedSegments] = useState<string[]>([]);
  const [error, setError] = useState('');
  const change = (i: number, patch: Partial<(typeof rows)[number]>) => {
    setRows(rows.map((row, j) => (i === j ? { ...row, ...patch } : row)));
    setPlan(null);
    setConfirmedSegments([]);
  };
  const perform = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open title="补录睡眠" busy={busy} onClose={onClose}>
      <p className="hint">按真实入睡与醒来时间填写；仅推定段可自动调整，明确记录须先解决冲突。</p>
      {rows.map((row, i) => (
        <div className="section" key={i}>
          <label className="field">
            睡眠类型
            <select
              value={row.kind}
              onChange={(e) => change(i, { kind: e.target.value as SleepBackfillInput['kind'] })}
            >
              <option value="main">主睡眠</option>
              <option value="nap">补觉</option>
            </select>
          </label>
          <label className="field">
            入睡
            <input
              type="datetime-local"
              value={row.sleep}
              onChange={(e) => change(i, { sleep: e.target.value })}
            />
          </label>
          <label className="field">
            起床
            <input
              type="datetime-local"
              value={row.wake}
              onChange={(e) => change(i, { wake: e.target.value })}
            />
          </label>
          {rows.length > 1 && (
            <button
              className="btn ghost"
              onClick={() => {
                setRows(rows.filter((_, j) => j !== i));
                setPlan(null);
              }}
            >
              移除
            </button>
          )}
        </div>
      ))}
      <button
        className="btn ghost block"
        disabled={busy}
        onClick={() => {
          setRows([...rows, { ...rows[rows.length - 1] }]);
          setPlan(null);
        }}
      >
        再添加一次睡眠
      </button>
      <button
        className="btn block"
        disabled={busy}
        onClick={() =>
          void perform(async () => {
            setPlan(
              await api.previewReconstruction(
                rows.map((row) => ({
                  sleepAtMs: new Date(row.sleep).getTime(),
                  wakeAtMs: new Date(row.wake).getTime(),
                  kind: row.kind,
                  resolvedSegmentIds: confirmedSegments,
                })),
              ),
            );
          })
        }
      >
        预览重建
      </button>
      {plan &&
        (plan.conflicts.length ? (
          <div>
            <p role="alert">
              存在重叠或不合法的记录。请调整睡眠时间，或逐项确认用睡眠事实修正重叠段，再重新预览。
            </p>
            {plan.conflicts.map((id) => {
              const segment = plan.checkpoint.cycles
                .flatMap((c) => c.session?.segments ?? [])
                .find((s) => s.id === id);
              return segment ? (
                <label key={id} className="field">
                  <span>
                    {new Date(segment.startAtMs).toLocaleString()} —{' '}
                    {segment.endAtMs ? new Date(segment.endAtMs).toLocaleString() : '现在'} ·{' '}
                    {segment.category ?? 'unclassified'} · {segment.note || '无备注'}
                  </span>
                  <span>
                    <input
                      type="checkbox"
                      checked={confirmedSegments.includes(id)}
                      onChange={(e) =>
                        setConfirmedSegments(
                          e.target.checked
                            ? [...confirmedSegments, id]
                            : confirmedSegments.filter((s) => s !== id),
                        )
                      }
                    />{' '}
                    确认修正重叠部分，保留原始检查点
                  </span>
                </label>
              ) : (
                <p key={id}>{id}</p>
              );
            })}
          </div>
        ) : (
          <div>
            <p>
              周期数：{plan.before.cycles.length} → {plan.candidate.cycles.length}
            </p>
            {plan.candidate.cycles
              .filter(
                (c) => !plan.before.cycles.some((old) => JSON.stringify(old) === JSON.stringify(c)),
              )
              .map((c) => {
                const totals = summarizeCycle(c, plan.asOfMs);
                return (
                  <section key={c.id} className="section">
                    <p>
                      {c.id} · 睡眠 {formatHuman(totals.totalSleepMs)} · 清醒{' '}
                      {formatHuman(totals.awakeMs)} · 待确认 {formatHuman(totals.unknownMs)}
                    </p>
                    <p className="tiny">
                      入睡 {new Date(c.sleepAtMs).toLocaleString()} → 起床{' '}
                      {new Date(c.wakeAtMs).toLocaleString()}
                    </p>
                    {c.session?.segments.map((s) => (
                      <p className="tiny" key={s.id}>
                        {new Date(s.startAtMs).toLocaleString()} —{' '}
                        {s.endAtMs ? new Date(s.endAtMs).toLocaleString() : '现在'} ·{' '}
                        {s.category ?? 'unclassified'} · {s.note || '无备注'}
                      </p>
                    ))}
                  </section>
                );
              })}
            <button
              className="btn primary block"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await api.commitReconstruction(plan);
                  onClose();
                })
              }
            >
              确认保存重建
            </button>
          </div>
        ))}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </Sheet>
  );
}
