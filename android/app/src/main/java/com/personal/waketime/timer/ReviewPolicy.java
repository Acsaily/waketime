package com.personal.waketime.timer;

import org.json.JSONObject;
import org.json.JSONException;

/** Pure projection of the safety boundary. Never invents a sleep or closes a cycle. */
final class ReviewPolicy {
    private ReviewPolicy() {}

    static boolean sameBoot(TimerState s, String boot) {
        return boot != null && !boot.isEmpty() && !"unknown".equals(boot) && boot.equals(s.bootId);
    }

    private static long lastTimeline(TimerState s) {
        if (s.lastTimelineMs > 0L) return s.lastTimelineMs;
        // Older states had only wall time. Where possible recover the timeline
        // at the last commit from the original open segment's elapsed anchor.
        TimerState.Segment open = s.openSegment();
        if (open != null && open.startMonoMs > 0L && s.lastMonoMs >= open.startMonoMs)
            return open.startAtMs + s.lastMonoMs - open.startMonoMs;
        // A paused legacy state may still carry a trustworthy session anchor.
        if (s.sessionStartedMonoMs > 0L && s.lastMonoMs >= s.sessionStartedMonoMs)
            return s.sessionStartedAtMs + s.lastMonoMs - s.sessionStartedMonoMs;
        return s.lastWallMs;
    }

    static long lastFact(TimerState s) {
        long boundary = s.wakeAtMs;
        for (TimerState.Segment part : s.segments)
            boundary = Math.max(boundary, part.isOpen() ? part.startAtMs : part.endAtMs);
        for (int i = 0; i < s.unknownIntervals.length(); i++) {
            JSONObject u = s.unknownIntervals.optJSONObject(i);
            if (u != null) boundary = Math.max(boundary, u.isNull("endAtMs") ? u.optLong("startAtMs") : u.optLong("endAtMs"));
        }
        return boundary;
    }

    private static boolean trusted(TimerState s, long mono, String boot) {
        return sameBoot(s, boot) && s.lastMonoMs > 0L && lastTimeline(s) > 0L && mono >= s.lastMonoMs;
    }

    static boolean uncertain(TimerState s, long wall, long mono, String boot) {
        if (trusted(s, mono, boot)) return false;
        if (sameBoot(s, boot) && s.lastMonoMs > 0L && mono < s.lastMonoMs) return true;
        long last = lastTimeline(s);
        // Without a trustworthy elapsed anchor, do not extend a known
        // timeline past a detected discrepancy or before its recorded facts.
        return wall < Math.max(lastFact(s), Math.max(last, s.lastWallMs))
                || (s.lastWallMs > 0L && last > 0L && TimerMath.detectClockAnomaly(s.lastWallMs, last))
                || (s.lastTimelineMs == 0L && s.clockAnomaly);
    }

    static long timelineAt(TimerState s, long wall, long mono, String boot) {
        if (s.cycleId.isEmpty()) return wall;
        if (trusted(s, mono, boot)) return Math.max(lastFact(s), lastTimeline(s) + mono - s.lastMonoMs);
        if (uncertain(s, wall, mono, boot)) return Math.max(lastFact(s), lastTimeline(s));
        return wall;
    }

    static boolean clockAnomaly(TimerState s, long wall, long mono, String boot) {
        return uncertain(s, wall, mono, boot)
                || (sameBoot(s, boot) && s.lastWallMs > 0L && s.lastMonoMs > 0L
                    && TimerMath.detectClockAnomaly(wall - s.lastWallMs, mono - s.lastMonoMs));
    }

    static boolean freezeIfDue(TimerState s, long wall, long mono, String boot) {
        if (s.cycleId.isEmpty() || "needs-review".equals(s.lifecycle) || !s.maintenanceOperationId.isEmpty()) return false;
        long limit = s.limitAtMs > 0L ? s.limitAtMs : s.wakeAtMs + TimerMath.DAY_MS;
        boolean uncertain = uncertain(s, wall, mono, boot);
        long observed = timelineAt(s, wall, mono, boot);
        if (observed < limit && !uncertain) return false;
        long cutoff = uncertain ? Math.min(observed, limit) : limit;
        long boundary = Math.max(lastFact(s), cutoff);
        String reason = uncertain ? "clock-uncertain" : "missed-recording";
        s.blockedDuringNap = s.isNapping();
        for (java.util.Iterator<TimerState.Segment> it = s.segments.iterator(); it.hasNext();) {
            TimerState.Segment part = it.next();
            if (part.isOpen()) {
                if (part.startAtMs >= cutoff && part.note.isEmpty() && "inferred".equals(part.confirmation)) {
                    // No elapsed fact exists for this inferred zero-length tail.
                    // The nap intent was retained above even when there is no segment.
                    it.remove();
                } else {
                    part.endAtMs = Math.max(part.startAtMs, cutoff);
                    // Historical closure does not pretend to have a monotonic anchor.
                    part.endMonoMs = 0L;
                }
            }
        }
        // Beyond the automatic cutoff only closed facts and already unknown
        // ranges own time. Preserve later facts without filling intervening gaps.
        java.util.List<long[]> covered = new java.util.ArrayList<>();
        for (TimerState.Segment part : s.segments)
            covered.add(new long[]{part.startAtMs, part.endAtMs});
        for (int i = 0; i < s.unknownIntervals.length(); i++) {
            JSONObject u = s.unknownIntervals.optJSONObject(i);
            if (u != null) covered.add(new long[]{u.optLong("startAtMs"), u.isNull("endAtMs") ? boundary : u.optLong("endAtMs")});
        }
        covered.sort(java.util.Comparator.comparingLong(span -> span[0]));
        long cursor = TimerState.STATUS_ENDED.equals(s.status) ? Math.min(cutoff, lastFact(s)) : cutoff;
        for (long[] span : covered) {
            if (span[1] <= cursor) continue;
            if (span[0] > cursor) addClosedUnknown(s, cursor, span[0], reason);
            cursor = span[1];
        }
        if (cursor < boundary) addClosedUnknown(s, cursor, boundary, reason);
        s.status = TimerState.STATUS_ENDED;
        s.lifecycle = "needs-review";
        s.limitAtMs = limit;
        s.blockedAtMs = boundary;
        if (uncertain) s.clockAnomaly = true;
        s.unknownIntervals.put(unknown(s.cycleId, boundary, reason));
        return true;
    }

    private static void addClosedUnknown(TimerState s, long start, long end, String reason) {
        try {
            s.unknownIntervals.put(unknown(s.cycleId, start, reason).put("endAtMs", end));
        } catch (JSONException failure) {
            throw new IllegalStateException(failure);
        }
    }

    static JSONObject unknown(String cycleId, long start, String reason) {
        try {
            return new JSONObject().put("id", cycleId + ":unknown:" + start)
                    .put("cycleId", cycleId).put("startAtMs", start)
                    .put("endAtMs", JSONObject.NULL).put("reason", reason);
        } catch (JSONException failure) {
            throw new IllegalStateException(failure);
        }
    }
}
