# Klyro on Stellar

Stellar is Klyro's first network. People sign in with a passkey. Klyro gives that passkey a smart account address on Stellar (Soroban) at once, and deploys the account at its first outgoing transaction, once it holds money (Klyro pays for that). Klyro pays the network fee of 3 transactions a day, cash-outs and bridges; past that, users pay in USDC.

## How a payment works

```
browser ──structured action──▶ backend /v1/stellar/prepare ──simulate──▶ Stellar RPC
        ◀── summary, balance changes, risk checks, 32-byte payload ──
browser ──passkey signs the payload──▶ /v1/stellar/submit ──paymaster-paid tx──▶ klyro-account contract
```

- The browser only ever talks to the Klyro backend. It never talks to Linq, price APIs, other chains' RPCs or the contract directly.
- The backend builds the only invocation an action maps to, simulates it, explains it, and checks it against the account's rules. A blocked action is never offered for signing.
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
| | Gas sponsorship | Account creation, 3 transactions a day, cash-outs and bridges; users never hold XLM for fees |
| | Batching (up to 10 calls, all or nothing) | `execute`, each call held to the same rules |
| | Account upgrade | `upgrade(wasm_hash)`, owner only; API action only, no screen yet |
| | Multi-device | Several passkeys on one account |
| Payments | Pay screen: scan, amount, passkey | Working (camera scan where the browser supports BarcodeDetector) |
| | Payment links, request money, live status | Working; the amount and recipient are enforced at payment |
| | Receipts | Public page per transaction hash |
| | Recurring payments | A session key fixed to the payee and capped at the total; up to 30 days per schedule |
| | Status tracking | open, pending, paid, failed, expired (refunded is reserved) |
| NIN | Checked by Linq when a wallet first buys or cashes out with naira | No account tiers or Klyro-side transfer limits; the account's own on-chain limits apply |
| Portfolio | Net worth and 30-day history, allocation, P&L (from the average entry price you enter), spending insights, watchlist, plain-words activity search | Working |
| Networks | Watch-only balances on Solana, Ethereum, Base, Starknet and Sui; network-mismatch warnings; RPC health; token discovery | Working, read-only |
| Developers | Payment request API, signed webhooks, session permissions, testnet sandbox | Working; see the Connect page in the app |

## Added since

| Feature | State |
| --- | --- |
| Fees in USDC | Klyro pays for account creation, for cash-outs and bridges (their own fee covers it), and for `STELLAR_SPONSORED_PER_DAY` transactions per account a day (default 3). Every other fee is the user's, in USDC, priced at the network cost plus 50% (at least 0.001 USDC). Every fee is paid in the same transaction as the action, never later: a payment, swap or approval carries its USDC fee in one `execute` batch. A swap also pays Klyro's swap fee, `STELLAR_SWAP_FEE_BPS` of the amount (default 20 = 0.2%), taken from its input in that batch. Settings changes can't carry a payment (the account refuses batched calls into itself), so Klyro pays for them, up to `STELLAR_SETTINGS_PER_DAY` a day (default 20; lock and unlock always go through). Recurring payments are Klyro-paid (their session key can only pay its one recipient). Fees owed from before this change (`stellar_fees_owed`) are settled by the next payment, swap or approval when the account holds the USDC. Tested on testnet. |
| Approval notifications | When a computer asks the phone to approve, every browser that turned on Settings › Approval requests gets a Web Push notification, even with Klyro closed; tapping it opens the request. Needs `WEB_PUSH_PUBLIC_KEY` and `WEB_PUSH_PRIVATE_KEY` (`npx web-push generate-vapid-keys`). Only real push services are accepted as endpoints. On iPhone, Klyro must be added to the Home Screen first. |
| Account upgrade screen | Security compares the account's code with the factory's latest and offers an owner-approved upgrade. |
| Airtime, data, electricity, TV | Paid in USDC. Klyro buys the product after payment, or refunds automatically. Providers: VTpass (written from their docs, untested live) or a development mock. Delivery and refund tested on testnet. |
| Merchants | A registry with staff verification. Verified merchants show by name with a badge and appear in a directory in Pay. |
| Klyro Connect | Developer dashboard (apps, hashed API keys, allowed origins, webhooks, metered usage, bill estimate). A popup for connect, pay, sign and session requests that can create a passkey wallet in place. `@klyro/sdk/connect` and `@klyro/sdk/connect/server`. Tested in Chromium from a third-party origin. Billing is metered, not charged: no payment processor is connected. |
| Sui | The passkey's native Sui address, with Klyro-sponsored gas, a dry-run preview and send. Tested on Sui devnet. Klyro's rules apply only to transactions Klyro sponsors. |
| Starknet | A passkey account in Cairo with sponsored execution, a lock and daily limits (`contracts/starknet`, 4 snforge tests with real WebAuthn signatures). **Not deployed:** Sepolia refuses Sierra 1.9.5 from Cairo 2.21; it needs a Cairo 2.12 build. |
| Bridging out | USDC and XLM to Ethereum, Base, Arbitrum, Solana, Sui and Starknet through NEAR Intents 1Click (Networks page). Soroban transactions can't carry a memo, so the account pays 1Click's deposit address as a muxed M address with the memo as its ID. 1Click won't refund to a contract, so refunds go to `STELLAR_BRIDGE_REFUND_TO` (default: the paymaster) and the worker pays the user back once. Off unless `STELLAR_BRIDGE_ENABLED=1`; mainnet only, because 1Click has no testnet. Tested on testnet against a stand-in for 1Click: the muxed deposit, tracking and refund. **A real mainnet bridge has not been run.** |
| Swaps | XLM ⇄ USDC from the account through the Soroswap router (`STELLAR_SWAP_ROUTER`, defaults to Soroswap's deployment). The router pulls the input through the account's own authorization, so limits, lock and allowlist apply; a minimum out from a fresh quote is signed, or nothing is swapped. Tested on testnet with a real passkey-signed swap. |
| Mainnet operations | `scripts/stellar-deploy.ts` deploys in one command (dry run first, re-runnable). An hourly upkeep renews the shared code and factory rent, restores archived accounts when used, watches the paymaster's XLM and USDC and warns when they run low (sign-ups are never paused). `GET /v1/stellar/health` shows all of it. Deploy and upkeep tested on testnet. |
| Muxed (M) addresses | Transfers accept M addresses. A SEP-7 link with a numeric memo (`MEMO_ID`) is paid to the M address. A text or hash memo is refused, because a Klyro account can't send one. |
| Base (EVM) | The passkey's Coinbase Smart Wallet address on Base and Base Sepolia (from the live factory), with balances. Receive only: sending needs a bundler and gas. |

## Starknet inside the same wallet

Creating a Klyro wallet creates two accounts: the Stellar one and a Starknet one
(`contracts/starknet`), both owned by the same passkey. Klyro deploys the Starknet account at sign-up
(paid by the relayer), so every device and protection added later lands on both. A wallet made before
Starknet was turned on gets its account the first time it is opened. The user sees one wallet:

- Home and Pay show the balances of both accounts added together (USDC, XLM, STRK, ETH).
- Paying a `0x…` address uses the Starknet account and its balance; any other address uses Stellar.
- Receive offers both addresses. The Starknet one needs no memo.
- History and receipts list both.
- Lock, unlock, limits, allowlist and devices apply to both accounts. A change made in Security is made
  on both, with a passkey check for each.
- Free transactions are shared: 3 a day across the wallet, then a small USDC fee.
- Delete account lists every holding on each network, and the user enters a separate address for each one.

The backend is `/v1/starknet` (`backend/src/service/starknet*`), the same prepare/submit flow as
Stellar: simulation, risk checks, the relayer, and deployment at the first outgoing transaction.

Not built on Starknet: naira, bills, swap and bridge. USDC is shown merged, but a payment uses the
balance on the recipient's network. Nothing moves money between the two networks yet. Devices added
before Starknet was turned on are added there from Security ("Finish setting up").

## Still not built

- **Starknet deployment** and **EVM sending**. See the table above for what each needs.

## NIN

- There are no account tiers and no Klyro-side transfer limits. The account's own on-chain limits still apply.
- Linq checks the NIN when a wallet sets up naira payments (`POST /v1/stellar/accounts/:address/onramp/customer`).
- The NIN is never stored, only an HMAC (keyed with `KYC_HASH_SECRET`) and the last 4 digits. The HMAC stops one NIN from verifying many wallets.

## Webhooks

`X-Klyro-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. The key is the request's `webhookSecret`. Klyro retries with backoff up to 8 times, for about a day, then marks the delivery dead. Webhook URLs must use https and must not point at private addresses.

## Run and test

```sh
# backend/.env: STELLAR_FACTORY_ID, STELLAR_PAYMASTER_SECRET (see .env.example)
npm run migrate -w backend && npm run server
npm run test:stellar -w backend                                # unit tests (offline)
STELLAR_E2E=1 npm run test:stellar -w backend                  # the API end to end on testnet
npx tsx frontend/e2e/stellar.e2e.ts                            # the screens in Chromium, virtual passkey, testnet
npx tsx backend/scripts/stellar-smoke.ts                       # the contract alone on testnet
npx tsx frontend/e2e/connect.e2e.ts                            # Klyro Connect popup from another origin
SUI_E2E=1 npm run test:stellar -w backend                      # Sui on devnet
cd contracts/starknet && snforge test                          # Starknet account
cd contracts/stellar && cargo test                             # 15 contract tests
```
