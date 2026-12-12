package com.personal.waketime.timer;

/**
 * 纯时间计算，不依赖 Android，方便 JVM 单测。
 * 约定：targetAt = 入睡时刻 + 24h（等价于醒来时刻 + 清醒预算）。
 */
public final class TimerMath {
    public static final long DAY_MS = 86_400_000L;

    private TimerMath() {}

    public static long targetAt(long sleepAtMs) {
        return sleepAtMs + DAY_MS;
    }

    public static long budgetMs(long sleepDurationMs) {
        return Math.max(0L, DAY_MS - Math.max(0L, sleepDurationMs));
    }

    /** 正数=剩余，负数=已超出。 */
    public static long remainingMs(long targetAtMs, long nowMs) {
        return targetAtMs - nowMs;
    }

    /** A repository read has one elapsed-time projection at its sampled wall time. */
    private static long effectiveNow(TimerState state, long nowMs) {
        if (state.observedTimelineMs > 0L && state.observedWallMs > 0L
                && detectClockAnomaly(state.observedWallMs, state.observedTimelineMs))
            return state.observedTimelineMs;
        return nowMs;
    }

    /** 在 wake..now 范围内累计补觉，旧备注从不参与分类推断。 */
    public static long napMs(TimerState state, long nowMs) {
        return napMsAt(state, effectiveNow(state, nowMs));
    }

    private static long napMsAt(TimerState state, long nowMs) {
        long total = 0L;
        for (TimerState.Segment segment : state.segments) {
            if (!TimerState.CATEGORY_SLEEP.equals(segment.category)) continue;
            long start = Math.max(state.wakeAtMs, segment.startAtMs);
            long end = Math.min(nowMs, segment.isOpen() ? nowMs : segment.endAtMs);
            total += Math.max(0L, end - start);
        }
        return Math.min(Math.max(0L, nowMs - state.wakeAtMs), total);
    }

    public static long unknownMs(TimerState state, long nowMs) {
        return unknownMsAt(state, effectiveNow(state, nowMs));
    }

    private static long unknownMsAt(TimerState state, long nowMs) {
        return unionMs(unknownSpans(state, nowMs), state.wakeAtMs);
    }

    private static java.util.List<long[]> unknownSpans(TimerState state, long nowMs) {
        java.util.List<long[]> spans = new java.util.ArrayList<>();
        for (int i = 0; i < state.unknownIntervals.length(); i++) {
            org.json.JSONObject u = state.unknownIntervals.optJSONObject(i);
            if (u == null) continue;
            long start = Math.max(state.wakeAtMs, u.optLong("startAtMs"));
            long end = Math.min(nowMs, u.isNull("endAtMs") ? nowMs : u.optLong("endAtMs"));
            if (end > start) spans.add(new long[] { start, end });
        }
        if (TimerState.STATUS_ENDED.equals(state.status) && "active".equals(state.lifecycle)) {
            long stopped = ReviewPolicy.lastFact(state);
            if (nowMs > stopped) spans.add(new long[]{stopped, nowMs});
        }
        return spans;
    }

    private static long unionMs(java.util.List<long[]> spans, long wakeAtMs) {
        spans.sort(java.util.Comparator.comparingLong(s -> s[0]));
        long end = wakeAtMs;
        long total = 0L;
        for (long[] span : spans) {
            total += Math.max(0L, span[1] - Math.max(end, span[0]));
            end = Math.max(end, span[1]);
        }
        return total;
    }

    /** 实际清醒包含暂停空档，但排除补觉；补觉不会挪动 targetAt。 */
    public static long awakeMs(TimerState state, long nowMs) {
        long effective = effectiveNow(state, nowMs);
        if ("needs-review".equals(state.lifecycle) && state.blockedAtMs > 0L)
            effective = Math.max(effective, state.blockedAtMs);
        long spanMs = Math.max(0L, effective - state.wakeAtMs);
        // Legacy sleep-only overlap retains the old arithmetic; when unknown
        // attribution exists, its union with sleep must not be double deducted.
        if (state.unknownIntervals.length() == 0 && !TimerState.STATUS_ENDED.equals(state.status)) return Math.max(0L, spanMs - napMsAt(state, effective));
        java.util.List<long[]> excluded = unknownSpans(state, effective);
        for (TimerState.Segment segment : state.segments) {
            if (!TimerState.CATEGORY_SLEEP.equals(segment.category)) continue;
            long start = Math.max(state.wakeAtMs, segment.startAtMs);
            long end = Math.min(effective, segment.isOpen() ? effective : segment.endAtMs);
            if (end > start) excluded.add(new long[]{start, end});
        }
        return Math.max(0L, spanMs - unionMs(excluded, state.wakeAtMs));
    }

    public static long totalSleepMs(TimerState state, long nowMs) {
        return Math.max(0L, state.wakeAtMs - state.sleepAtMs) + napMs(state, nowMs);
    }

    /** 墙钟走了 60 分钟、单调钟只走了 0 分钟 → 系统时间被改过。 */
    public static boolean detectClockAnomaly(long wallDeltaMs, long monoDeltaMs) {
        return Math.abs(wallDeltaMs - monoDeltaMs) > 5_000L;
    }
}
