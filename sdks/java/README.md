# Klyro for Java

Take naira, pay out to Nigerian banks, swap coins and move USDC between chains, from your server.

```xml
<dependency>
  <groupId>io.github.kingvic300</groupId>
  <artifactId>klyro</artifactId>
  <version>0.1.0</version>
</dependency>
```

```java
import io.github.kingvic300.klyro.Klyro;

Klyro klyro = new Klyro(System.getenv("KLYRO_API_KEY"));
JsonObject request = klyro.createPaymentRequest(Map.of("to", "G...", "asset", "USDC", "amount", "12.50", "idempotencyKey", "order-1042"));
request.get("url").getAsString(); // send the payer here

JsonObject quote = klyro.quoteBridge(Map.of("from", "base", "to", "arbitrum", "amount", "25")).getAsJsonObject("quote");

// In your webhook route, with the raw body:
Klyro.verifyWebhook(rawBody, signatureHeader, System.getenv("KLYRO_WEBHOOK_SECRET"));
```

- Calls take and return the API's own JSON. Every route, field and error code is in the [docs](https://klyro.usestakesync.xyz/docs) and [llms.txt](https://klyro.usestakesync.xyz/llms.txt).
- Most calls need an API key: [request access](https://klyro.usestakesync.xyz/developers/apply). The bridge calls need none. Keep the key on your server.
- Amounts are text, such as `"12.50"`.
- A refused call raises `KlyroException` with `status()`, `code()` and `getMessage()`. When the code is `network`, the call may still have gone through: send it again with the same `idempotencyKey`.
- Bridge transfers come back unsigned. The sender's own wallet signs them.

MIT licence.
