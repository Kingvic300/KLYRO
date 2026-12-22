# Stellar Hacks: Full Orbit

What was built for the hackathon, what a judge can confirm, and what is not finished. The window opened on 14 December
2026 at 16:00 UTC; every commit below is after that. Written 22 December 2026.

## Who it is for

Nigerians who are paid in dollars and spend in naira. Clients pay from whatever chain and wallet they use. The person
wants one balance, in USDC, that they own, and a way to their bank.

## What is new

### Klyro ID and the payment link

Getting paid across chains normally means asking "which network?" and pasting the right address. A Klyro ID is one name.
`/pay/<name>` needs no account from the payer: they pick a coin and network, and the page gives a one-time address.
NEAR Intents converts it, and the owner receives USDC in a Soroban account that only their passkey controls.

- The same name is a Stellar federation address (SEP-2), so Stellar wallets that support federation can pay it directly.
- Names that look like another name (`0`/`o`, `1`/`l`) or pose as Klyro, a bank or an exchange are refused.
- A changed name keeps paying its owner for 90 days, and nobody else can take it.
- An address is never shown on a network where the owner could not spend what arrives.

Code: `backend/src/service/ids/`, `backend/src/service/pay-link.service.ts`, `frontend/src/pages/PayName.tsx`.
Rules: [KLYRO_ID.md](KLYRO_ID.md). Tests: `universal-id.test.ts`, `pay-link.test.ts`.
Commits: `c2052eb`, `10c59e7`, `9a0a42f`, `11a4ccb`.

### Payday

[Payday](https://klyro.usestakesync.xyz/app/payday) shares out each USDC payment as its owner set: keep, people, bank.

- A person's share is sent by a session key the owner approved once. The account contract holds that key to one recipient, one token, a total and an end date.
- The bank share is only set aside. It moves when the owner approves a cash-out with the passkey.
- Swaps, refunds and dollars bought with naira are not income, so they are not split.
- One person can be stopped, or the whole split cancelled, from the same page.
- Code: `backend/src/service/stellar/payday.ts`, `frontend/src/pages/app/Payday.tsx`. Tests: `backend/test/stellar/payday.test.ts`.

### The account contract

- `upgrade` only runs code announced 24 hours earlier with `propose_upgrade`. The owner or any guardian can cancel it.
- Once a recovery has enough approvals and is counting down, one guardian cannot restart it with a different key.

Code: `contracts/stellar/account/src/lib.rs`. Commit: `0bc2d14`.

### Refusals that say why

Soroban reports every rule an account breaks as `Error(Auth, InvalidAction)`. Klyro now reads the account's own error
from the simulation, so the app says "Over the daily limit" or "The account is locked" instead of naming three possible
causes. Code: `refusalCode` in `backend/src/service/stellar/core.ts`.

### Everyday safety

- Look-alike recipients refused, and look-alike senders marked as likely scams: `7d39de1`.
- Exchange deposit addresses that need a memo are stopped when none is given: `1b91c1b`.
- Cancel screens for bills, requests, cash-outs, splits and automations: `b60ed27`.
- Fixes to purchases, refunds and Bitcoin sends that could get stuck or pay twice: `cb3d3d9`.
- A public transparency page: `413162c`.

## What you can confirm

| Claim | How |
|---|---|
| The contract enforces limits, allowlist, lock, session budgets and the upgrade delay | `npm run prove -w backend` (testnet, no setup) |
| The testnet contract is this source | Build it with `stellar contract build` (CLI 28.1.0) and compare the hash of `klyro_account.wasm` with the factory's `account_wasm`: `5cc4400f2cd1bee3b341c102e3121e41cf85b347a2e1264a384ad95fa2e0b2ac` |
| Klyro runs on mainnet | Factory [`CAP37H4D…`](https://stellar.expert/explorer/public/contract/CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q), and `GET /v1/stellar/transparency` |
| USDC has left Stellar through CCTP | [Burn on 14 December](https://stellar.expert/explorer/public/tx/72de4cdbc32f0f05854a92472e096b95bc449ee6816a82a2304a9e2458ec8e3b) |
| The tests pass | [Tests workflow](https://github.com/Kingvic300/KLYRO/actions/workflows/tests.yml) |

## What is not finished

- **No outside audit.** Our own review, with its open findings, is [CONTRACT_AUDIT.md](CONTRACT_AUDIT.md).
- **Mainnet runs the account code from before the window** (`71ea4026…`). The upgrade delay and the recovery fix are on
  testnet only.
- **Loosening a rule has no delay.** Whoever holds an unlocked signing device can raise the limits at once.
- **Small so far:** 13 wallets and 26 confirmed payments on mainnet on 22 December 2026.
- **Wallets on Base, Monad and Sui have no limits or recovery.** Only the Stellar account does.
- **A converted payment passes through Klyro's account** on its way to the owner. The page says so.
- The older Solana version is still in the repo and is not part of this entry.
