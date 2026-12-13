package com.personal.waketime.timer;

import android.app.Service;
import android.content.Intent;
import android.content.ContextWrapper;
import android.content.SharedPreferences;

import com.personal.waketime.WakeTimerPlugin;

import org.junit.Before;
import org.junit.Test;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.*;

/** Real service dispatch and repository; replace only Android surfaces, clock and disk. */
public class TimerServiceTest {
    private static final class Disk implements TimerRepository.KeyValueStore {
        String value;
        int writes;
        boolean uncertain;
        boolean reachedDisk;
        @Override public String get(String key, String fallback) { return value == null ? fallback : value; }
        @Override public void put(String key, String json) {
            writes++;
            if (!uncertain || reachedDisk) value = json;
            if (uncertain) throw new TimerRepository.UncertainWriteException("synthetic failure");
        }
    }
    private static final class Clock implements TimerRepository.Clock {
        long elapsed = 3600000L;
        long wallLead;
        @Override public long monoMs() { return elapsed; }
        @Override public long wallMs() { return 1790000000000L + elapsed + wallLead; }
        @Override public String bootId() { return "test"; }
    }
    private final Disk disk = new Disk();
    private final Clock clock = new Clock();
    private final TimerRepository repo = new TimerRepository(disk, clock);
    private final List<String> events = new ArrayList<>();
    private int promotions;
    private int publications;
    private int reads;
    private int failLookup;
    private boolean failPublish;
    private TimerState promoted;
    private String message;
    private final TimerService service = new TimerService() {
        @Override TimerRepository repository() {
            if (++reads == failLookup) throw new IllegalStateException("private detail");
            return repo;
        }
        @Override void promote(TimerState state) { promotions++; promoted = state; }
        @Override void publish(TimerState state) {
            if (failPublish) throw new IllegalStateException("private detail");
            publications++;
        }
        @Override void showMessage(String value) { message = value; }
        @Override void trace(Action action, Result result, long revision) {
            events.add(action + " " + result + " " + revision);
        }
    };

    @Before public void start() {
        repo.startCycle("synthetic", clock.wallMs() - 28800000L, clock.wallMs());
        clock.elapsed += 60000L;
    }

    private int send(String action) {
        return service.onStartCommand(new Intent() {
            @Override public String getAction() { return action; }
        }, 0, 1);
    }

    @Test public void preferencesExceptionDuringCommitAlsoLocksFurtherWrites() {
        // An Editor can throw instead of returning false. Use the real storage adapter.
        SharedPreferences prefs = (SharedPreferences) Proxy.newProxyInstance(
                getClass().getClassLoader(), new Class<?>[]{SharedPreferences.class, SharedPreferences.Editor.class},
                (proxy, method, args) -> {
                    switch (method.getName()) {
                        case "getString": return disk.value;
                        case "edit": case "putString": return proxy;
                        case "commit": throw new IllegalStateException("private detail");
                        default: throw new AssertionError(method);
                    }
                });
        TimerEnv.PrefsStore store = new TimerEnv.PrefsStore(new ContextWrapper(null) {
            @Override public SharedPreferences getSharedPreferences(String name, int mode) { return prefs; }
        });
        TimerRepository androidRepo = new TimerRepository(store, clock);
        assertThrows(TimerRepository.UncertainWriteException.class, () -> androidRepo.lap("", "notification"));
        assertThrows(IllegalStateException.class, androidRepo::getState);
    }

    @Test public void failedLapStopsRatherThanReadingThePoisonedRepository() {
        String before = disk.value;
        disk.uncertain = true;
        assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_LAP));
        service.tick();
        assertEquals(1, reads);
        assertEquals(1, promotions);
        assertEquals(0, publications);
        assertTrue(message.contains("重新打开"));
        assertEquals(before, disk.value);
        assertEquals(2, disk.writes);
        assertThrows(IllegalStateException.class, repo::getState);
        assertEquals(List.of("LAP RECEIVED -1", "LAP READY 1", "LAP WRITE_UNCERTAIN 1"), events);
    }

    @Test public void uncertainWriteThatReachedDiskIsNotRetried() {
        disk.uncertain = disk.reachedDisk = true;
        assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_LAP));
        disk.uncertain = false;
        assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_LAP));
        assertEquals(2, disk.writes);
        assertEquals(2, new TimerRepository(disk, clock).getState().segments.size());
        assertTrue(events.contains("LAP READ_FAILED -1"));
        assertFalse(events.contains("LAP COMMITTED 2"));
    }

    @Test public void oneLapClosesExactlyOneAndLeavesOneOpenAfterReload() {
        long before = repo.getState().revision;
        assertEquals(Service.START_STICKY, send(TimerService.ACTION_LAP));
        assertEquals(1, promotions);
        assertEquals(1, publications);
        assertEquals(List.of("LAP RECEIVED -1", "LAP READY 1", "LAP COMMITTED 2"), events);
        TimerState saved = new TimerRepository(disk, clock).getState();
        assertEquals(before + 1, saved.revision);
        assertEquals(2, saved.segments.size());
        assertEquals("notification", saved.segments.get(0).source);
        assertEquals(clock.wallMs(), saved.segments.get(0).endAtMs);
        assertEquals(clock.wallMs(), saved.openSegment().startAtMs);
        assertTrue(saved.segments.get(1).isOpen());
        send(TimerService.ACTION_LAP);
        assertTrue(events.contains("LAP UNCHANGED 2"));
        assertEquals(2, disk.writes);
    }

    @Test public void tickerAfterUncertainNotificationWriteStopsWithoutRereadCrash() {
        assertEquals(Service.START_STICKY, service.onStartCommand(null, 0, 1));
        service.tick();
        assertTrue(events.isEmpty());
        assertEquals(2, publications);
        disk.uncertain = true;
        assertThrows(TimerRepository.UncertainWriteException.class, () -> repo.lap("", "notification"));
        service.tick();
        service.tick();
        assertEquals(List.of("REFRESH READ_FAILED -1"), events);
        assertEquals(2, publications);
        assertEquals(2, disk.writes);
    }

    @Test public void failedColdReadStillPromotesAndStopsBeforeDispatch() {
        failLookup = 1;
        assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_LAP));
        assertEquals(1, promotions);
        assertEquals(1, disk.writes);
        assertFalse(message.contains("private detail"));
        assertEquals(List.of("LAP RECEIVED -1", "LAP READ_FAILED -1"), events);
    }

    @Test public void failedPostActionReadDoesNotReplayOrMisreportTheCommit() {
        failLookup = 2;
        assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_LAP));
        service.tick();
        assertEquals(2, disk.writes);
        assertEquals(0, publications);
        assertEquals(List.of("LAP RECEIVED -1", "LAP READY 1", "LAP COMMITTED 2", "LAP READ_FAILED -1"), events);
    }

    @Test public void staleLapWhileNappingIsRejectedAndEndNapStillWorks() {
        repo.startNap();
        clock.elapsed += 30000L;
        String before = disk.value;
        assertEquals(Service.START_STICKY, send(TimerService.ACTION_LAP));
        assertTrue(events.contains("LAP REJECTED 2"));
        assertEquals(before, disk.value);
        assertEquals(Service.START_STICKY, send(TimerService.ACTION_END_NAP));
        assertFalse(repo.getState().isNapping());
        assertEquals(3, disk.writes);
        send(TimerService.ACTION_END_NAP);
        assertEquals(3, disk.writes);
    }

    @Test public void endStopsAndStaleLapDoesNotResume() {
        assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_END));
        assertEquals(TimerState.STATUS_ENDED, repo.getState().status);
        assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_LAP));
        assertEquals(2, promotions);
        assertNull(promoted); // Cold start from a stale action must not re-offer controls.
        assertTrue(events.contains("LAP REJECTED 2"));
        assertEquals(2, disk.writes);
    }

    @Test public void notificationFailureAfterSuccessfulSaveIsNotALapRejection() {
        failPublish = true;
        assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_LAP));
        service.tick();
        assertEquals(2, disk.writes);
        assertFalse(message.contains("private detail"));
        assertEquals(List.of("LAP RECEIVED -1", "LAP READY 1", "LAP COMMITTED 2", "LAP NOTIFY_FAILED 2"), events);
    }

    private final class Window extends WakeTimerPlugin implements AutoCloseable {
        final List<Long> revisions = new ArrayList<>();
        boolean broken;
        @Override protected void emitNotificationChange() {
            if (broken) throw new IllegalStateException("detached webview");
            revisions.add(new TimerRepository(disk, clock).getState().revision);
        }
        public void close() { handleOnDestroy(); }
    }

    @Test public void openWindowSeesEachCommittedLapOnceAndNoRefreshOrRejectedAction() {
        try (Window window = new Window()) {
            window.load();
            send(TimerService.ACTION_START);
            service.tick();
            send(TimerService.ACTION_END_NAP);
            send(TimerService.ACTION_LAP);
            send(TimerService.ACTION_LAP); // same instant: no change
            clock.elapsed += 4L;
            send(TimerService.ACTION_LAP);
            assertEquals(List.of(2L, 3L), window.revisions);
            assertEquals(3, repo.getState().segments.size());
            assertEquals("notification", repo.getState().segments.get(1).source);
            clock.elapsed += 1000L;
            disk.uncertain = true;
            send(TimerService.ACTION_LAP);
            assertEquals(List.of(2L, 3L), window.revisions);
        }
    }

    @Test public void wallAtLimitCanReadEarlyThenServiceTickSignalsOneDurableFreeze() throws Exception {
        try (Window window = new Window()) {
            window.load();
            send(TimerService.ACTION_START);
            long limit = repo.getState().limitAtMs;
            clock.wallLead = 3823;
            clock.elapsed += limit - clock.wallMs();
            TimerState early = repo.getState();
            assertEquals(limit, early.observedWallMs());
            assertEquals(limit - 3823, early.observedTimelineMs());
            assertFalse(early.clockAnomaly);
            assertEquals("running", early.status);
            clock.elapsed += 3822;
            service.tick();
            assertTrue(window.revisions.isEmpty());
            clock.elapsed++;
            service.tick();
            TimerState frozen = TimerState.fromJson(disk.value);
            assertEquals("needs-review", frozen.lifecycle);
            assertEquals(limit, frozen.segments.get(0).endAtMs);
            assertEquals(limit, frozen.unknownIntervals.getJSONObject(0).getLong("startAtMs"));
            assertEquals(List.of(2L), window.revisions);
            clock.elapsed += 60000L;
            send(TimerService.ACTION_START);
            service.tick();
            assertEquals(List.of(2L), window.revisions);
            assertEquals(2, disk.writes);
        }
    }

    @Test public void napFreezeOnServiceEntrySignalsEvenIfNotificationDisplayFails() {
        try (Window window = new Window()) {
            window.load();
            repo.startNap();
            clock.elapsed += TimerMath.DAY_MS;
            failPublish = true;
            assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_START));
            assertTrue(repo.getState().blockedDuringNap);
            assertEquals(List.of(3L), window.revisions);
        }
    }

    @Test public void uncertainFreezeIsNotAnnouncedAsCommitted() {
        try (Window window = new Window()) {
            window.load();
            send(TimerService.ACTION_START);
            clock.elapsed += TimerMath.DAY_MS;
            disk.uncertain = true;
            service.tick();
            service.tick();
            assertTrue(window.revisions.isEmpty());
            assertEquals(2, disk.writes);
            assertEquals(List.of("REFRESH WRITE_UNCERTAIN -1"), events);
        }
    }

    @Test public void endingNapAndTimerReachOnlyTheAttachedWindow() {
        repo.startNap();
        clock.elapsed += 60000L;
        Window old = new Window();
        old.load();
        try (Window window = new Window()) {
            window.load();
            old.close();
            send(TimerService.ACTION_END_NAP);
            clock.elapsed += 1000L;
            send(TimerService.ACTION_END);
            assertEquals(List.of(3L, 4L), window.revisions);
            assertTrue(old.revisions.isEmpty());
        } finally { old.close(); }
    }

    @Test public void bridgeAndNotificationFailuresCannotTurnACommitIntoARejection() {
        try (Window broken = new Window(); Window live = new Window()) {
            broken.broken = true;
            broken.load();
            live.load();
            failPublish = true;
            assertEquals(Service.START_NOT_STICKY, send(TimerService.ACTION_LAP));
            assertEquals(List.of(2L), live.revisions);
            assertTrue(events.contains("LAP COMMITTED 2"));
            assertFalse(events.contains("LAP REJECTED 1"));
            assertEquals(2, disk.writes);
        }
    }

    @Test public void notificationBetweenEditorReadAndWriteInvalidatesBothCommands() {
        send(TimerService.ACTION_LAP);
        TimerState preview = repo.getState();
        String first = preview.segments.get(0).id, second = preview.openSegment().id;
        clock.elapsed += 4000L;
        send(TimerService.ACTION_LAP);
        String committed = disk.value;
        assertThrows(IllegalStateException.class, () -> repo.setSegmentDetails(second, "old", "work", preview.revision));
        assertThrows(IllegalStateException.class, () -> repo.mergeSegments(first, second, "work", preview.revision));
        assertEquals(committed, disk.value);
        assertEquals(3, disk.writes);
        TimerState edited = repo.setSegmentDetails(second, "current", "work", repo.getState().revision);
        assertEquals("current", edited.segments.get(1).note);
        assertEquals("notification", edited.segments.get(1).source);
    }

    @Test public void maintenanceRejectsNotificationWrites() {
        TimerState state = repo.getState();
        repo.replaceStateIfUnchanged(state.revision, state.toJson(), "synthetic");
        String before = disk.value;
        assertEquals(Service.START_STICKY, send(TimerService.ACTION_LAP));
        assertTrue(events.contains("LAP REJECTED 2"));
        assertEquals(before, disk.value);
    }
}
