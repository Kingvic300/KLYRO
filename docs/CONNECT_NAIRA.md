# Naira payments for your app (Klyro Connect)

Let your users pay in naira by bank transfer, inside your own app. They never see Klyro or the
naira provider: you call Klyro from your server, show them a bank account to pay, and receive
**USDC on Stellar**, or a coin on another network you choose, once their naira arrives. Use it to sell credits, top-ups, subscriptions or
anything else you price in naira.

## How it works

1. **Verify a user once.** Send their name, email, phone and NIN. Klyro checks the NIN with Linq,
   our licensed naira provider. Klyro never stores the NIN, only a keyed hash of it.
   Someone already verified in a Klyro wallet or another app is recognised by NIN and name, and passes at once.
2. **Open an order** for an amount in naira. You get a bank account, the exact amount and an expiry.
   Show these to your user.
3. **Your user transfers the naira** from their bank app.
4. **The USDC goes where the order said**, minus Klyro's fee: to the address you gave, such as your user's wallet, or to your own
   settlement address (your Klyro wallet by default) with `settle: { to: 'app' }`. You get a signed `naira.order.delivered` webhook with the `metadata` you attached. Credit the user then.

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

const klyro = new KlyroServer({ apiKey: process.env.KLYRO_API_KEY!, apiUrl: 'https://api.klyro.usestakesync.xyz' })

// Once per user.
await klyro.verifyNairaCustomer({ customerRef: user.id, firstName, lastName, email, phone, nin })

// Each purchase. Reuse the same idempotencyKey on retries: you get the same order back.
const { order } = await klyro.createNairaOrder({
  customerRef: user.id,
  amountNgn: 5000,
  idempotencyKey: `credits-${purchase.id}`,
  settle: { to: 'app' }, // you sell credits, so the USDC is yours. If it is your user's, give their address instead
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
| `GET /naira/rate` | Naira per USDC for buying (about 30 seconds old at most), Klyro's fee (`feeBps`), `minNgn` and `maxNgn`. An order uses the live rate |
| `GET /naira/networks` | Every network and coin an order can be delivered as right now |
| `GET /naira/quote?amountNgn=&chain=&asset=&address=` | What would arrive there, and the fees. Nothing is opened |
| `POST /naira/customers` | `{ customerRef, firstName, lastName, email, phone, nin }`: register and verify a user (once) |
| `GET /naira/customers/:customerRef` | `{ verified }` |
| `POST /naira/orders` | `{ customerRef, amountNgn, idempotencyKey, settle, metadata? }`: open an order |
| `GET /naira/orders/:id` | The order, with its latest status |
| `GET /naira/orders?customerRef=` | Your latest orders (50), optionally for one user |

| `GET /naira/banks` | Banks and their codes |
| `POST /naira/verify-bank` | `{ bankCode, accountNumber }`: the account holder's name |
| `GET /naira/payouts/networks` | Every coin on every network a payout can be paid with |
| `POST /naira/payouts/quote` | `{ from: { chain, asset, amount, refundTo } }`: what that coin would pay. Opens nothing |
| `POST /naira/payouts` | `{ bankCode, accountNumber, amountNgn or from, idempotencyKey, customerRef?, metadata? }`: pay naira into a bank account |
| `POST /naira/payouts/:id/cancel` | Calls off a payout opened with `from` whose coin was not sent |
| `GET /naira/payouts/:id` | The payout, with its latest status |
| `GET /naira/payouts?customerRef=` | Your latest payouts (50) |

### Who gets the USDC

Every order says so with `settle`. Klyro never guesses: an order without it is refused (`settle_required`).

| `settle` | Who is paid |
|---|---|
| `{ chain, asset, address }` | That address. Use it when the USDC belongs to your user |
| `{ to: 'app' }` | Your own settlement address. Use it when the money is yours. Your user gets nothing from Klyro |

- On Stellar, `address` is a G address with a USDC trustline (`no_trustline` if it has none) or a Klyro account's C address. Don't use an exchange
  address that needs a memo.
- Before you show the bank account, check that `order.settle.to`, `chain` and `address` are what you asked for.

### Receiving on another network

Give the network in `settle`. `GET /naira/networks` lists every `chain` and `asset`: Sui, Base, Ethereum, Solana,
Bitcoin, Tron, BNB Chain, Arbitrum, Optimism, Polygon, Avalanche, Monad, TON, Aptos and Starknet when their routes are up.

```ts
const quote = await klyro.quoteNairaOrder({ amountNgn: 5000, chain: 'base', asset: 'USDC', address: '0x…' }) // show this first
const { order } = await klyro.createNairaOrder({
  customerRef: user.id,
  amountNgn: 5000,
  idempotencyKey: `credits-${purchase.id}`,
  settle: { chain: 'base', asset: 'USDC', address: '0x…' },
})
```

- **USDC on Sui** goes there directly, with only the usual naira fee.
- **Everything else crosses a bridge.** Klyro adds 0.3% (at least 0.06 USDC), counted in `feeUsdc`, and the bridge takes its
  own cut. The amount is priced when the naira arrives, so `settle.expectedAmount` is null until then.
- **`received` means it is still crossing.** `naira.order.delivered` is sent once, when the money has arrived.
- **Check `settle.asRequested`.** With no route when the naira arrives, or if the bridge returns the money, the order is
  delivered as USDC to your Stellar settlement address, and `asRequested` is false. If the address was your user's, you now
  hold their money: send it on, or credit them.
- One order can carry up to 1,000 USDC. Addresses are checked, but one that belongs to somebody else cannot be undone.

### Paying out

With `amountNgn`, `POST /naira/payouts` returns a `deposit`:

```json
{ "chain": "stellar", "address": "G…", "memo": "1000000000000042", "muxed": "M…", "asset": "USDC",
  "amount": "10.05", "payoutUsdc": "10", "klyroFeeUsdc": "0.05", "expiresAt": "…" }
```

Send exactly `amount` USDC on Stellar to `address` **with `memo` as an ID memo** (or to `muxed`, which
carries the memo, from a contract wallet) before `expiresAt`. Klyro sends `payoutUsdc` to the payout
provider and keeps its fee. Too little is sent back to your settlement address and the payout fails;
any extra is sent back. A payout that fails after it was funded comes back in full, fee included.

Opening a payout does not pay it. Once one has expired unpaid, repeating its `idempotencyKey` (or `Idempotency-Key` header)
answers `409 payout_expired` with `payoutId`: never pay its old address, and open a new payout with a new key. When an app's
last three payouts all expire unpaid, its developer is emailed, at most once every three days, and the console's Problems tab says so.

### Cashing out any coin

Send `from` instead of `amountNgn`: `{ chain, asset, amount, refundTo }`. The `deposit` is then a one-time address on that
chain; send exactly `amount` of `asset` to it once, with `memo` when it is not null. Klyro swaps the coin to USDC, prices the
naira at that moment's rate and pays the bank.

- **Amounts are estimates until the swap finishes.** The status is `converting` meanwhile. `minNgn` in the quote is the least at today's rate.
- **Fees:** the swap's 0.3% plus a small fixed part, then the payout's 0.5%. The quote shows both, already taken off the naira.
- **A coin or chain Klyro can't take** answers `unsupported_asset`, naming what it can. Injective is one of them.
- **Refunds:** a failed swap returns the coin to `refundTo`. After the swap, a failed payout returns the USDC to your settlement address.
- `POST /naira/payouts/:id/cancel` works until the coin is sent. A coin sent after that comes back as USDC, to your settlement address.

`customerRef` is your own ID for the user (letters, digits and `. _ : @ -`, up to 64 characters).
`metadata` is yours (up to 2,000 characters of JSON) and comes back in every webhook.

## Order statuses and webhooks

Each change sends `naira.order.<status>`, signed in `X-Klyro-Signature` (`t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`).
If your endpoint fails, each event is retried for about three days and you are emailed. The console lists them and can send one again.

| Status | Meaning |
| --- | --- |
| `awaiting_payment` | Waiting for the user's bank transfer |
| `processing` | Naira received, buying USDC |
| `received` | USDC on its way to you |
| `delivered` | **The money has arrived, at your settlement address or at `settle.address`: credit the user** |
| `expired` | No transfer arrived in time |
| `failed` | The purchase failed |
| `refunding`, `refunded` | The user's naira is being, or has been, returned |

## Errors

Errors are JSON: `{ "error": "…", "code": "…" }`. Common codes: `customer_not_verified`,
`nin_not_verified`, `nin_in_use` (the NIN is already verified elsewhere with Linq),
`email_in_use` (the email is already registered with Linq; if it is your own customer, the message gives their `customerRef`),
`order_refused` (Klyro can't take this order, payout or customer: don't retry it),
`naira_off` (not enabled on this deployment), `settle_required` (say who gets the USDC), `unsupported_settlement` (see `/naira/networks`),
`bad_address`, `below_minimum`, `settle_limit` and `route_limit` (too little or too much for that network),
`bridge_refused` and `bridge_unavailable` (no route right now; an address on Stellar needs none), `onramp_unavailable` (try again shortly).

## Limits and fees

- Orders: from `minNgn` to `maxNgn` on `/naira/rate`; the naira provider also refuses an order above 1,000 USDC.
- Payouts: from ₦1,000 to ₦500,000 each.
- Klyro's fee, taken inside the payment: 0.5% of the USDC on collections (`feeBps` from `/naira/rate`), and
  0.5% on payouts, at most 5 USDC (`klyroFeeUsdc` on each payout). The provider may add a small naira fee, included in `amountNgn`.

## What Klyro takes

API calls are free, and there is no balance to top up. Klyro's fee is a percentage taken inside each payment:
the naira fees above, and **0.5%** of payments Klyro users make to your
apps through payment requests. Each request's `feePaidBy` decides who pays the 0.5%: `merchant` (taken from the
payment: on 10 USDC you receive 9.95) or `payer` (added on top: the payer pays 10.05 and you receive 10). When the
payer's wallet can't carry it (their allowlist is on, or they pay with a wallet PIN), no fee is taken. Dated
changes: [changelog](https://klyro.usestakesync.xyz/changelog).
- Naira payments run on mainnet only, and every order moves real money. Payouts are funded on Stellar, or with any coin `GET /naira/payouts/networks` lists.
