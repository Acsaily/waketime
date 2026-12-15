package com.personal.waketime.timer;

import android.content.Context;
import android.os.Process;
import com.personal.waketime.BuildConfig;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** One random public marker per preview process. No timer or user data. */
final class PreviewMarker {
    private static String marker;

    static synchronized String title(Context context, String title) {
        if (!"com.personal.waketime.offline.cyclepreview".equals(context.getPackageName())) return title;
        if (marker == null) {
            marker = ""; // A cache failure disables this proof, not the timer. No retries per tick.
            String token = "WT" + BuildConfig.VERSION_CODE + "-" + UUID.randomUUID().toString().replace("-", "").substring(0, 24);
            try {
                File dir = new File(context.getCacheDir(), "exports");
                if (!dir.isDirectory() && !dir.mkdirs()) return title;
                try (FileOutputStream out = new FileOutputStream(new File(dir, "preview-notification-proof.txt"))) {
                    out.write((Process.myPid() + " " + token).getBytes(StandardCharsets.US_ASCII));
                }
                marker = token;
            } catch (IOException | SecurityException ignored) {
                return title;
            }
        }
        return marker.isEmpty() ? title : title + " · " + marker;
    }
}
