# Klyro for Go

Take naira, pay out to Nigerian banks, swap coins and move USDC between chains, from your server.

```sh
go get github.com/Kingvic300/KLYRO/sdks/go
```

```go
import klyro "github.com/Kingvic300/KLYRO/sdks/go"

k := klyro.New(os.Getenv("KLYRO_API_KEY"))
request, err := k.CreatePaymentRequest(ctx, klyro.Params{"to": "G...", "asset": "USDC", "amount": "12.50", "idempotencyKey": "order-1042"})
fmt.Println(request["url"]) // send the payer here

quote, err := k.QuoteBridge(ctx, klyro.Params{"from": "base", "to": "arbitrum", "amount": "25"})

// In your webhook route, with the raw body:
klyro.VerifyWebhook(raw, r.Header.Get("X-Klyro-Signature"), os.Getenv("KLYRO_WEBHOOK_SECRET"))
```

- Calls take and return the API's own JSON. Every route, field and error code is in the [docs](https://klyro.usestakesync.xyz/docs) and [llms.txt](https://klyro.usestakesync.xyz/llms.txt).
- Most calls need an API key: [request access](https://klyro.usestakesync.xyz/developers/apply). The bridge calls need none. Keep the key on your server.
- Amounts are text, such as `"12.50"`.
- A refused call raises `*klyro.Error` with `Status`, `Code` and `Message`. When the code is `network`, the call may still have gone through: send it again with the same `idempotencyKey`.
- Bridge transfers come back unsigned. The sender's own wallet signs them.

MIT licence.
