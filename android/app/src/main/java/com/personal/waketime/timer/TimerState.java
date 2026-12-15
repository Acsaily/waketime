package com.personal.waketime.timer;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** 原生侧持有的"当前周期 + 段"状态，可 JSON 序列化后存 SharedPreferences。 */
public final class TimerState {
    public static final String STATUS_IDLE = "idle";
    public static final String STATUS_RUNNING = "running";
    public static final String STATUS_ENDED = "ended";
    public static final String CATEGORY_WORK = "work";
    public static final String CATEGORY_DAILY = "daily";
    public static final String CATEGORY_SLEEP = "sleep";
    public static final String CATEGORY_UNCLASSIFIED = "unclassified";

    public static boolean isCategory(String category) {
        // 动态类别只保存稳定 ID；名称/停用状态由 JS 的持久化目录维护。
        return category != null && category.matches("[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}");
    }

    public static String categoryOrDefault(String category) {
        return isCategory(category) ? category : CATEGORY_UNCLASSIFIED;
    }

    public static final class Segment {
        public String id = "";
        public int seq;
        public long startAtMs;
        public long startMonoMs;
        public long endAtMs;      // 0 表示还没结束
        public long endMonoMs;
        public String note = "";
        public String category = CATEGORY_UNCLASSIFIED;
        public String source = "app";
        public boolean backfilled;
        public String splitFromId = "";
        public String origin = "legacy";
        public String confirmation = "legacy";

        public boolean isOpen() {
            return endAtMs == 0L;
        }

        public JSONObject toJson() throws JSONException {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("seq", seq);
            o.put("startAtMs", startAtMs);
            o.put("startMonoMs", startMonoMs);
            o.put("endAtMs", endAtMs);
            o.put("endMonoMs", endMonoMs);
            o.put("note", note);
            o.put("category", categoryOrDefault(category));
            o.put("source", source);
            o.put("origin", origin);
            o.put("confirmation", confirmation);
            if (backfilled) o.put("backfilled", true);
            if (!splitFromId.isEmpty()) o.put("splitFromId", splitFromId);
            return o;
        }

        public static Segment fromJson(JSONObject o) {
            Segment s = new Segment();
            s.id = o.optString("id", "");
            s.seq = o.optInt("seq", 0);
            s.startAtMs = o.optLong("startAtMs", 0L);
            s.startMonoMs = o.optLong("startMonoMs", 0L);
            s.endAtMs = o.optLong("endAtMs", 0L);
            s.endMonoMs = o.optLong("endMonoMs", 0L);
            s.note = o.optString("note", "");
            s.category = categoryOrDefault(o.optString("category", CATEGORY_UNCLASSIFIED));
            s.source = o.optString("source", "app");
            s.origin = o.optString("origin", "legacy");
            s.confirmation = o.optString("confirmation", "legacy");
            s.backfilled = o.optBoolean("backfilled", false);
            s.splitFromId = o.optString("splitFromId", "");
            return s;
        }
    }

    public String cycleId = "";
    public long sleepAtMs;
    public long wakeAtMs;
    public long targetAtMs;
    public String status = STATUS_IDLE;
    public String sessionId = "";
    public long sessionStartedAtMs;
    public long sessionStartedMonoMs;
    public String bootId = "";
    public boolean notificationsEnabled = true;
    public boolean clockAnomaly = false;
    public long lastWallMs;
    public long lastMonoMs;
    // Wall time is the clock sample used to detect a jump. The timeline anchor
    // is elapsed-time based on the same boot and must not be reset by that jump.
    public long lastTimelineMs;
    // Read-only live projection; never persisted or included in portable state.
    long observedWallMs;
    long observedTimelineMs;
    public long observedTimelineMs() { return observedTimelineMs; }
    public long observedWallMs() { return observedWallMs; }
    public final List<Segment> segments = new ArrayList<>();
    public String lifecycle = "active";
    public long limitAtMs;
    public long blockedAtMs;
    public boolean blockedDuringNap;
    public JSONArray unknownIntervals = new JSONArray();
    public JSONArray confirmations = new JSONArray();
    public long revision;
    public String maintenanceOperationId = "";
    public String completedOperationId = "";

    public Segment openSegment() {
        for (int i = segments.size() - 1; i >= 0; i--) {
            if (segments.get(i).isOpen()) return segments.get(i);
        }
        return null;
    }

    public boolean isNapping() {
        Segment open = openSegment();
        return STATUS_RUNNING.equals(status) && open != null && CATEGORY_SLEEP.equals(open.category);
    }

    /** 补觉是睡眠，不作为清醒计次。 */
    public int closedCount() {
        int n = 0;
        for (Segment s : segments) {
            if (!s.isOpen() && !CATEGORY_SLEEP.equals(s.category)) n++;
        }
        return n;
    }

    public void renumberSegments() {
        for (int i = 0; i < segments.size(); i++) segments.get(i).seq = i + 1;
    }

    /** 旧版漏掉的起床空档单独补齐，绝不挪用首段备注/类别。 */
    public boolean repairWakeGap() {
        if (cycleId.isEmpty() || wakeAtMs <= 0L || segments.isEmpty()) return false;
        String gapId = cycleId + ":wake-gap";
        Segment earliest = segments.get(0);
        int earliestIndex = 0;
        for (int i = 0; i < segments.size(); i++) {
            Segment segment = segments.get(i);
            if (gapId.equals(segment.id)) return false;
            if (segment.startAtMs < earliest.startAtMs) {
                earliest = segment;
                earliestIndex = i;
            }
        }
        if (earliest.startAtMs <= wakeAtMs) return false;
        for (int i = 0; i < unknownIntervals.length(); i++) {
            JSONObject u = unknownIntervals.optJSONObject(i);
            if (u != null && u.optLong("startAtMs") < earliest.startAtMs
                    && (u.isNull("endAtMs") || u.optLong("endAtMs") > wakeAtMs)) return false;
        }
        Segment gap = new Segment();
        gap.id = gapId;
        gap.startAtMs = wakeAtMs;
        gap.endAtMs = earliest.startAtMs;
        // 旧空档可能早于本次开机；0 表示没有可信的单调钟起点。
        gap.endMonoMs = earliest.startMonoMs;
        gap.note = "起床后未记录（补齐）";
        gap.origin = "system-gap";
        gap.confirmation = "inferred";
        segments.add(earliestIndex, gap);
        renumberSegments();
        return true;
    }

    public String toJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("stateVersion", 2);
            o.put("lifecycle", lifecycle);
            o.put("limitAtMs", limitAtMs);
            o.put("blockedAtMs", blockedAtMs);
            o.put("blockedDuringNap", blockedDuringNap);
            o.put("unknownIntervals", unknownIntervals);
            o.put("confirmations", confirmations);
            o.put("revision", revision);
            o.put("maintenanceOperationId", maintenanceOperationId);
            o.put("completedOperationId", completedOperationId);
            o.put("cycleId", cycleId);
            o.put("sleepAtMs", sleepAtMs);
            o.put("wakeAtMs", wakeAtMs);
            o.put("targetAtMs", targetAtMs);
            o.put("status", status);
            o.put("sessionId", sessionId);
            o.put("sessionStartedAtMs", sessionStartedAtMs);
            o.put("sessionStartedMonoMs", sessionStartedMonoMs);
            o.put("bootId", bootId);
            o.put("notificationsEnabled", notificationsEnabled);
            o.put("clockAnomaly", clockAnomaly);
            o.put("lastWallMs", lastWallMs);
            o.put("lastMonoMs", lastMonoMs);
            o.put("lastTimelineMs", lastTimelineMs);
            JSONArray arr = new JSONArray();
            for (Segment s : segments) arr.put(s.toJson());
            o.put("segments", arr);
            return o.toString();
        } catch (JSONException e) {
            throw new RuntimeException("TimerState 序列化失败", e);
        }
    }

    public static TimerState fromJson(String json) {
        if (json == null || json.trim().isEmpty()) return null;
        try {
            JSONObject o = new JSONObject(json);
            if (!o.has("status") || !o.has("cycleId") || o.optJSONArray("segments") == null) return null;
            if (o.optInt("stateVersion", 1) > 2) throw new IllegalStateException("计时数据来自较新版本");
            TimerState s = new TimerState();
            s.lifecycle = o.optString("lifecycle", "active");
            JSONObject boundary = o.optJSONObject("reviewBoundary");
            s.limitAtMs = boundary != null ? boundary.optLong("limitAtMs") : o.optLong("limitAtMs");
            s.blockedAtMs = boundary != null ? boundary.optLong("blockedAtMs") : o.optLong("blockedAtMs");
            s.blockedDuringNap = boundary != null ? boundary.optBoolean("blockedDuringNap") : o.optBoolean("blockedDuringNap");
            if (boundary != null && boundary.optJSONArray("confirmations") != null) s.confirmations = boundary.optJSONArray("confirmations");
            if (o.optJSONArray("unknownIntervals") != null) s.unknownIntervals = o.optJSONArray("unknownIntervals");
            if (o.optJSONArray("confirmations") != null) s.confirmations = o.optJSONArray("confirmations");
            s.revision = o.optLong("revision");
            s.maintenanceOperationId = o.optString("maintenanceOperationId", "");
            s.completedOperationId = o.optString("completedOperationId", "");
            s.cycleId = o.optString("cycleId", "");
            s.sleepAtMs = o.optLong("sleepAtMs", 0L);
            s.wakeAtMs = o.optLong("wakeAtMs", 0L);
            s.targetAtMs = o.optLong("targetAtMs", 0L);
            s.status = o.optString("status", STATUS_IDLE);
            s.sessionId = o.optString("sessionId", "");
            s.sessionStartedAtMs = o.optLong("sessionStartedAtMs", 0L);
            s.sessionStartedMonoMs = o.optLong("sessionStartedMonoMs", 0L);
            s.bootId = o.optString("bootId", "");
            s.notificationsEnabled = o.optBoolean("notificationsEnabled", true);
            s.clockAnomaly = o.optBoolean("clockAnomaly", false);
            s.lastWallMs = o.optLong("lastWallMs", 0L);
            s.lastMonoMs = o.optLong("lastMonoMs", 0L);
            s.lastTimelineMs = o.optLong("lastTimelineMs", 0L);
            JSONArray arr = o.optJSONArray("segments");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject so = arr.optJSONObject(i);
                    if (so != null) s.segments.add(Segment.fromJson(so));
                }
            }
            if (!STATUS_IDLE.equals(s.status) && !STATUS_RUNNING.equals(s.status) && !STATUS_ENDED.equals(s.status)) return null;
            if (!"active".equals(s.lifecycle) && !"needs-review".equals(s.lifecycle) && !"closed".equals(s.lifecycle)) return null;
            if (STATUS_IDLE.equals(s.status) && (!s.cycleId.isEmpty() || !s.segments.isEmpty())) return null;
            if (!STATUS_IDLE.equals(s.status) && (s.cycleId.isEmpty() || s.sessionId.isEmpty() || s.wakeAtMs <= s.sleepAtMs)) return null;
            return s;
        } catch (JSONException e) {
            return null;
        }
    }
}
