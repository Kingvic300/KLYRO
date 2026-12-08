# Naira payments for your app (Klyro Connect)

Let your users pay in naira by bank transfer, inside your own app. They never see Klyro or the
naira provider: you call Klyro from your server, show them a bank account to pay, and receive
**USDC on Stellar** once their naira arrives. Use it to sell credits, top-ups, subscriptions or
anything else you price in naira.

## How it works

1. **Register a user once.** Send their date of birth, BVN or NIN, and a bank account in their own
   name (for refunds). The bank gives the account holder's legal name, which is the name used for
   identity checks. Klyro stores the ID and account number encrypted and shows only their last four
   digits. Paycrest, the naira provider, receives these details with each order.
2. **Open an order** for an amount in naira. You get a bank account, the exact amount and an expiry.
   Show these to your user.
3. **Your user transfers the naira** from their bank app.
4. **You receive USDC** at your settlement address (your Klyro wallet by default), minus Klyro's fee,
   and a signed `naira.order.delivered` webhook with the `metadata` you attached. Credit the user then.

Klyro only forwards the USDC once Paycrest reports the order settled **and** the USDC has actually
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

const klyro = new KlyroServer({ apiKey: process.env.KLYRO_API_KEY!, apiUrl: 'https://api.klyro.usestakesync.xyz' })

// Once per user.
await klyro.verifyNairaCustomer({ customerRef: user.id, birthDate: '1990-05-01', idType: 'BVN', idNumber, idName: 'Ada Obi', bankCode, accountNumber })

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

All under `https://api.klyro.usestakesync.xyz/v1/connect`, with `x-klyro-key: <your key>`.

| Call | What it does |
| --- | --- |
| `GET /naira/rate` | Naira per USDC now, Klyro's fee (`feeBps`), `minNgn` and `maxNgn` |
| `POST /naira/customers` | `{ customerRef, birthDate, idType: 'BVN' \| 'NIN', idNumber, idName, bankCode, accountNumber, email?, phone? }`: register a user (once). `idName` is the full name on the BVN or NIN. The answer carries `fullName` from the bank and `nameMatches`: false when the two names differ, which flags the customer for review |
| `GET /naira/customers/:customerRef` | `{ verified }` |
| `POST /naira/orders` | `{ customerRef, amountNgn, idempotencyKey, metadata? }`: open an order |
| `GET /naira/orders/:id` | The order, with its latest status |
| `GET /naira/orders?customerRef=` | Your latest orders (50), optionally for one user |

| `GET /naira/banks` | Banks and their codes |
| `POST /naira/verify-bank` | `{ bankCode, accountNumber }`: the account holder's name |
| `POST /naira/payouts` | `{ bankCode, accountNumber, amountNgn, idempotencyKey, customerRef?, metadata? }`: pay naira into a bank account |
| `GET /naira/payouts/:id` | The payout, with its latest status |
| `GET /naira/payouts?customerRef=` | Your latest payouts (50) |

### Paying out

`POST /naira/payouts` returns a `deposit`:

```json
{ "address": "G…", "memo": "1000000000000042", "muxed": "M…", "asset": "USDC",
  "amount": "10.05", "payoutUsdc": "10", "klyroFeeUsdc": "0.05", "expiresAt": "…" }
```

Send exactly `amount` USDC on Stellar to `address` **with `memo` as an ID memo** (or to `muxed`, which
carries the memo, from a contract wallet) before `expiresAt`. Klyro sends `payoutUsdc` to the payout
provider and keeps its fee. Too little is sent back to your settlement address and the payout fails;
any extra is sent back. A payout that fails after it was funded comes back in full, fee included.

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
`kyc_in_use` (the BVN or NIN already belongs to another customer), `too_young` (under 18),
`bank_not_found` (the bank did not confirm the refund account),
`naira_off` (not enabled on this deployment), `onramp_unavailable` (try again shortly).

## Limits and fees

- From ₦1,000 to ₦500,000 per order.
- Bank codes are Paycrest institution codes (for example `GTBINGLA`) from `GET /naira/banks`.
- The user must pay from the bank account registered in their name. Naira from another person's
  account is sent back (`refunded`).
- Klyro's fee on collections and payouts: 0.2% of the USDC (`feeBps` from `/naira/rate`), taken inside
  the payment. The provider may add a small naira fee, included in `amountNgn`.

## Prepaid balance

Each app gets **500 free API calls a month**. After that each call costs **$0.002** ($2 per 1,000),
taken from your prepaid USDC balance. Payments Klyro users make to your apps through payment requests
cost **0.5%**. Each request's `feePaidBy` decides who pays it: `merchant` (taken from the payment: on
10 USDC you receive 9.95) or `payer` (added on top: the payer pays 10.05 and you receive 10). Your
balance pays it only when the payer's wallet can't carry it (their allowlist is on, or they pay with a
wallet PIN). Dated changes: [changelog](https://klyro.usestakesync.xyz/changelog). Top up in the [console](https://klyro.usestakesync.xyz/console): from your Klyro
wallet, or by sending USDC to the address and memo shown there.

When an app is past its free calls and the balance can't pay the next call, the API answers
`402 balance_required` until you top up.
- Naira payments run on Stellar mainnet only, and every order moves real money.
