# Klyro on Stellar

Stellar is Klyro's first network. People sign in with a passkey. Klyro deploys a smart account on Stellar (Soroban) for that passkey and pays every network fee.

## How a payment works

```
browser ──structured action──▶ backend /v1/stellar/prepare ──simulate──▶ Stellar RPC
        ◀── summary, balance changes, risk checks, 32-byte payload ──
browser ──passkey signs the payload──▶ /v1/stellar/submit ──paymaster-paid tx──▶ klyro-account contract
```

- The browser only ever talks to the Klyro backend. It never talks to Linq, price APIs, other chains' RPCs or the contract directly.
- The backend builds the only invocation an action maps to, simulates it, explains it, and checks it against the account's rules and the user's KYC tier. A blocked action is never offered for signing.
- On submit, the backend checks the WebAuthn origin (the contract cannot see it), then sends the transaction. The contract then checks the passkey signature and its own rules again.

## Features and state

| Area | Feature | State |
| --- | --- | --- |
| Security | Daily and per-transfer limits per token | Enforced by the contract for every signer |
| | Address allowlist | Enforced by the contract (transfers and approvals) |
| | Emergency lock, by the owner or any guardian | Enforced by the contract; only the owner's passkey unlocks |
| | Unlimited approvals refused | Enforced by the contract (2^100 or more) |
| | Transaction simulation and review | Every action, from the server's simulation |
| | Risk detection | Lock, allowlist, limits, balance, drainer denylist, missing or new recipients, contract recipients, approvals, device and protection changes |
| | Devices (passkeys): list, label, add, revoke | Working; up to 5; the last one can't be removed |
| | Security timeline | Sign-ins, devices, settings, lock, sessions, recovery, verification, transfers |
| Smart account | Session keys (amount, token, expiry, optional fixed recipient) | Enforced by the contract; voided by a recovery and by the lock |
| | Guardian recovery with a timelock the owner can cancel | Enforced by the contract |
| | Gas sponsorship | Every transaction; users never hold XLM for fees |
| | Batching (up to 10 calls, all or nothing) | `execute`, each call held to the same rules |
| | Account upgrade | `upgrade(wasm_hash)`, owner only; API action only, no screen yet |
| | Multi-device | Several passkeys on one account |
| Payments | Pay screen: scan, amount, passkey | Working (camera scan where the browser supports BarcodeDetector) |
| | Payment links, request money, live status | Working; the amount and recipient are enforced at payment |
| | Receipts | Public page per transaction hash |
| | Recurring payments | A session key fixed to the payee and capped at the total; up to 30 days per schedule |
| | Status tracking | open, pending, paid, failed, expired (refunded is reserved) |
| KYC tiers | Tier 0 receive only; Tier 1 NIN; Tier 2 BVN; Tier 3 address and ID with staff review | Enforced by the backend before it signs; limits shown in naira |
| Portfolio | Net worth and 30-day history, allocation, P&L (from the average entry price you enter), spending insights, watchlist, plain-words activity search | Working |
| Networks | Watch-only balances on Solana, Ethereum, Base, Starknet and Sui; network-mismatch warnings; RPC health; token discovery | Working, read-only |
| Developers | Payment request API, signed webhooks, session permissions, testnet sandbox | Working; see the Connect page in the app |

## Not built yet

- Cross-chain transfers (bridging).
- Accounts on networks other than Stellar and Solana. Other networks are watch-only.
- Paying fees in stablecoins. Klyro sponsors every fee, so nothing needs to be paid.
- A wallet-connection SDK and embedded-wallet widget for other apps, and a developer dashboard with API keys and usage billing.
- Merchant payments, airtime and electricity bills on Stellar. The Naira rails (Linq) exist for Solana but are disabled until Linq's API is verified.
- AI-written explanations. Explanations are generated from decoded data (no model involved), as the feature list asked.

## KYC tiers

| Tier | Needs | Per transfer | Per day |
| --- | --- | --- | --- |
| 0 | Nothing | Receive only | Receive only |
| 1 | NIN (name and date of birth must match) | $50 | $200 |
| 2 | BVN (same name as the NIN) | $500 | $2,000 |
| 3 | Address and a government ID, reviewed by staff | $5,000 | $25,000 |

- NIN and BVN numbers are never stored, only an HMAC (keyed with `KYC_HASH_SECRET`) and the last 4 digits. The HMAC stops one identity from verifying many accounts.
- `KYC_PROVIDER=dojah` uses Dojah's NIN and BVN lookups. It was written from Dojah's documentation and has not been run against their live API.
- `KYC_PROVIDER=mock` is for development only: numbers starting `000` fail, and production refuses to start with it.
- If `KYC_PROVIDER` is unset, development uses `mock` and production uses `none`. With `none`, tier limits are off.
- Tier 3 reviews: `POST /v1/stellar/admin/kyc/:address/review` with `Authorization: Bearer $ADMIN_TOKEN` and a body of `{ "approve": true }`.
- The limits are enforced by the relayer, because Klyro pays every fee. Someone who submits transactions to the contract themselves, paying their own fees, is held only to the contract's limits. To make a tier binding on-chain, also set matching contract limits.

## Webhooks

`X-Klyro-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. The key is the request's `webhookSecret`. Klyro retries with backoff up to 8 times, for about a day, then marks the delivery dead. Webhook URLs must use https and must not point at private addresses.

## Run and test

```sh
# backend/.env: STELLAR_FACTORY_ID, STELLAR_PAYMASTER_SECRET, KYC_PROVIDER=mock (see .env.example)
npm run migrate -w backend && npm run server
npm run test:stellar -w backend                                # unit tests (offline)
STELLAR_E2E=1 npm run test:stellar -w backend                  # the API end to end on testnet
npx tsx frontend/e2e/stellar.e2e.ts                            # the screens in Chromium, virtual passkey, testnet
npx tsx backend/scripts/stellar-smoke.ts                       # the contract alone on testnet
cd contracts/stellar && cargo test                             # 15 contract tests
```
