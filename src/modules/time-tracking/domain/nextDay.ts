import { PRE_SLEEP_CATEGORY } from '../../classification/index';
import type { Cycle, Segment, UnconfirmedInterval } from './model';
import { numbered, retainSegmentOutsideSleep } from './reconstruction';
import { endedSession } from './cycles';
import { categoryOf } from './segments';
import type { CycleTimes } from './time';

export interface NextDayConflict {
  id: string;
  startAtMs: number;
  endAtMs: number;
  category: string;
  note: string;
}

/** A partial activity edit can move blockedAtMs but never the safety limit.
 * Only follow a continuous chain of edits to the original unknown projection. */
function automaticReviewTail(cycle: Cycle): UnconfirmedInterval | undefined {
  const boundary = cycle.reviewBoundary;
  if (
    cycle.closedAtMs !== null ||
    cycle.lifecycle !== 'needs-review' ||
    !boundary ||
    boundary.blockedDuringNap ||
    cycle.flags.includes('clock_anomaly')
  )
    return;
  const { limitAtMs, blockedAtMs } = boundary;
  const gaps = cycle.unknownIntervals ?? [];
  const tail = gaps.find(
    (u) =>
      u.cycleId === cycle.id &&
      u.reason === 'missed-recording' &&
      u.endAtMs === null &&
      u.startAtMs === blockedAtMs,
  );
  if (!tail || tail.startAtMs < limitAtMs) return;
  if (tail.startAtMs === limitAtMs) return tail;

  const pieces = [...(cycle.session?.segments ?? []), ...gaps]
    .filter((p) => p.startAtMs < tail.startAtMs && (p.endAtMs || Infinity) > limitAtMs)
    .sort((a, b) => a.startAtMs - b.startAtMs);
  let cursor = limitAtMs;
  for (const piece of pieces) {
    if (piece.startAtMs !== cursor || !piece.endAtMs) return;
    if ('reason' in piece ? piece.reason !== 'missed-recording' : !piece.backfilled) return;
    cursor = piece.endAtMs;
  }
  const last = pieces.at(-1);
  if (cursor === tail.startAtMs && last && 'backfilled' in last) return tail;
}

/** Only roll the current timer over; historical backfill still uses the stricter reconstruction policy. */
export function cutForNextDay(old: Cycle, nextId: string, sleep: CycleTimes, now: number) {
  const { sleepAtMs: start, wakeAtMs: end } = sleep;
  const previous: Segment[] = [];
  const next: Segment[] = [];
  const conflicts: NextDayConflict[] = [];
  const previousUnknown: UnconfirmedInterval[] = [];
  const nextUnknown: UnconfirmedInterval[] = [];
  const originals = old.session?.segments ?? [];
  const confirmations = old.reviewBoundary?.confirmations ?? [];
  const intersectsSleep = (first: number, last: number) => first < end && last > start;
  const oldReview = old.reviewBoundary;
  const automaticCutoff = automaticReviewTail(old);
  const recordConflict = (s: Segment) =>
    conflicts.push({
      id: s.id,
      startAtMs: s.startAtMs,
      // An open fact has no end to approve; a normal clock tick is not a revision.
      endAtMs: s.endAtMs,
      category: categoryOf(s),
      note: s.note,
    });

  const projectedTail =
    automaticCutoff &&
    automaticCutoff.startAtMs === oldReview?.limitAtMs &&
    start < automaticCutoff.startAtMs
      ? originals.at(-1)
      : undefined;
  for (const original of originals) {
    const s =
      original === projectedTail &&
      original.confirmation === 'inferred' &&
      original.endAtMs === automaticCutoff?.startAtMs &&
      original.startAtMs <= start
        ? { ...original, endAtMs: 0 }
        : original;
    const endAt = s.endAtMs || now;
    const category = categoryOf(s);
    const parts: ('before' | 'after')[] = [];
    if (s.startAtMs < start) parts.push('before');
    // An open stopwatch may already be at the wake instant. Do not discard
    // its identity (or note) solely because no post-wake time has elapsed yet.
    if (
      (endAt > end || (!s.endAtMs && now === end)) &&
      (category !== 'sleep' || s.endAtMs || s.startAtMs >= end)
    )
      parts.push('after');
    if (
      intersectsSleep(s.startAtMs, endAt) ||
      (!s.endAtMs && s.startAtMs === now && !parts.length && s.note)
    ) {
      const explicitlyConfirmed = confirmations.some(
        (c) =>
          c.startAtMs < endAt && c.endAtMs > s.startAtMs && intersectsSleep(c.startAtMs, c.endAtMs),
      );
      // A lap closes the preceding stopwatch even if it ran unattended.
      // That boundary alone isn't a separate episode of confirmed wakefulness.
      // Legacy closed intervals without a recognizable continuation stay conservative.
      const stopwatchOnly =
        category === 'unclassified' &&
        !s.note &&
        !s.splitFromId &&
        (!s.endAtMs || s.origin === 'inferred' || s.origin === 'system-gap');
      if (
        category === 'sleep' ||
        s.backfilled ||
        s.splitFromId ||
        explicitlyConfirmed ||
        (parts.length === 0 && !stopwatchOnly)
      )
        recordConflict(s);
    }

    const { before, after } = retainSegmentOutsideSleep(s, start, end, parts);
    if (before)
      previous.push({
        ...before,
        category: s.endAtMs === 0 && category === 'unclassified' ? PRE_SLEEP_CATEGORY : category,
      });
    if (after) next.push(after);
  }

  for (const u of old.unknownIntervals ?? []) {
    if (u.startAtMs < start)
      previousUnknown.push({ ...u, endAtMs: Math.min(u.endAtMs ?? start, start) });
    // The old safety horizon ends with this cycle, even if it came before
    // bedtime. A closed post-wake fact with no continuing stopwatch, however,
    // still needs its unobserved time through the user's restart.
    if (u === automaticCutoff && (!next.length || next.some((s) => !s.endAtMs))) continue;
    // A history-only import projects missing time indefinitely until the user
    // resumes. Recording a new wake supersedes that projection, not bounded
    // gaps, actual pauses, or a timeline with independent post-wake activity.
    if (
      old.closedAtMs === null &&
      old.lifecycle === 'needs-review' &&
      u.reason === 'migration-gap' &&
      u.endAtMs === null &&
      !next.length
    )
      continue;
    if ((u.endAtMs ?? now) > Math.max(end, u.startAtMs))
      nextUnknown.push({
        ...u,
        cycleId: nextId,
        startAtMs: Math.max(u.startAtMs, end),
        endAtMs: u.endAtMs ?? now,
      });
  }

  const previousReview = oldReview && {
    limitAtMs: oldReview.limitAtMs,
    confirmations: confirmations.filter((c) => c.endAtMs <= start),
  };
  const postWakeConfirmations = confirmations.filter((c) => c.startAtMs >= end);
  return {
    conflicts,
    closed: {
      ...old,
      closedAtMs: start,
      lifecycle: 'closed' as const,
      ...(previousReview ? { reviewBoundary: previousReview } : {}),
      unknownIntervals: previousUnknown,
      session: endedSession(old, start, numbered(previous)),
      updatedAtMs: now,
    },
    segments: next,
    unknown: nextUnknown,
    confirmations: postWakeConfirmations,
  };
}
