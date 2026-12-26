package io.github.kingvic300.klyro;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.JsonObject;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.jupiter.api.Test;

class KlyroTest {
    @Test
    void callsAndRefusals() throws Exception {
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        s.createContext("/", x -> {
            JsonObject o = new JsonObject();
            boolean missing = x.getRequestURI().getRawPath().endsWith("/missing");
            if (missing) {
                o.addProperty("error", "No such swap for this app.");
                o.addProperty("code", "not_found");
            } else {
                o.addProperty("uri", x.getRequestURI().toString());
                o.addProperty("key", x.getRequestHeaders().getFirst("x-klyro-key"));
                o.addProperty("body", new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            }
            byte[] b = o.toString().getBytes(StandardCharsets.UTF_8);
            x.sendResponseHeaders(missing ? 404 : 200, b.length);
            x.getResponseBody().write(b);
            x.close();
        });
        s.start();
        try {
            Klyro k = new Klyro("klyro_test_x", "http://127.0.0.1:" + s.getAddress().getPort() + "/");
            JsonObject r = k.createSwap(Map.of("amount", "12.50"));
            assertEquals("{\"amount\":\"12.50\"}", r.get("body").getAsString());
            assertEquals("klyro_test_x", r.get("key").getAsString());
            assertEquals("/v1/connect/naira/customers/a%2Fb%20c", k.getNairaCustomer("a/b c").get("uri").getAsString());
            assertEquals("/v1/connect/swaps", k.listSwaps().get("uri").getAsString());
            assertEquals("/v1/connect/swaps?customerRef=u%261", k.listSwaps("u&1").get("uri").getAsString());
            KlyroException e = assertThrows(KlyroException.class, () -> k.getSwap("missing"));
            assertEquals(404, e.status());
            assertEquals("not_found", e.code());
        } finally {
            s.stop(0);
        }
        KlyroException e = assertThrows(KlyroException.class, () -> new Klyro("x", "http://127.0.0.1:9").nairaRate());
        assertEquals("network", e.code());
    }

    @Test
    void webhooks() {
        byte[] body = "{}".getBytes(StandardCharsets.UTF_8);
        String h = "t=1700000000,v1=7d44587dddbaf4c7f70fef20f48cd594834ffea1641e3ac227b84408298738af";
        assertTrue(Klyro.verifyWebhook(body, h, "whsec", 1700000000L));
        assertFalse(Klyro.verifyWebhook("{ }".getBytes(StandardCharsets.UTF_8), h, "whsec", 1700000000L));
        assertFalse(Klyro.verifyWebhook(body, h, "other", 1700000000L));
        assertFalse(Klyro.verifyWebhook(body, h, "whsec", 1700000301L));
        assertFalse(Klyro.verifyWebhook(body, null, "whsec", 1700000000L));
    }
}
