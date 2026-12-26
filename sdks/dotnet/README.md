# Klyro for .NET

Take naira, pay out to Nigerian banks, swap coins and move USDC between chains, from your server.

```sh
dotnet add package Klyro
```

```csharp
using Klyro;

var klyro = new KlyroClient(Environment.GetEnvironmentVariable("KLYRO_API_KEY")!);
var request = await klyro.CreatePaymentRequestAsync(new { to = "G...", asset = "USDC", amount = "12.50", idempotencyKey = "order-1042" });
Console.WriteLine(request["url"]); // send the payer here

var quote = (await klyro.QuoteBridgeAsync(new { from = "base", to = "arbitrum", amount = "25" }))["quote"];

// In your webhook route, with the raw body:
KlyroClient.VerifyWebhook(rawBody, signatureHeader, Environment.GetEnvironmentVariable("KLYRO_WEBHOOK_SECRET")!);
```

- Calls take and return the API's own JSON. Every route, field and error code is in the [docs](https://klyro.usestakesync.xyz/docs) and [llms.txt](https://klyro.usestakesync.xyz/llms.txt).
- Most calls need an API key: [request access](https://klyro.usestakesync.xyz/developers/apply). The bridge calls need none. Keep the key on your server.
- Amounts are text, such as `"12.50"`.
- A refused call raises `KlyroException` with `Status`, `Code` and `Message`. When the code is `network`, the call may still have gone through: send it again with the same `idempotencyKey`.
- Bridge transfers come back unsigned. The sender's own wallet signs them.

MIT licence.
