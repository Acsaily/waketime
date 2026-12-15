import { useRef, useState } from 'react';
import type { AppApi } from '../../application/index';
import {
  categoryOf,
  formatHuman,
  toLocalInputValue,
  type Segment,
  type TimeSpan,
} from '../../modules/time-tracking/index';
import { Sheet } from './Sheet';
import { CategoryPicker } from './CategoryPicker';

export interface ActivityDraft extends TimeSpan {
  segment?: Segment;
  open?: boolean;
}

// Minute pickers lose seconds (and the offset of a repeated DST hour). Untouched
// local values must continue to identify the exact endpoints the user tapped.
function instant(text: string, original: number) {
  if (text === toLocalInputValue(original)) return original;
  const ms = new Date(text).getTime();
  return toLocalInputValue(ms) === text ? ms : NaN;
}
export function ActivityDialog({
  api,
  draft,
  onClose,
}: {
  api: AppApi;
  draft: ActivityDraft;
  onClose: () => void;
}) {
  const { segment } = draft;
  const [from, setFrom] = useState(toLocalInputValue(draft.startAtMs));
  const [to, setTo] = useState(toLocalInputValue(draft.endAtMs));
  const [category, setCategory] = useState(categoryOf(segment ?? {}));
  const [note, setNote] = useState(segment?.note ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const startAtMs = instant(from, draft.startAtMs),
    endAtMs = instant(to, draft.endAtMs);
  async function save(remove = false) {
    if (
      lock.current ||
      (remove && !window.confirm('撤销这段补记？这段时间将回到待确认，其他记录保留。'))
    )
      return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await api.saveActivity(
        remove ? null : { startAtMs, endAtMs, category, note: note.trim() },
        segment,
      );
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return (
    <Sheet open title={segment ? '更正补记活动' : '补记活动'} busy={busy} onClose={onClose}>
      <fieldset className="editor-fields" disabled={busy} onChange={() => setError('')}>
        <label className="field">
          活动开始
          <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          活动结束
          <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <p className="hint">
          {endAtMs > startAtMs
            ? `${endAtMs - startAtMs < 60000 ? '<1m' : formatHuman(endAtMs - startAtMs)} · `
            : ''}
          {draft.open ? '截止打开时刻，可改起止。' : ''}只记录所选时间，空档仍待确认。
        </p>
        <CategoryPicker
          categories={api.data.settings.categories}
          value={category}
          onChange={setCategory}
          originalId={segment?.category}
          allowSleep={false}
        />
        <label className="field">
          活动备注（可留空）
          <textarea
            rows={2}
            value={note}
            className="note-input"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </fieldset>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="sheet-actions">
        <button className="btn ghost" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button className="btn primary" disabled={busy} onClick={() => void save()}>
          保存活动
        </button>
      </div>
      {segment && (
        <button
          className="btn block ghost undo-activity"
          disabled={busy}
          onClick={() => void save(true)}
        >
          撤销补记
        </button>
      )}
    </Sheet>
  );
}
