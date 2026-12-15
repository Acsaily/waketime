import { useEffect, useRef, useState } from 'react';
import type { Segment } from '../../modules/time-tracking/index';
import type { CategoryId } from '../../modules/classification/index';
import { categoryOf, matchesSnapshot, snapshotOf } from '../../modules/time-tracking/index';
import { SegmentRange, SegmentSummary, type SegmentScope } from './SegmentRange';
import { Sheet } from './Sheet';
import { SegmentSplitter } from './SegmentSplitter';
import {
  categoryPath,
  selectableCategories,
  type CategoryDefinition,
} from '../../modules/classification/index';
import type { SplitInput } from '../../modules/time-tracking/index';
import { MergeSlide } from './MergeSlide';
import { CategoryPicker } from './CategoryPicker';
import type { FeedbackKind } from '../../application/index';

type Details = { note: string; category: CategoryId };
type MergePair = { first: Segment; second: Segment };

/** UI 只提供相邻且精确连续的候选，数据层仍负责在刷新后重新校验。 */
function isContinuous(first: Segment | undefined, second: Segment | undefined): boolean {
  return !!first && !!second && first.endAtMs > 0 && first.endAtMs === second.startAtMs;
}

export function SegmentEditor({
  segment,
  segments,
  now,
  quickNotes,
  title = '编辑这一段',
  scope,
  onClose,
  onSave,
  onMerge,
  onSplit,
  categories,
  onFeedback,
  onCorrect,
}: {
  segment: Segment;
  segments: Segment[];
  now: number;
  quickNotes: string[];
  title?: string;
  scope?: SegmentScope;
  onClose: () => void;
  onCorrect?: () => void;
  onSave: (patch: Details) => Promise<void>;
  onMerge: (firstId: string, secondId: string, category: CategoryId) => Promise<void>;
  onSplit: (input: SplitInput) => Promise<void>;
  categories: CategoryDefinition[];
  onFeedback: (kind: FeedbackKind) => void;
}) {
  const [note, setNote] = useState(segment.note ?? '');
  const [category, setCategory] = useState<CategoryId>(categoryOf(segment));
  const [mergeTarget, setMergeTarget] = useState<Segment | null>(null);
  const [splitting, setSplitting] = useState(false);
  const [mergeCategory, setMergeCategory] = useState<CategoryId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) {
      errorMessage.current?.focus();
      errorMessage.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [error]);

  // 引用最新时间轴，不用打开弹层时的快照决定可否合并。
  const index = segments.findIndex((s) => s.id === segment.id);
  const latest = segments[index];
  const current = latest && matchesSnapshot(latest, snapshotOf(segment)) ? latest : undefined;
  const previous = index > 0 ? segments[index - 1] : undefined;
  const next = index >= 0 ? segments[index + 1] : undefined;
  const open = current?.endAtMs === 0;
  const napping = open && categoryOf(current) === 'sleep';
  const dirty =
    note.trim() !== (current?.note ?? '').trim() || category !== categoryOf(current ?? segment);
  const canPrevious = isContinuous(previous, current);
  const canNext = isContinuous(current, next);
  const pair: MergePair | null =
    current &&
    mergeTarget &&
    previous &&
    canPrevious &&
    matchesSnapshot(previous, snapshotOf(mergeTarget))
      ? { first: previous, second: current }
      : current && mergeTarget && next && canNext && matchesSnapshot(next, snapshotOf(mergeTarget))
        ? { first: current, second: next }
        : null;
  const mergeSleepOnly = pair?.second.endAtMs === 0 && categoryOf(pair.second) === 'sleep';
  const mergeSelectable = mergeSleepOnly
    ? categories.filter((c) => c.id === 'sleep')
    : selectableCategories(categories, undefined, pair?.second.endAtMs !== 0);
  const mergeCategories = mergeSelectable.map((c) => c.id);
  const retainedNotes = pair
    ? [...new Set([pair.first.note, pair.second.note].filter((text) => text?.trim()))].join('\n')
    : '';

  const perform = async (action: () => Promise<void>, label: string) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      onFeedback(label === '合并' ? 'merge' : label === '拆分' ? 'split' : 'tick');
      onClose();
    } catch (e) {
      setError(`${label}失败：${e instanceof Error ? e.message : String(e)}。修改仍保留，可重试。`);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  const chooseMerge = (value: 'previous' | 'next') => {
    setMergeTarget((value === 'previous' ? previous : next) ?? null);
    setMergeCategory(null); // 即使原类别相同，也必须由用户明确选择。
    setError(null);
  };

  return (
    <Sheet open title={title} busy={busy} onClose={onClose}>
      <SegmentSummary
        startAtMs={segment.startAtMs}
        endAtMs={latest?.endAtMs ?? segment.endAtMs}
        now={now}
        scope={scope}
      />
      {onCorrect && !splitting && (
        <button className="btn block" disabled={busy || dirty || !current} onClick={onCorrect}>
          更正时间或撤销补记
        </button>
      )}
      {!current && !splitting && !busy ? (
        <p className="error" role="alert">
          这一段已变化。{note && '可先复制备注，'}请关闭后重新选择。
        </p>
      ) : null}
      {splitting ? (
        <SegmentSplitter
          segment={segment}
          segments={segments}
          now={now}
          categories={categories}
          busy={busy}
          onFeedback={onFeedback}
          onCancel={() => setSplitting(false)}
          onSave={(input) => perform(() => onSplit(input), '拆分')}
        />
      ) : (
        <>
          <fieldset className="editor-fields" disabled={busy}>
            <legend>这段时间的类别</legend>
            <CategoryPicker
              categories={napping ? categories.filter((c) => c.id === 'sleep') : categories}
              value={category}
              onChange={setCategory}
              allowSleep={napping || !open}
              originalId={categoryOf(current ?? segment)}
              disabled={busy || !current}
            />
            {open ? (
              <p className="tiny">
                {napping
                  ? '补觉进行中。请用「结束补觉」恢复清醒，不能在这里改成清醒类别。'
                  : '进行中段只能选清醒类别；要记录睡眠，请用「开始补觉」。已完成段可以标为补觉。'}
              </p>
            ) : null}
            <label className="field">
              <span>备注（可留空）</span>
              <textarea
                className="note-input"
                value={note}
                readOnly={!current}
                rows={3}
                placeholder="这段时间在做什么？"
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <div className="chips">
              {quickNotes.map((text) => (
                <button
                  type="button"
                  key={text}
                  disabled={!current}
                  className="chip"
                  onClick={() => setNote((prev) => (prev ? `${prev} ${text}` : text))}
                >
                  {text}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="sheet-actions">
            <button className="btn ghost" disabled={busy} onClick={onClose}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={busy || !current}
              onClick={() => void perform(() => onSave({ note: note.trim(), category }), '保存')}
            >
              {busy ? '正在处理…' : '保存分类与备注'}
            </button>
          </div>

          <div className="merge-section">
            <h3>补上漏记的分段</h3>
            <p className="tiny">
              一大段里包含了不同活动？补上分界点，再分别填写分类与备注。原段总时间不变。
            </p>
            {dirty ? <p className="hint">有未保存修改，请先保存，再拆分。</p> : null}
            {napping ? <p className="hint">正在补觉，请先结束补觉再拆分。</p> : null}
            <button
              className="btn block"
              disabled={busy || dirty || !current || napping}
              onClick={() => {
                setSplitting(true);
                setMergeTarget(null);
                setError(null);
              }}
            >
              拆分这一段
            </button>
          </div>
          <div className="merge-section">
            <h3>合并相邻段</h3>
            <p className="tiny">
              只能合并首段已结束、相邻且连续的两段，不跨暂停空档。不同备注换行保留，完全相同的备注只保留一次。
            </p>
            {dirty ? <p className="hint">有未保存修改，请先保存，再打开此段合并。</p> : null}
            <div className="buttons-grid">
              <button
                className="btn ghost"
                disabled={busy || dirty || !canPrevious}
                onClick={() => chooseMerge('previous')}
              >
                合并前一段
              </button>
              <button
                className="btn ghost"
                disabled={busy || dirty || !canNext}
                onClick={() => chooseMerge('next')}
              >
                合并后一段
              </button>
            </div>
            {!canPrevious && !canNext ? <p className="tiny">没有可合并的相邻连续段。</p> : null}
            {mergeTarget && current && !pair && !busy && (
              <p className="error" role="alert">
                相邻段已变化，请重新选择合并对象。
              </p>
            )}
            {pair && !dirty ? (
              <div className="merge-preview">
                <p className="hint mono">
                  <SegmentRange startAtMs={pair.first.startAtMs} endAtMs={pair.second.endAtMs} />
                  {scope &&
                    (pair.first.startAtMs < scope.startMs ||
                      (pair.second.endAtMs || now) > scope.endMs + 1) &&
                    ' · 合并包含本期以外的时间'}
                </p>
                <p className="hint">
                  {categoryPath(categoryOf(pair.first), categories)} +{' '}
                  {categoryPath(categoryOf(pair.second), categories)}，合并后
                  {pair.second.endAtMs === 0 ? '仍在进行' : '为已完成段'}。
                </p>
                <fieldset className="editor-fields" disabled={busy}>
                  <legend>请选择合并后的类别（必选）</legend>
                  <CategoryPicker
                    categories={
                      mergeSleepOnly ? categories.filter((c) => c.id === 'sleep') : categories
                    }
                    value={mergeCategory}
                    onChange={setMergeCategory}
                    allowSleep={mergeCategories.includes('sleep')}
                    disabled={busy}
                    compact
                  />
                </fieldset>
                <p className="tiny">合并后保留的备注</p>
                <p className="retained-notes">{retainedNotes || '两段都没有备注'}</p>
                <MergeSlide
                  label={`向右滑动，合并${pair.first.id === segment.id ? '后一段' : '前一段'}`}
                  disabled={
                    busy || mergeCategory === null || !mergeCategories.includes(mergeCategory)
                  }
                  busy={busy}
                  onFeedback={onFeedback}
                  onConfirm={() => {
                    if (mergeCategory)
                      void perform(
                        () => onMerge(pair.first.id, pair.second.id, mergeCategory),
                        '合并',
                      );
                  }}
                />
              </div>
            ) : null}
          </div>
        </>
      )}
      {error ? (
        <p className="error" role="alert" tabIndex={-1} ref={errorMessage}>
          {error}
        </p>
      ) : null}
    </Sheet>
  );
}
