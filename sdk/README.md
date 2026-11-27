# @klyro/sdk

Passkey smart accounts for Solana. Users sign in with Face ID, a fingerprint, a security key, or a PIN-locked browser key. Your app prepares readable transactions, the user approves them with their passkey, and a relayer submits them with sponsored fees.

> Status: devnet preview. The Klyro on-chain program is not deployed yet, so `approve()` returns a fully verified, signed approval (`status: "signed"`). With `apiUrl` set it is posted to your relayer.

## Install

```sh
npm i @klyro/sdk
```

## Quick start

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

## API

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

## Server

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

## Errors

`KlyroError.code`: `blocked_by_policy`, `signature_mismatch`, `not_found`, `invalid_request`, `invalid_network`, `relay_failed`, plus server codes passed through.
