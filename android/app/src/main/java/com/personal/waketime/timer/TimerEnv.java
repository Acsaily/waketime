package com.personal.waketime.timer;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.provider.Settings;

/** Android 环境实现：SharedPreferences 存储 + 系统时钟。 */
public final class TimerEnv {
    private static TimerRepository repository;

    private TimerEnv() {}

    public static synchronized TimerRepository repo(Context context) {
        if (repository == null) {
            Context app = context.getApplicationContext();
            repository = new TimerRepository(new PrefsStore(app), new SystemClockSource(app));
        }
        return repository;
    }

    static final class PrefsStore implements TimerRepository.KeyValueStore {
        private final SharedPreferences prefs;

        PrefsStore(Context context) {
            prefs = context.getSharedPreferences("waketime_timer", Context.MODE_PRIVATE);
        }

        @Override
        public String get(String key, String defValue) {
            return prefs.getString(key, defValue);
        }

        @Override
        public void put(String key, String value) {
            // commit may already have changed the process cache when it throws.
            // A failed readback is equally ambiguous: preserve the repository's write gate.
            boolean committed;
            String readback;
            try {
                committed = prefs.edit().putString(key, value).commit();
                readback = committed ? prefs.getString(key, null) : null;
            } catch (RuntimeException failure) {
                throw new TimerRepository.UncertainWriteException("原生计时保存结果不确定；请保留记录并重新打开 App");
            }
            if (!committed) throw new TimerRepository.UncertainWriteException("原生计时保存失败；请保留记录并重新打开 App");
            if (!value.equals(readback)) throw new TimerRepository.UncertainWriteException("原生计时回读不一致");
        }
    }

    private static final class SystemClockSource implements TimerRepository.Clock {
        private final Context context;
        private String bootId;

        SystemClockSource(Context context) {
            this.context = context;
        }

        @Override
        public long wallMs() {
            return System.currentTimeMillis();
        }

        @Override
        public long monoMs() {
            return SystemClock.elapsedRealtime();
        }

        @Override
        public String bootId() {
            if (bootId != null) return bootId;
            try {
                bootId = String.valueOf(Settings.Global.getInt(context.getContentResolver(), Settings.Global.BOOT_COUNT));
            } catch (Throwable t) {
                bootId = "unknown";
            }
            return bootId;
        }
    }
}
