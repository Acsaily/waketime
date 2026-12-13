package com.personal.waketime.timer;

import android.content.ContextWrapper;
import java.io.File;
import java.nio.file.Files;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import static org.junit.Assert.*;

public class PreviewMarkerTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();

    @Test public void titleMatchesAppPrivateProcessMarkerOnlyOnPreview() throws Exception {
        File cache = folder.newFolder();
        File proof = new File(cache, "exports/preview-notification-proof.txt");
        ContextWrapper preview = new ContextWrapper(null) {
            public String getPackageName() { return "com.personal.waketime.offline.cyclepreview"; }
            public File getCacheDir() { return cache; }
        };
        ContextWrapper other = new ContextWrapper(preview) {
            public String getPackageName() { return "com.personal.waketime.offline"; }
            public File getCacheDir() { return cache; }
        };
        assertEquals("initial", PreviewMarker.title(other, "initial"));
        assertFalse(proof.exists());
        String first = PreviewMarker.title(preview, "first");
        assertTrue(first.matches("first · WT21-[a-f0-9]{24}"));
        String token = first.substring(first.indexOf("WT21-"));
        assertEquals(android.os.Process.myPid() + " " + token, new String(Files.readAllBytes(proof.toPath()), java.nio.charset.StandardCharsets.US_ASCII));
        assertEquals("next · " + token, PreviewMarker.title(preview, "next"));
        assertEquals("next", PreviewMarker.title(other, "next"));
    }
}
