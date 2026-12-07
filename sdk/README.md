# @klyro/sdk

Passkey wallets and naira payments for your app, on Stellar.

- **Klyro Connect (browser):** let people connect their Klyro wallet, pay, sign messages and approve spending sessions in a Klyro popup. Passkey, no seed phrase, fees covered.
- **Naira (server):** your users pay in naira by bank transfer and you receive USDC; or pay naira out to any Nigerian bank account. Signed webhooks for every step.

Server features need an API key from the [developer console](https://klyro.usestakesync.xyz/console). Access is by invitation: [request access](https://klyro.usestakesync.xyz/developers/apply).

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

## Server: payments, naira and webhooks

```ts
import { KlyroServer, verifyWebhook } from '@klyro/sdk/connect/server'

const klyro = new KlyroServer({ apiKey: process.env.KLYRO_API_KEY! })

// Accept a USDC or XLM payment in the Klyro popup
const req = await klyro.createPaymentRequest({ to: 'G…', asset: 'USDC', amount: '10' })

// Collect naira: verify the user once, then open an order and show them order.payTo
await klyro.verifyNairaCustomer({ customerRef: user.id, firstName, lastName, email, phone, nin })
const { order } = await klyro.createNairaOrder({ customerRef: user.id, amountNgn: 5000, idempotencyKey: `buy-${id}`, metadata: { credits: 500 } })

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
