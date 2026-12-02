# Naira payments for your app (Klyro Connect)

Let your users pay in naira by bank transfer, inside your own app. They never see Klyro or the
naira provider: you call Klyro from your server, show them a bank account to pay, and receive
**USDC on Stellar** once their naira arrives. Use it to sell credits, top-ups, subscriptions or
anything else you price in naira.

## How it works

1. **Verify a user once.** Send their name, email, phone and NIN. Klyro checks the NIN with Linq,
   our licensed naira provider. Klyro never stores the NIN.
2. **Open an order** for an amount in naira. You get a bank account, the exact amount and an expiry.
   Show these to your user.
3. **Your user transfers the naira** from their bank app.
4. **You receive USDC** at your settlement address (your Klyro wallet by default), minus Klyro's fee,
   and a signed `naira.order.delivered` webhook with the `metadata` you attached. Credit the user then.

Klyro only forwards the USDC once Linq reports the order complete **and** the USDC has actually
arrived on-chain, and each payment can be used by one order only.

## Set up

1. In Klyro, open **Connect → Dashboard** and create an app. Copy the API key and webhook secret
   (shown once).
2. Set your **webhook URL** (https).
3. Optionally set **Naira payouts go to**: a Stellar `G…` address with a USDC trustline. Leave it
   empty to be paid into your own Klyro wallet.

Keep the API key on your server. It goes in the `x-klyro-key` header.

## With the SDK (Node 18+, Deno, edge)

```ts
import { KlyroServer, verifyWebhook } from '@klyro/sdk/connect/server'

const klyro = new KlyroServer({ apiKey: process.env.KLYRO_API_KEY!, apiUrl: 'https://klyro-21k9.onrender.com' })

// Once per user.
await klyro.verifyNairaCustomer({ customerRef: user.id, firstName, lastName, email, phone, nin })

// Each purchase. Reuse the same idempotencyKey on retries: you get the same order back.
const { order } = await klyro.createNairaOrder({
  customerRef: user.id,
  amountNgn: 5000,
  idempotencyKey: `credits-${purchase.id}`,
  metadata: { purchaseId: purchase.id, credits: 500 },
})
// Show the user: order.payTo.bank, order.payTo.accountNumber, order.payTo.accountName,
// order.amountNgn (exactly), and order.expiresAt.
```

```ts
// Your webhook endpoint: read the raw body before parsing it.
app.post('/klyro/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const raw = req.body.toString()
  if (!verifyWebhook(raw, req.header('x-klyro-signature'), process.env.KLYRO_WEBHOOK_SECRET!)) return res.sendStatus(401)
  const { event, data } = JSON.parse(raw)
  if (event === 'naira.order.delivered') creditUser(data.customerRef, data.metadata.credits, data.id) // once per data.id
  res.sendStatus(200)
})
```

## HTTP API

All under `https://klyro-21k9.onrender.com/v1/connect`, with `x-klyro-key: <your key>`.

| Call | What it does |
| --- | --- |
| `GET /naira/rate` | Naira per USDC now, Klyro's fee (`feeBps`), `minNgn` and `maxNgn` |
| `POST /naira/customers` | `{ customerRef, firstName, lastName, email, phone, nin }`: register and verify a user (once) |
| `GET /naira/customers/:customerRef` | `{ verified }` |
| `POST /naira/orders` | `{ customerRef, amountNgn, idempotencyKey, metadata? }`: open an order |
| `GET /naira/orders/:id` | The order, with its latest status |
| `GET /naira/orders?customerRef=` | Your latest orders (50), optionally for one user |

`customerRef` is your own ID for the user (letters, digits and `. _ : @ -`, up to 64 characters).
`metadata` is yours (up to 2,000 characters of JSON) and comes back in every webhook.

## Order statuses and webhooks

Each change sends `naira.order.<status>`, signed in `X-Klyro-Signature` (`t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`).
Each event is retried with backoff if your endpoint fails.

| Status | Meaning |
| --- | --- |
| `awaiting_payment` | Waiting for the user's bank transfer |
| `processing` | Naira received, buying USDC |
| `received` | USDC on its way to you |
| `delivered` | **USDC at your settlement address: credit the user** |
| `expired` | No transfer arrived in time |
| `failed` | The purchase failed |
| `refunding`, `refunded` | The user's naira is being, or has been, returned |

## Errors

Errors are JSON: `{ "error": "…", "code": "…" }`. Common codes: `customer_not_verified`,
`nin_not_verified`, `nin_in_use` (the NIN is already verified elsewhere with Linq),
`naira_off` (not enabled on this deployment), `onramp_unavailable` (try again shortly).

## Limits and fees

- From ₦1,000 to ₦500,000 per order.
- Klyro's fee: 0.5% of the USDC (`feeBps` from `/naira/rate`). The provider may add a small naira fee,
  included in `amountNgn`.
- Naira payments run on Stellar mainnet only, and every order moves real money.
