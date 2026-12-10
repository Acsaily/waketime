package com.personal.waketime.sync;

import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

public class MirrorSyncPluginTest {
    @Test
    public void endpointUsesOnlyExplicitHttpsOriginAndFixedRoute() throws Exception {
        assertEquals("https://receiver.test:8443/api/v1/sync",
                MirrorSyncPlugin.httpsEndpoint("https://receiver.test:8443", "sync").toString());
        assertEquals("https://192.0.2.1/api/v1/pair",
                MirrorSyncPlugin.httpsEndpoint("https://192.0.2.1/", "pair").toString());
        assertEquals("https://[2001:db8::1]:8443/api/v1/unpair",
                MirrorSyncPlugin.httpsEndpoint("https://[2001:db8::1]:8443", "unpair").toString());
    }

    @Test
    public void invalidOriginsAndRoutesAreRejectedBeforeNetworkAccess() throws Exception {
        for (String origin : new String[] {
                "http://receiver.test", "https://user@receiver.test", "https://receiver.test/path",
                "https://receiver.test?", "https://receiver.test#", "https://receiver.test:65536"
        }) {
            try {
                MirrorSyncPlugin.httpsEndpoint(origin, "sync");
                fail("accepted invalid origin");
            } catch (IllegalArgumentException expected) { }
        }
        try {
            MirrorSyncPlugin.httpsEndpoint("https://receiver.test", "not-a-route");
            fail("accepted invalid route");
        } catch (IllegalArgumentException expected) { }
    }
}
