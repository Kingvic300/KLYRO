# @klyro/sdk

Payments for your app: take digital dollars or naira, and pay out to any Nigerian bank.

- **Klyro Connect (browser):** let people connect their Klyro wallet, pay, sign messages and approve spending sessions in a Klyro popup.
- **Naira (server):** your users pay in naira by bank transfer and you receive USDC; or pay naira out to any Nigerian bank account. Signed webhooks for every step.

- **Bridge (server or browser):** move USDC between chains from any wallet. Klyro returns unsigned transactions; the wallet signs. No API key.

The other server features need an API key from the [developer console](https://klyro.usestakesync.xyz/console). Access is by invitation: [request access](https://klyro.usestakesync.xyz/developers/apply).

## Install

```sh
npm i @klyro/sdk
```

## Connect (browser)

```ts
import { KlyroConnect } from '@klyro/sdk/connect'

const klyro = new KlyroConnect({ appId: 'app_…' })
const { address } = await klyro.connect()          // the user's Klyro wallet
const paid = await klyro.pay(paymentRequestId)      // { hash, address }
const signed = await klyro.signMessage('Log in to Acme') // verify it on your server
```

## Log in with Klyro

`signMessage` proves nothing until your server checks the result. The flow is: your server builds and stores a login message, the browser signs it in the Klyro popup, and your server verifies the signature and its own login checks before creating a session.

Your server builds the message. Put your domain, a random nonce of at least 32 bytes and an expiry (unix seconds, 5 minutes is plenty) in it, and store the exact message server-side against the nonce:

```
Log in to acme.example
Domain: acme.example
Nonce: <base64url, 32 random bytes>
Expires: <unix seconds>
```

On the client:

```ts
const { message } = await (await fetch('/login/challenge')).json() // the message from step 1
const signed = await klyro.signMessage(message)
await fetch('/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(signed) })
```

On the server, verify the signature with your API key, then apply your own checks:

```ts
import { KlyroServer } from '@klyro/sdk/connect/server'

const klyro = new KlyroServer({ apiKey: process.env.KLYRO_API_KEY! })
if (!(await klyro.verifyMessage(signed))) throw new Error('bad signature')
```

`verifyMessage` returns true only when the signature came from a passkey on that Klyro account, for your app and that exact message. It does not check expiry, nonce reuse or which of your users the address belongs to. Those stay yours, and all four matter:

- **Exact message.** Compare `signed.message` byte for byte with the message your server issued for this login attempt (looked up by the nonce in it). Never treat a message supplied by the client as "the message we asked for": a signature over an attacker-chosen message is worthless.
- **Domain and app.** The `Domain:` line must be your domain. Cryptographically the signature is bound to the app behind your API key (the popup signs a challenge derived from your app id and the exact message), so a signature made for another app fails `verifyMessage`. Use a separate API key per app and environment, and keep it on the server only.
- **Expiry.** Check the stored expiry before accepting, and reject afterwards. `verifyMessage` does not check it.
- **Nonce reuse.** Delete the nonce on its first submission, success or failure, and reject a nonce you have never issued or have already seen. A valid signature can otherwise be replayed until it expires. In production store pending logins in your database or Redis with the expiry as the TTL, and delete the nonce atomically. A signature that fails any check consumes the nonce too, so the user simply starts the login again.

Only after every check passes, map `signed.address` to your user (it must match the account the login attempt was for, when you know it) and create your session.

A complete Node server with no framework is in [`examples/login-server.ts`](examples/login-server.ts): it issues messages, consumes nonces and verifies with `verifyMessage`. Run its offline fixture demo first, then the real thing:

```sh
npx tsx sdk/examples/login-server.ts                                # fixture: valid, wrong message, replay
KLYRO_API_KEY=... npx tsx sdk/examples/login-server.ts              # server on http://127.0.0.1:8788
```

Do not replace `verifyMessage` with a local P-256 check against the client-supplied `publicKey`: anyone can generate their own passkey and sign a message claiming any address. The fixture mode in the example does a local check only because its registered fixture key stands in for the on-account check `verifyMessage` does for real.

Note on `src/login.ts`: its `KLYRO_LOGIN_V1` challenge is how a person signs in to their own Klyro wallet. It is a different flow from this one and is not what third-party apps use.

## Server: payments, naira and webhooks

```ts
import { KlyroServer, verifyWebhook } from '@klyro/sdk/connect/server'

const klyro = new KlyroServer({ apiKey: process.env.KLYRO_API_KEY! })

// Accept a USDC or XLM payment in the Klyro popup
const req = await klyro.createPaymentRequest({ to: 'G…', asset: 'USDC', amount: '10' })

// Collect naira: verify the user once, then open an order and show them order.payTo
await klyro.verifyNairaCustomer({ customerRef: user.id, firstName, lastName, email, phone, nin })
const { order } = await klyro.createNairaOrder({ customerRef: user.id, amountNgn: 5000, idempotencyKey: `buy-${id}`, metadata: { credits: 500 }, settle: { to: 'app' } }) // or settle: { chain: 'sui', address: user.suiAddress } to pay your user

// Webhooks: check the signature on the raw body
if (!verifyWebhook(rawBody, req.headers['x-klyro-signature'], process.env.KLYRO_WEBHOOK_SECRET!)) throw new Error('bad signature')
```

Naira guide (collections, payouts, statuses, errors): [CONNECT_NAIRA.md](https://github.com/Kingvic300/KLYRO/blob/main/docs/CONNECT_NAIRA.md).

## Solana (preview)

The root export is a Solana passkey-account client. **Preview only:** the Klyro Solana program is not deployed yet, so `approve()` returns a verified, signed approval without submitting it.

### Quick start


```ts
import { Klyro } from '@klyro/sdk'

const klyro = new Klyro({ cluster: 'devnet' })
const wallet = await klyro.connect({ create: true, label: 'Ada' }) // passkey prompt

const tx = wallet.prepare.transfer({ to: merchant, amount: 25 }) // USDC by default
console.log(tx.explain())          // title, summary, instructions, risks, blocked
const result = await wallet.approve(tx) // passkey prompt, 7 checks, then relay
```

No platform authenticator (for example Firefox on Linux) and no Bluetooth? Use a PIN-locked browser key:

```ts
const wallet = await klyro.connect({ method: 'pin', pin: '2580', create: true })
await wallet.approve(tx, { pin: '2580' })
```

### API

| Call | Does |
| --- | --- |
| `new Klyro({ cluster, rpc, programId, apiUrl, rpId, storage })` | Client. All options optional. |
| `klyro.capabilities()` | Which authenticators this device has. |
| `klyro.connect({ create, label, method, pin })` | Sign in or create. Returns a `Wallet`. |
| `klyro.restore(backup, pin?)` | Restore from `wallet.backup()`. |
| `klyro.price()` | SOL price in USDC. |
| `klyro.resolveName('name.sol')` | Owner of a .sol name. |
| `wallet.address`, `wallet.vault` | Smart account and deposit address. |
| `wallet.balances()` | `{ sol, usdc, solPrice, totalUsd }` |
| `wallet.prepare.transfer({ to, amount, asset, memo })` | USDC (default) or SOL. |
| `wallet.prepare.addGuardian / removeGuardian / recoveryConfig` | Recovery setup. |
| `wallet.prepare.limits({ perTxUsd, dailyUsd, allowNewRecipients })` | Spending policy. |
| `wallet.prepare.sponsorship({ enabled })` | Fee mode. |
| `wallet.sessions.create({ app, limitUsd, hours, programs })` | Returns `{ publicKey, secretKey, tx }`. |
| `wallet.sessions.revoke(publicKey)` | Revoke transaction. |
| `tx.explain()` | Readable summary and risks. |
| `wallet.approve(tx, { pin })` | Sign, verify, relay. Throws `KlyroError` on a blocked transaction. |
| `wallet.backup()` | JSON for `klyro.restore()`. |

### Solana relayer (server)

```ts
import { Relayer, verifyApproval } from '@klyro/sdk/server'

const relayer = new Relayer({
  origins: ['https://app.example.com'],
  rpId: 'app.example.com',
  dailyTxPerAccount: 25,
  submit: async ({ account, message, approval }) => sendWithPaymaster(account, message, approval),
})

app.post('/relay', async (req, res) => {
  const out = await relayer.relay(req.body)
  res.status(out.status).json(out.body)
})
```

`verifyApproval` runs the same checks as the program: ceremony type, challenge bound to the message, origin, relying party, user present and verified, replay counter, and the P-256 signature.

### Errors (Solana)

`KlyroError.code`: `blocked_by_policy`, `signature_mismatch`, `not_found`, `invalid_request`, `invalid_network`, `relay_failed`, plus server codes passed through.

## Move USDC between chains

```ts
import { KlyroBridge } from '@klyro/sdk/bridge'

const bridge = new KlyroBridge()
const quote = await bridge.quote({ from: 'base', to: 'solana', amount: '25', recipient })
// Show quote.fees.total, quote.recipientGets and the recipient. Then:
const transfer = await bridge.prepare({ from: 'base', to: 'solana', amount: '25', sender, recipient, maxFee: quote.fees.total })
for (const step of transfer.steps) await sendWithTheirWallet(step.tx) // in order, each one landed before the next
```

When `transfer.again` is true, prepare again once the steps have landed. Follow it with `bridge.status(from, burnHash)`. A state of `claimable` needs one more transaction: `bridge.claim(from, burnHash, payer)`. A transfer can't be undone, so have the person check the recipient.

## Licence

MIT. The files in `src/bridge` are adapted from [Xebra](https://github.com/xebra-org/xebra) and stay under Apache-2.0: see `LICENSE-APACHE-xebra`.
