package io.github.kingvic300.klyro;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParseException;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.StringJoiner;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Klyro Connect for your server: take naira, pay out, swap coins and move USDC between chains.
 * Every call returns the API's JSON. Safe to share between threads. Keep the API key on your server.
 */
public final class Klyro {
    /** The version of this library. */
    public static final String VERSION = "0.1.0";

    private static final Gson GSON = new Gson();
    private static final Duration TIMEOUT = Duration.ofSeconds(30);
    // A redirect would carry the API key to another address, so none is followed.
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(TIMEOUT).followRedirects(HttpClient.Redirect.NEVER).build();
    private final String key;
    private final String api;

    /** @param apiKey your key, or "" for the bridge calls, which need none */
    public Klyro(String apiKey) {
        this(apiKey, "https://api.klyro.usestakesync.xyz");
    }

    /**
     * @param apiKey your key, or "" for the bridge calls, which need none
     * @param apiUrl another address for the API, for tests
     */
    public Klyro(String apiKey, String apiUrl) {
        this.key = apiKey;
        this.api = apiUrl.replaceAll("/+$", "");
    }

    /** Any route, for one this version has no method for. Query and body may be null. */
    public JsonObject request(String method, String path, Map<String, ?> query, Map<String, ?> body) {
        StringJoiner q = new StringJoiner("&", "?", "").setEmptyValue("");
        if (query != null) {
            query.forEach((k, v) -> {
                if (v != null) q.add(seg(k) + "=" + seg(String.valueOf(v)));
            });
        }
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(api + path + q)).timeout(TIMEOUT).header("content-type", "application/json").header("user-agent", "klyro-java/" + VERSION);
        if (key != null && !key.isEmpty()) b.header("x-klyro-key", key);
        b.method(method, method.equals("GET") ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(GSON.toJson(body == null ? Map.of() : body)));
        HttpResponse<String> res;
        try {
            res = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            throw new KlyroException(0, "network", "Could not reach Klyro: " + e.getMessage(), e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new KlyroException(0, "network", "Interrupted while waiting for Klyro.", e);
        }
        JsonObject json = null;
        try {
            JsonElement e = JsonParser.parseString(res.body());
            if (e.isJsonObject()) json = e.getAsJsonObject();
        } catch (JsonParseException ignored) {
            // Handled below: a refusal without JSON still has its status.
        }
        if (res.statusCode() < 200 || res.statusCode() > 299) {
            throw new KlyroException(res.statusCode(), text(json, "code", "error"), text(json, "error", "Klyro answered " + res.statusCode()), null);
        }
        if (json == null) throw new KlyroException(0, "network", "Klyro sent an answer that is not JSON.", null);
        return json;
    }

    /** True when the X-Klyro-Signature header matches the raw body and is under five minutes old. Check it before you parse the body. */
    public static boolean verifyWebhook(byte[] rawBody, String header, String secret) {
        return verifyWebhook(rawBody, header, secret, System.currentTimeMillis() / 1000);
    }

    static boolean verifyWebhook(byte[] rawBody, String header, String secret, long now) {
        if (header == null) return false;
        String t = "";
        String v1 = "";
        for (String p : header.split(",")) {
            if (p.startsWith("t=")) t = p.substring(2);
            else if (p.startsWith("v1=")) v1 = p.substring(3);
        }
        if (!t.matches("[0-9]{1,15}") || Math.abs(now - Long.parseLong(t)) > 300) return false;
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            mac.update((t + ".").getBytes(StandardCharsets.UTF_8));
            StringBuilder want = new StringBuilder();
            for (byte x : mac.doFinal(rawBody)) want.append(String.format("%02x", x));
            return MessageDigest.isEqual(want.toString().getBytes(StandardCharsets.UTF_8), v1.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static Map<String, String> page(String customerRef, String before) {
        Map<String, String> q = new HashMap<>();
        if (customerRef != null) q.put("customerRef", customerRef);
        if (before != null) q.put("before", before);
        return q;
    }

    private static String seg(String v) {
        return URLEncoder.encode(v, StandardCharsets.UTF_8).replace("+", "%20");
    }

    private static String text(JsonObject j, String field, String otherwise) {
        return j != null && j.has(field) && j.get(field).isJsonPrimitive() ? j.get(field).getAsString() : otherwise;
    }

    // BEGIN GENERATED (sdks/generate.py)
    /** Asks someone with a Klyro account for USDC or XLM. Send them to `url`. */
    public JsonObject createPaymentRequest(Map<String, ?> body) {
        return request("POST", "/v1/connect/payment-requests", null, body);
    }

    /** One payment request and whether it was paid. */
    public JsonObject getPaymentRequest(String id) {
        return request("GET", "/v1/connect/payment-requests/" + seg(id), null, null);
    }

    /** The requests a transaction paid: query `paidTx`. */
    public JsonObject findPaymentRequests(Map<String, ?> query) {
        return request("GET", "/v1/connect/payment-requests", query, null);
    }

    /** Refunds a paid request: fund `deposit` and Klyro delivers it. */
    public JsonObject refundPaymentRequest(String id, Map<String, ?> body) {
        return request("POST", "/v1/connect/payment-requests/" + seg(id) + "/refunds", null, body);
    }

    /** The refunds of one payment request. */
    public JsonObject listRefunds(String id) {
        return request("GET", "/v1/connect/payment-requests/" + seg(id) + "/refunds", null, null);
    }

    /** A cash-out your app opened in the Klyro popup. */
    public JsonObject getCashout(String id) {
        return request("GET", "/v1/connect/cashouts/" + seg(id), null, null);
    }

    /** Whether an address or username is a Klyro account, and what it can receive. */
    public JsonObject lookupAccount(String address) {
        return request("GET", "/v1/connect/accounts/" + seg(address), null, null);
    }

    /** Pays a Klyro user: fund `deposit` and Klyro delivers it. */
    public JsonObject createKlyroPayout(Map<String, ?> body) {
        return request("POST", "/v1/connect/payouts/klyro", null, body);
    }

    /** One payout to a Klyro user. */
    public JsonObject getKlyroPayout(String id) {
        return request("GET", "/v1/connect/payouts/klyro/" + seg(id), null, null);
    }

    /** Your payouts to Klyro users. */
    public JsonObject listKlyroPayouts() {
        return request("GET", "/v1/connect/payouts/klyro", null, null);
    }

    /** Your payouts to Klyro users for one of your users. */
    public JsonObject listKlyroPayouts(String customerRef) {
        return request("GET", "/v1/connect/payouts/klyro", Map.of("customerRef", customerRef), null);
    }

    /** Your payouts to Klyro users, the next page: `before` is the id of the last one you have. `customerRef` may be null. */
    public JsonObject listKlyroPayouts(String customerRef, String before) {
        return request("GET", "/v1/connect/payouts/klyro", page(customerRef, before), null);
    }

    /** Every network Klyro runs, and what each can do now. */
    public JsonObject networks() {
        return request("GET", "/v1/connect/networks", null, null);
    }

    /** Every coin that can be sent on its own network now. */
    public JsonObject transferAssets() {
        return request("GET", "/v1/connect/transfers/assets", null, null);
    }

    /** An unsigned transfer of one coin on its own network, for the sender to sign and send: `chain`, `asset`, `amount`, `sender`, `recipient`. */
    public JsonObject createTransfer(Map<String, ?> body) {
        return request("POST", "/v1/connect/transfers", null, body);
    }

    /** What a transaction did: its `state`, whether it is `final`, and who `received` what. */
    public JsonObject getTransfer(String chain, String hash) {
        return request("GET", "/v1/connect/transfers/" + seg(chain) + "/" + seg(hash), null, null);
    }

    /** Asks to be paid in one coin on its own network, straight to your address: `chain`, `asset`, `amount`, `address`, `payer`. */
    public JsonObject createReceive(Map<String, ?> body) {
        return request("POST", "/v1/connect/receives", null, body);
    }

    /** One receive request. */
    public JsonObject getReceive(String id) {
        return request("GET", "/v1/connect/receives/" + seg(id), null, null);
    }

    /** Your receive requests. */
    public JsonObject listReceives() {
        return request("GET", "/v1/connect/receives", null, null);
    }

    /** Your receive requests for one of your users. */
    public JsonObject listReceives(String customerRef) {
        return request("GET", "/v1/connect/receives", Map.of("customerRef", customerRef), null);
    }

    /** Your receive requests, the next page: `before` is the id of the last one you have. `customerRef` may be null. */
    public JsonObject listReceives(String customerRef, String before) {
        return request("GET", "/v1/connect/receives", page(customerRef, before), null);
    }

    /** Names the transaction that paid (`txHash`). Klyro checks it and tells you when it is final. */
    public JsonObject submitReceivePayment(String id, Map<String, ?> body) {
        return request("POST", "/v1/connect/receives/" + seg(id) + "/paid", null, body);
    }

    /** Stops a receive request nobody has paid. */
    public JsonObject cancelReceive(String id) {
        return request("POST", "/v1/connect/receives/" + seg(id) + "/cancel", null, null);
    }

    /** Every coin that can be swapped now. */
    public JsonObject swapAssets() {
        return request("GET", "/v1/connect/swaps/assets", null, null);
    }

    /** What a swap would deliver. Opens nothing. */
    public JsonObject quoteSwap(Map<String, ?> body) {
        return request("POST", "/v1/connect/swaps/quote", null, body);
    }

    /** Opens a swap: the user pays `swap.deposit` from their own wallet, or approves `swap.pay` from a Klyro account. */
    public JsonObject createSwap(Map<String, ?> body) {
        return request("POST", "/v1/connect/swaps", null, body);
    }

    /** One swap. */
    public JsonObject getSwap(String id) {
        return request("GET", "/v1/connect/swaps/" + seg(id), null, null);
    }

    /** Your swaps. */
    public JsonObject listSwaps() {
        return request("GET", "/v1/connect/swaps", null, null);
    }

    /** Your swaps for one of your users. */
    public JsonObject listSwaps(String customerRef) {
        return request("GET", "/v1/connect/swaps", Map.of("customerRef", customerRef), null);
    }

    /** Your swaps, the next page: `before` is the id of the last one you have. `customerRef` may be null. */
    public JsonObject listSwaps(String customerRef, String before) {
        return request("GET", "/v1/connect/swaps", page(customerRef, before), null);
    }

    /** Names the transaction that paid (`txHash`). Optional. */
    public JsonObject submitSwapDeposit(String id, Map<String, ?> body) {
        return request("POST", "/v1/connect/swaps/" + seg(id) + "/deposit", null, body);
    }

    /** Stops a swap nobody has paid. */
    public JsonObject cancelSwap(String id) {
        return request("POST", "/v1/connect/swaps/" + seg(id) + "/cancel", null, null);
    }

    /** What can be bought: query `category` (airtime, data, electricity or cable). */
    public JsonObject billProducts(Map<String, ?> query) {
        return request("GET", "/v1/connect/bills/products", query, null);
    }

    /** The name on a meter or smartcard: `productId`, `customerId`. */
    public JsonObject verifyBillCustomer(Map<String, ?> body) {
        return request("POST", "/v1/connect/bills/verify", null, body);
    }

    /** Opens a bill. The user approves `pay`, or you fund `deposit`. */
    public JsonObject createBill(Map<String, ?> body) {
        return request("POST", "/v1/connect/bills", null, body);
    }

    /** One bill, with its ways to pay while it is open. */
    public JsonObject getBill(String id) {
        return request("GET", "/v1/connect/bills/" + seg(id), null, null);
    }

    /** Your bills. */
    public JsonObject listBills() {
        return request("GET", "/v1/connect/bills", null, null);
    }

    /** Your bills for one of your users. */
    public JsonObject listBills(String customerRef) {
        return request("GET", "/v1/connect/bills", Map.of("customerRef", customerRef), null);
    }

    /** Your bills, the next page: `before` is the id of the last one you have. `customerRef` may be null. */
    public JsonObject listBills(String customerRef, String before) {
        return request("GET", "/v1/connect/bills", page(customerRef, before), null);
    }

    /** Stops a bill nobody has paid. */
    public JsonObject cancelBill(String id) {
        return request("POST", "/v1/connect/bills/" + seg(id) + "/cancel", null, null);
    }

    /** Proposes a payment that repeats. The user approves it once in the Klyro popup. */
    public JsonObject createSchedule(Map<String, ?> body) {
        return request("POST", "/v1/connect/schedules", null, body);
    }

    /** One schedule and what it has paid. */
    public JsonObject getSchedule(String id) {
        return request("GET", "/v1/connect/schedules/" + seg(id), null, null);
    }

    /** Your schedules. */
    public JsonObject listSchedules() {
        return request("GET", "/v1/connect/schedules", null, null);
    }

    /** Your schedules for one of your users. */
    public JsonObject listSchedules(String customerRef) {
        return request("GET", "/v1/connect/schedules", Map.of("customerRef", customerRef), null);
    }

    /** Your schedules, the next page: `before` is the id of the last one you have. `customerRef` may be null. */
    public JsonObject listSchedules(String customerRef, String before) {
        return request("GET", "/v1/connect/schedules", page(customerRef, before), null);
    }

    /** Stops a schedule: no more payments go out. */
    public JsonObject cancelSchedule(String id) {
        return request("POST", "/v1/connect/schedules/" + seg(id) + "/cancel", null, null);
    }

    /** The balance of an account its owner shared with your app. */
    public JsonObject accountBalance(String address) {
        return request("GET", "/v1/connect/accounts/" + seg(address) + "/balance", null, null);
    }

    /** Its address and balance on every network, if its owner agreed to show them all. */
    public JsonObject accountNetworks(String address) {
        return request("GET", "/v1/connect/accounts/" + seg(address) + "/networks", null, null);
    }

    /** Its payments, newest first: query `before`, `limit`. */
    public JsonObject accountHistory(String address, Map<String, ?> query) {
        return request("GET", "/v1/connect/accounts/" + seg(address) + "/history", query, null);
    }

    /** Naira per USDC now, Klyro's fee and the limits. */
    public JsonObject nairaRate() {
        return request("GET", "/v1/connect/naira/rate", null, null);
    }

    /** Every network and coin a naira order can be delivered as. */
    public JsonObject nairaNetworks() {
        return request("GET", "/v1/connect/naira/networks", null, null);
    }

    /** What a naira order would deliver: `amountNgn`, `chain`, `address`, `asset`. */
    public JsonObject quoteNairaOrder(Map<String, ?> query) {
        return request("GET", "/v1/connect/naira/quote", query, null);
    }

    /** Registers one of your users and checks their NIN, once. */
    public JsonObject verifyNairaCustomer(Map<String, ?> body) {
        return request("POST", "/v1/connect/naira/customers", null, body);
    }

    /** Whether a user is verified. */
    public JsonObject getNairaCustomer(String customerRef) {
        return request("GET", "/v1/connect/naira/customers/" + seg(customerRef), null, null);
    }

    /** Your user pays naira by bank transfer. `settle` says who gets the USDC: `chain` and `address`, or `to` set to `app` for your own account. */
    public JsonObject createNairaOrder(Map<String, ?> body) {
        return request("POST", "/v1/connect/naira/orders", null, body);
    }

    /** One naira order. */
    public JsonObject getNairaOrder(String id) {
        return request("GET", "/v1/connect/naira/orders/" + seg(id), null, null);
    }

    /** Your naira orders. */
    public JsonObject listNairaOrders() {
        return request("GET", "/v1/connect/naira/orders", null, null);
    }

    /** Your naira orders for one of your users. */
    public JsonObject listNairaOrders(String customerRef) {
        return request("GET", "/v1/connect/naira/orders", Map.of("customerRef", customerRef), null);
    }

    /** Your naira orders, the next page: `before` is the id of the last one you have. `customerRef` may be null. */
    public JsonObject listNairaOrders(String customerRef, String before) {
        return request("GET", "/v1/connect/naira/orders", page(customerRef, before), null);
    }

    /** Banks Klyro can pay out to. */
    public JsonObject nairaBanks() {
        return request("GET", "/v1/connect/naira/banks", null, null);
    }

    /** The name on a bank account. Show it to your user before paying out. */
    public JsonObject verifyBank(Map<String, ?> body) {
        return request("POST", "/v1/connect/naira/verify-bank", null, body);
    }

    /** Pays naira into a bank account: fund `deposit` with USDC, or with the coin in `from`. */
    public JsonObject createNairaPayout(Map<String, ?> body) {
        return request("POST", "/v1/connect/naira/payouts", null, body);
    }

    /** Every coin on every network a naira payout can be paid with. */
    public JsonObject nairaPayoutNetworks() {
        return request("GET", "/v1/connect/naira/payouts/networks", null, null);
    }

    /** What cashing out the coin in `from` would pay into a bank. */
    public JsonObject quoteNairaPayout(Map<String, ?> body) {
        return request("POST", "/v1/connect/naira/payouts/quote", null, body);
    }

    /** One naira payout. */
    public JsonObject getNairaPayout(String id) {
        return request("GET", "/v1/connect/naira/payouts/" + seg(id), null, null);
    }

    /** Calls off a payout opened with `from` whose coin was not sent. Send an empty body. */
    public JsonObject cancelNairaPayout(String id, Map<String, ?> body) {
        return request("POST", "/v1/connect/naira/payouts/" + seg(id) + "/cancel", null, body);
    }

    /** Your naira payouts. */
    public JsonObject listNairaPayouts() {
        return request("GET", "/v1/connect/naira/payouts", null, null);
    }

    /** Your naira payouts for one of your users. */
    public JsonObject listNairaPayouts(String customerRef) {
        return request("GET", "/v1/connect/naira/payouts", Map.of("customerRef", customerRef), null);
    }

    /** Your naira payouts, the next page: `before` is the id of the last one you have. `customerRef` may be null. */
    public JsonObject listNairaPayouts(String customerRef, String before) {
        return request("GET", "/v1/connect/naira/payouts", page(customerRef, before), null);
    }

    /** Checks a message signed with a Klyro account's passkey. */
    public JsonObject verifyMessage(Map<String, ?> body) {
        return request("POST", "/v1/connect/verify-message", null, body);
    }

    /** Every pair of chains USDC can move between. */
    public JsonObject bridgeRoutes() {
        return request("GET", "/v1/bridge/routes", null, null);
    }

    /** What moving USDC between two chains costs, and what arrives. */
    public JsonObject quoteBridge(Map<String, ?> body) {
        return request("POST", "/v1/bridge/quote", null, body);
    }

    /** Unsigned transactions for the sender's own wallet. Moves nothing. */
    public JsonObject prepareBridgeTransfer(Map<String, ?> body) {
        return request("POST", "/v1/bridge/transfers", null, body);
    }

    /** Where a transfer is: the chain it left and the hash of its burn, or its `follow` values. */
    public JsonObject bridgeStatus(String chain, String id) {
        return request("GET", "/v1/bridge/transfers/" + seg(chain) + "/" + seg(id), null, null);
    }

    /** The unsigned last step of a transfer that is waiting to be claimed. */
    public JsonObject claimBridgeTransfer(String chain, String id, Map<String, ?> body) {
        return request("POST", "/v1/bridge/transfers/" + seg(chain) + "/" + seg(id) + "/claim", null, body);
    }
    // END GENERATED
}
