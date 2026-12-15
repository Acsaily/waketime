import { useState } from 'react';
import type { AppApi } from '../../application/index';
import {
  toLocalInputValue,
  formatHuman,
  summarizeCycle,
  type Cycle,
  type SleepBackfillInput,
  type planReconstruction,
} from '../../modules/time-tracking/index';
import { Sheet } from './Sheet';

type Detail = ReturnType<typeof planReconstruction>['conflictDetails'][number];
type Decision = NonNullable<SleepBackfillInput['segmentResolutions']>[number];
type Preview = Awaited<ReturnType<AppApi['previewReconstruction']>> &
  Partial<Pick<ReturnType<typeof planReconstruction>, 'conflictDetails' | 'noteChoices'>>;

type Row = {
  sleep: string;
  wake: string;
  kind: SleepBackfillInput['kind'];
  segmentResolutions: Decision[];
  resolvedMainCycleIds: string[];
};

const dateTime = (ms: number) => new Date(ms).toLocaleString();
const detailKey = (d: Detail) => JSON.stringify([d.inputIndex, d.cycleId, d.segmentId]);

function CycleTimeline({
  cycle,
  asOfMs,
  original,
}: {
  cycle: Cycle;
  asOfMs: number;
  original?: Cycle[];
}) {
  const totals = summarizeCycle(cycle, asOfMs);
  const events = [
    ...(cycle.session?.segments ?? []).map((s) => {
      const previous = original
        ?.flatMap((c) => (c.session?.segments ?? []).map((old) => ({ cycleId: c.id, old })))
        .find(({ old }) => old.id === s.id);
      const action = !original
        ? ''
        : !previous
          ? s.splitFromId
            ? '拆分 · '
            : '新增 · '
          : `${previous.cycleId !== cycle.id ? '移动 · ' : ''}${previous.old.startAtMs !== s.startAtMs || previous.old.endAtMs !== s.endAtMs || previous.old.note !== s.note ? '修正 · ' : '保留 · '}`;
      return {
        id: s.id,
        start: s.startAtMs,
        end: s.endAtMs || null,
        text: `${action}${s.category ?? 'unclassified'} · ${s.note || '无备注'}`,
      };
    }),
    ...(cycle.unknownIntervals ?? []).map((u) => ({
      id: u.id,
      start: u.startAtMs,
      end: u.endAtMs,
      text: '待确认',
    })),
  ].sort((a, b) => a.start - b.start);
  return (
    <section className="section">
      <p>
        {cycle.id} · 睡眠 {formatHuman(totals.totalSleepMs)} · 清醒 {formatHuman(totals.awakeMs)} ·
        待确认 {formatHuman(totals.unknownMs)}
      </p>
      <p className="tiny">
        {cycle.timeZone} · 主睡眠 {dateTime(cycle.sleepAtMs)} — {dateTime(cycle.wakeAtMs)}
      </p>
      {events.map((event) => (
        <p className="tiny" key={event.id}>
          {dateTime(event.start)} — {event.end === null ? '未结束' : dateTime(event.end)} ·{' '}
          {event.text}
        </p>
      ))}
      <p className="tiny">
        周期结束：{cycle.closedAtMs === null ? '未结束' : dateTime(cycle.closedAtMs)}
      </p>
    </section>
  );
}

export function ReconstructionDialog({
  api,
  initialDate,
  onClose,
}: {
  api: AppApi;
  initialDate: number;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<Row[]>([
    {
      sleep: toLocalInputValue(initialDate - 8 * 3_600_000),
      wake: toLocalInputValue(initialDate),
      kind: 'main',
      segmentResolutions: [],
      resolvedMainCycleIds: [],
    },
  ]);
  const [plan, setPlan] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const reset = (nextRows: Row[]) => {
    setRows(nextRows.map((row) => ({ ...row, segmentResolutions: [], resolvedMainCycleIds: [] })));
    setPlan(null);
    setDirty(false);
  };
  const change = (i: number, patch: Partial<Row>) =>
    reset(rows.map((row, j) => (i === j ? { ...row, ...patch } : row)));
  const decide = (i: number, update: (row: Row) => Row) => {
    setRows((previous) => previous.map((row, j) => (i === j ? update(row) : row)));
    setDirty(true);
  };
  const segmentDecision = (d: Detail, resolution?: Decision) =>
    decide(d.inputIndex, (row) => ({
      ...row,
      segmentResolutions: [
        ...row.segmentResolutions.filter(
          (r) => r.cycleId !== d.cycleId || r.segmentId !== d.segmentId,
        ),
        ...(resolution ? [resolution] : []),
      ],
    }));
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
  const renderDecision = (d: Detail, requiresConfirmation: boolean) => {
    const row = rows[d.inputIndex];
    if (!row) return null;
    const resolution = row.segmentResolutions.find(
      (r) => r.cycleId === d.cycleId && r.segmentId === d.segmentId,
    );
    const confirmed =
      d.kind === 'main-sleep' ? row.resolvedMainCycleIds.includes(d.cycleId) : !!resolution;
    return (
      <section className="section" key={detailKey(d)}>
        <p className="tiny">
          第 {d.inputIndex + 1} 次补录 · 周期 {d.cycleId}
        </p>
        <p>
          {dateTime(d.startAtMs)} — {dateTime(d.endAtMs)} ·{' '}
          {d.kind === 'main-sleep' ? '原主睡眠' : d.category} · {d.note || '无备注'}
        </p>
        {!d.resolvable ? (
          <p className="hint">原主睡眠只有部分被覆盖，请调整入睡或起床时间后重新预览。</p>
        ) : (
          <>
            {requiresConfirmation && (
              <label className="field">
                <span>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={busy}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      if (d.kind === 'main-sleep')
                        decide(d.inputIndex, (r) => ({
                          ...r,
                          resolvedMainCycleIds: checked
                            ? [...r.resolvedMainCycleIds, d.cycleId]
                            : r.resolvedMainCycleIds.filter((id) => id !== d.cycleId),
                        }));
                      else if (d.segmentId)
                        segmentDecision(
                          d,
                          checked
                            ? {
                                cycleId: d.cycleId,
                                segmentId: d.segmentId,
                                notePart: d.retainedParts[0],
                              }
                            : undefined,
                        );
                    }}
                  />{' '}
                  {d.kind === 'main-sleep'
                    ? '确认以新主睡眠替换此睡眠'
                    : d.retainedParts.length
                      ? '确认裁剪重叠部分，保留其余记录'
                      : '确认移除此重叠段'}
                </span>
              </label>
            )}
            {d.segmentId && d.note && d.retainedParts.length === 2 && (
              <label className="field">
                备注归属
                <select
                  disabled={busy || (requiresConfirmation && !confirmed)}
                  value={resolution?.notePart ?? 'before'}
                  onChange={(e) =>
                    segmentDecision(d, {
                      cycleId: d.cycleId,
                      segmentId: d.segmentId!,
                      notePart: e.target.value as Decision['notePart'],
                    })
                  }
                >
                  <option value="before">睡眠前保留部分</option>
                  <option value="after">睡眠后保留部分</option>
                </select>
              </label>
            )}
          </>
        )}
      </section>
    );
  };
  const changedBefore =
    plan?.checkpoint.cycles.filter(
      (c) => !plan.candidate.cycles.some((next) => JSON.stringify(next) === JSON.stringify(c)),
    ) ?? [];
  const changedAfter =
    plan?.candidate.cycles.filter(
      (c) => !plan.checkpoint.cycles.some((old) => JSON.stringify(old) === JSON.stringify(c)),
    ) ?? [];

  return (
    <Sheet open title="补录睡眠" busy={busy} onClose={onClose}>
      <p className="hint">
        按真实入睡与醒来时间填写（{Intl.DateTimeFormat().resolvedOptions().timeZone}
        ）。明确记录须先解决冲突，原记录保存在检查点。
      </p>
      {rows.map((row, i) => (
        <div className="section" key={i}>
          <label className="field">
            睡眠类型
            <select
              disabled={busy}
              value={row.kind}
              onChange={(e) => change(i, { kind: e.target.value as Row['kind'] })}
            >
              <option value="main">主睡眠</option>
              <option value="nap">补觉</option>
            </select>
          </label>
          <label className="field">
            入睡
            <input
              disabled={busy}
              type="datetime-local"
              value={row.sleep}
              onChange={(e) => change(i, { sleep: e.target.value })}
            />
          </label>
          <label className="field">
            起床
            <input
              disabled={busy}
              type="datetime-local"
              value={row.wake}
              onChange={(e) => change(i, { wake: e.target.value })}
            />
          </label>
          {rows.length > 1 && (
            <button
              className="btn ghost"
              disabled={busy}
              onClick={() => reset(rows.filter((_, j) => j !== i))}
            >
              移除
            </button>
          )}
        </div>
      ))}
      <button
        className="btn ghost block"
        disabled={busy}
        onClick={() => reset([...rows, { ...rows[rows.length - 1] }])}
      >
        再添加一次睡眠
      </button>
      <button
        className="btn block"
        disabled={busy}
        onClick={() =>
          void perform(async () => {
            setPlan(null);
            setPlan(
              await api.previewReconstruction(
                rows.map((row) => ({
                  sleepAtMs: new Date(row.sleep).getTime(),
                  wakeAtMs: new Date(row.wake).getTime(),
                  kind: row.kind,
                  segmentResolutions: row.segmentResolutions,
                  resolvedMainCycleIds: row.resolvedMainCycleIds,
                })),
              ),
            );
            setDirty(false);
          })
        }
      >
        预览重建
      </button>
      {plan &&
        (plan.conflicts.length ? (
          <div>
            <p role="alert">逐项确认修正重叠记录，或修改补录时间保留原事实，再重新预览。</p>
            {(plan.conflictDetails ?? []).map((d) => renderDecision(d, true))}
            {plan.conflicts
              .filter(
                (id) =>
                  !(plan.conflictDetails ?? []).some((d) => (d.segmentId ?? d.cycleId) === id),
              )
              .map((id) => (
                <p key={id}>{id}</p>
              ))}
          </div>
        ) : (
          <div>
            <p>
              周期数：{plan.checkpoint.cycles.length} → {plan.candidate.cycles.length}
            </p>
            {plan.noteChoices?.map((d) => renderDecision(d, false))}
            <h3>原时间轴</h3>
            {changedBefore.length ? (
              changedBefore.map((c) => <CycleTimeline key={c.id} cycle={c} asOfMs={plan.asOfMs} />)
            ) : (
              <p className="hint">无需要调整的旧周期</p>
            )}
            <h3>重建后时间轴</h3>
            {changedAfter.map((c) => (
              <CycleTimeline
                key={c.id}
                cycle={c}
                asOfMs={plan.asOfMs}
                original={plan.checkpoint.cycles}
              />
            ))}
            <button
              className="btn primary block"
              disabled={busy || dirty}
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
      {dirty && <p className="hint">决议已更改，请重新预览。</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </Sheet>
  );
}
