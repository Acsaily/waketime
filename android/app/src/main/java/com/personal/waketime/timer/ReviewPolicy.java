package com.personal.waketime.timer;

import org.json.JSONObject;
import org.json.JSONException;

/** Pure projection of the safety boundary. Never invents a sleep or closes a cycle. */
final class ReviewPolicy {
    private ReviewPolicy() {}

    static boolean freezeIfDue(TimerState s, long wall, long mono, String boot) {
        if (s.cycleId.isEmpty() || "needs-review".equals(s.lifecycle) || !s.maintenanceOperationId.isEmpty()) return false;
        long limit = s.limitAtMs > 0L ? s.limitAtMs : s.wakeAtMs + TimerMath.DAY_MS;
        boolean trusted = boot.equals(s.bootId) && s.lastMonoMs > 0L && mono >= s.lastMonoMs;
        long observed = trusted ? s.lastWallMs + (mono - s.lastMonoMs) : wall;
        // A same-boot anomaly still has a trustworthy elapsed-time anchor;
        // freeze on the computed boundary, not on a jumped wall clock. When
        // the anchor itself is missing or regressed, require review.
        boolean uncertain = !trusted && s.lastWallMs > 0L && (wall < s.lastWallMs || (boot.equals(s.bootId) && mono < s.lastMonoMs));
        if (observed < limit && !uncertain) return false;
        long boundary = uncertain ? Math.max(s.wakeAtMs, s.lastWallMs) : limit;
        for (TimerState.Segment part : s.segments) {
            boundary = Math.max(boundary, part.isOpen() ? part.startAtMs : part.endAtMs);
        }
        s.blockedDuringNap = s.isNapping();
        for (TimerState.Segment part : s.segments) {
            if (part.isOpen()) {
                part.endAtMs = boundary;
                // Historical closure does not pretend to have a monotonic anchor.
                part.endMonoMs = 0L;
            }
        }
        s.status = TimerState.STATUS_ENDED;
        s.lifecycle = "needs-review";
        s.limitAtMs = limit;
        s.blockedAtMs = boundary;
        if (uncertain) s.clockAnomaly = true;
        s.unknownIntervals.put(unknown(s.cycleId, boundary, uncertain ? "clock-uncertain" : "missed-recording"));
        return true;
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
