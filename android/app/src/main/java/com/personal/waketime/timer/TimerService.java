package com.personal.waketime.timer;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import androidx.annotation.Nullable;
import androidx.core.app.RemoteInput;
import androidx.core.content.ContextCompat;

import com.personal.waketime.BuildConfig;

import java.util.concurrent.CopyOnWriteArraySet;

/** 前台计时通知：亮屏每秒刷新，灭屏停更。通知动作只交给原生仓库一次。 */
public class TimerService extends Service {
    public static final String ACTION_START = "com.personal.waketime.action.START";
    public static final String ACTION_REFRESH = "com.personal.waketime.action.REFRESH";
    public static final String ACTION_LAP = "com.personal.waketime.action.LAP";
    public static final String ACTION_END = "com.personal.waketime.action.END";
    public static final String ACTION_END_NAP = "com.personal.waketime.action.END_NAP";
    public static final String EXTRA_NOTE = "lap_note";

    public static final int NOTIFICATION_ID = 1;
    private static final long TICK_MS = 1_000L;
    private static final String RECOVER = "请强行停止应用后重新打开，先核对记录，勿重复操作";

    enum Action {
        LAP, END_NAP, END, REFRESH;

        static Action from(Intent intent) {
            String action = intent == null ? null : intent.getAction();
            if (ACTION_LAP.equals(action)) return LAP;
            if (ACTION_END_NAP.equals(action)) return END_NAP;
            if (ACTION_END.equals(action)) return END;
            return REFRESH;
        }
    }
    enum Result { RECEIVED, READY, REJECTED, UNCHANGED, COMMITTED, WRITE_UNCERTAIN, READ_FAILED, NOTIFY_FAILED }

    void trace(Action action, Result result, long revision) {
        if (BuildConfig.DEBUG && BuildConfig.APPLICATION_ID.equals("com.personal.waketime.offline.cyclepreview")) {
            android.util.Log.i("WakePreviewAction", action + " " + result + " rev=" + revision);
        }
    }

    // Same process as the Capacitor windows. Signals carry no state and are not replayed:
    // a newly attached window always reads the authoritative repository on initialization.
    private static final CopyOnWriteArraySet<Runnable> windows = new CopyOnWriteArraySet<>();

    public static void addNotificationListener(Runnable listener) { windows.add(listener); }
    public static void removeNotificationListener(Runnable listener) { windows.remove(listener); }

    private static void signalCommit() {
        for (Runnable window : windows) {
            try {
                window.run();
            } catch (RuntimeException detached) {
                // A closing WebView cannot undo this commit or block another window.
            }
        }
    }

    private boolean screenOn = true;
    private boolean ticking;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ticker = this::tick;

    void tick() {
        if (ticking && screenOn && pushNotification(Action.REFRESH)) handler.postDelayed(ticker, TICK_MS);
    }

    private final BroadcastReceiver screenReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String action = intent.getAction();
            if (Intent.ACTION_SCREEN_ON.equals(action)) {
                screenOn = true;
                if (ticking) startTicking();
            } else if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                screenOn = false;
                handler.removeCallbacks(ticker);
            }
        }
    };

    public static void start(Context context) {
        Intent intent = new Intent(context, TimerService.class).setAction(ACTION_START);
        ContextCompat.startForegroundService(context, intent);
    }

    public static void stop(Context context) {
        context.stopService(new Intent(context, TimerService.class));
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        TimerNotifications.ensureChannel(this);
        // 服务可能在灭屏时被系统重建，此时收不到 SCREEN_OFF，需要主动查一次
        android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
        screenOn = pm == null || pm.isInteractive();
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        ContextCompat.registerReceiver(this, screenReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    // Resolve the process singleton inside the guarded read, including cold-load repairs.
    TimerRepository repository() { return TimerEnv.repo(this); }

    private static boolean needsNotification(TimerState state) {
        return state.notificationsEnabled && (TimerState.STATUS_RUNNING.equals(state.status)
                || "needs-review".equals(state.lifecycle) || !state.maintenanceOperationId.isEmpty());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Action action = Action.from(intent);
        if (action != Action.REFRESH) trace(action, Result.RECEIVED, -1);
        TimerRepository repo;
        TimerState state;
        try {
            repo = repository();
            state = repo.readForNotification(TimerService::signalCommit);
        } catch (RuntimeException failure) {
            // Satisfy a cold getForegroundService launch without offering stale actions.
            try { promote(null); }
            catch (RuntimeException unavailable) { trace(action, Result.NOTIFY_FAILED, -1); }
            return storageFailure(action, failure, -1);
        }
        boolean active = needsNotification(state);
        try {
            // Even a stale action may have launched a cold foreground service.
            promote(active ? state : null);
        } catch (RuntimeException failure) {
            return notificationFailure(action, state.revision);
        }
        if (!active) {
            if (action != Action.REFRESH) trace(action, Result.REJECTED, state.revision);
            return stopTimerService();
        }

        if (action != Action.REFRESH) {
            trace(action, Result.READY, state.revision);
            TimerState after = null;
            try {
                switch (action) {
                    case LAP: after = repo.lap(readReply(intent), "notification"); break;
                    case END_NAP: after = repo.endNap(); break;
                    case END: after = repo.endSession(); break;
                    default: throw new AssertionError(action);
                }
            } catch (TimerRepository.UncertainWriteException failure) {
                // The disk may already contain this action. Do not read, retry or restart the ticker.
                return storageFailure(action, failure, state.revision);
            } catch (RuntimeException rejected) {
                trace(action, Result.REJECTED, state.revision);
                showMessage("操作未完成，请打开应用核对当前计时状态");
            }
            if (after != null) {
                boolean changed = after.revision != state.revision;
                trace(action, changed ? Result.COMMITTED : Result.UNCHANGED, after.revision);
                if (changed) signalCommit();
                if (action == Action.END) return stopTimerService();
            }
        }
        if (!pushNotification(action)) return START_NOT_STICKY;
        startTicking();
        return START_STICKY;
    }

    private int stopTimerService() {
        ticking = false;
        handler.removeCallbacks(ticker);
        stopSelf();
        return START_NOT_STICKY;
    }

    private int storageFailure(Action action, RuntimeException failure, long revision) {
        trace(action, failure instanceof TimerRepository.UncertainWriteException
                ? Result.WRITE_UNCERTAIN : Result.READ_FAILED, revision);
        showMessage(RECOVER);
        return stopTimerService();
    }

    private int notificationFailure(Action action, long revision) {
        trace(action, Result.NOTIFY_FAILED, revision);
        showMessage("通知不可用，请打开应用核对记录，勿重复操作");
        return stopTimerService();
    }

    private void startTicking() {
        ticking = true;
        handler.removeCallbacks(ticker);
        if (screenOn) handler.post(ticker);
    }

    private boolean pushNotification(Action action) {
        TimerState state;
        try {
            state = repository().readForNotification(TimerService::signalCommit);
        } catch (RuntimeException failure) {
            storageFailure(action, failure, -1);
            return false;
        }
        if (!needsNotification(state)) {
            stopTimerService();
            return false;
        }
        try {
            publish(state);
            return true;
        } catch (RuntimeException failure) {
            notificationFailure(action, state.revision);
            return false;
        }
    }

    void promote(@Nullable TimerState state) {
        Notification notification = state == null ? TimerNotifications.unavailable(this)
                : TimerNotifications.timer(this, state, System.currentTimeMillis());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    void showMessage(String message) {
        android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_LONG).show();
    }

    void publish(TimerState state) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) throw new IllegalStateException("通知服务不可用");
        nm.notify(NOTIFICATION_ID, TimerNotifications.timer(this, state, System.currentTimeMillis()));
    }

    private String readReply(Intent intent) {
        if (intent == null) return "";
        Bundle results = RemoteInput.getResultsFromIntent(intent);
        if (results == null) return "";
        CharSequence text = results.getCharSequence(EXTRA_NOTE);
        return text == null ? "" : text.toString().trim();
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        try {
            unregisterReceiver(screenReceiver);
        } catch (IllegalArgumentException ignored) {
        }
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFICATION_ID);
        super.onDestroy();
    }
}
