# Cross-chain USDC, naira settlement and payment orchestration: audit and plan

Written 2026-12-09 against `main` at `6ea851c`. This maps the cross-chain and settlement brief onto what
Klyro already has.

**Progress:** Paycrest switched off explicitly (`PAYCREST_ENABLED=0`; naira is Linq only). Phase 1 shipped:
payment records projected from every order, legs and status history, `Idempotency-Key` on Connect
writes, wallet, app and staff routes (see `API_CONTRACT.md`, Payments). Decisions: keep today's palette.

## 1. What exists today

| Area | What is there | State |
| --- | --- | --- |
| Smart account | Soroban account contract (`contracts/stellar/account`): passkeys, per-token limits, allowlist, lock, guardians and timelocked recovery, session keys fixed to one token, one recipient and a total | Live on Stellar; the core product |
| Other chains | Starknet: prepare, submit, sessions, swaps, receipts. Sui: prepare and submit. EVM: Coinbase Smart Wallet address and balances on several networks, **`canSend: false`**. Solana: the original Anchor program, now behind `legacy` flags | Stellar is the only chain with the full payment, security and naira stack |
| Batch payments | Stellar `batch` action (up to 10 transfers, atomic in one invocation); Pay → "Several" in the app | Live, Stellar only |
| Recurring and rules | `stellar_recurring` (schedules) and `automation_rules` (split income, cap a balance, pay at a price), both on contract-enforced session keys | Live (shipped today) |
| Payment links and requests | `/v1/connect/payment-requests`, refunds, Klyro payouts, merchants | Live |
| Bridge out | NEAR Intents 1Click (`stellar/bridge.ts`): XLM or USDC from Stellar to Ethereum, Base, Arbitrum, Solana, Sui and Starknet. A solver network, **not** CCTP and not always native USDC on arrival | Live, mainnet only |
| Circle CCTP V2 | `service/cctp/cctp.ts` and `gateway/base.ts`: Stellar (domain 27) ⇄ Base (domain 6), burn, attestation polling, `mint_and_forward` on Stellar, `receiveMessage` on Base, 6/7-decimal conversion | Written and tested for the Paycrest rail; **not wired to anything** since `a07fabb` |
| Naira | Linq: buy USDC/XLM with naira, cash-out to a bank, airtime and bills, Connect collections and payouts, `/v1/webhooks/linq` | Live behind `LINQ_ENABLED` |
| Paycrest | `gateway/paycrest.ts` (rates, banks, orders both ways, HMAC webhooks), migrations 037–041 | In the tree, **unused**: Paycrest refused the account (`97ed6cb`) and naira went back to Linq |
| Ledger | Double-entry, append-only, balanced per currency by a deferred trigger; journals for cash-outs, purchases and bills from real tx hashes; outbox; daily reconciliation, including reading Linq back | Live (`043`) |
| Developer platform | Apps, scoped keys (server and read keys), rotation, usage and billing, signed webhooks with `webhook_deliveries` retries, the `sdk/` TypeScript client, the Connect popup | Live; no sandbox environment, no idempotency keys |
| Notifications | Security alerts, receipts for money received (shipped today), queued account notifications | Live |
| Disputes | None | Not built |

## 2. Gaps against the brief

1. **No user-facing CCTP.** The library exists, but it only ever served Klyro's own settlement wallet.
2. **Only Stellar accounts can send.** EVM is read-only, Sui and Starknet send but have none of the limits,
   allowlist, recovery or naira. A route that starts on another chain has to be signed by an account on that chain.
3. **No unified payment record.** Cash-outs, purchases, bills, bridges, batches and payouts each have their own
   table and status words. The ledger journals three of them.
4. **No idempotency keys** on public API writes; duplicates are blocked per flow (memos, unique claims), not per request.
5. **No sandbox.** Developer keys are production only.
6. **No dispute records**, beyond what staff see in the admin console.
7. **Batch execution is Stellar only** and capped at 10.

## 3. Proposed architecture (inside the existing NestJS backend; no new services)

```
payments/            the orchestration engine
  intents.ts         payment_intents: one row per thing the user or an app asked for, its own state machine
  legs.ts            payment_legs: each step that moves money (source tx, CCTP message, mint, bank payout), status per leg
  routes.ts          route discovery: asks each adapter what it can do; refuses before signing
  adapters/
    chain/stellar.ts   wraps today's actions.ts / core.ts
    chain/base.ts      wraps gateway/base.ts (Klyro-paid gas for receiveMessage only)
    cctp.ts            wraps service/cctp/cctp.ts; leg states: burned → attested → minted
    fiat/linq.ts       wraps today's cashout.ts / onramp.ts (no behaviour change)
    fiat/paycrest.ts   wraps gateway/paycrest.ts; off until the account is approved
  monitor.ts         one worker over open legs: confirmations, attestations, timeouts → "requires attention"
ledger/              unchanged; gains journals for intents and legs
```

The existing tables stay. A cash-out keeps its `cashout_orders` row; its intent and legs point to it, so nothing
that works today changes shape. Statuses follow the brief (Created … Requires Attention), and an intent is only
Completed when its last leg is confirmed: a CCTP transfer needs the mint on the destination chain, a cash-out
needs Linq's paid status.

Security reuses the account contract. A cross-chain burn from Stellar is an ordinary invocation the user signs
with a passkey, so limits, allowlist and lock apply. API keys never sign: an app creates an intent; the user approves it.

## 4. Phases, each shippable on its own

| Phase | Scope | Needs from outside |
| --- | --- | --- |
| 1. Foundation (done) | `payment_intents` and `payment_legs`, state machine, `Idempotency-Key` on public writes, ledger journals for legs, unified Activity filter | Nothing |
| 2. Stellar → Base by CCTP (done, route A) | Route discovery (Stellar and Base only, the pair already proven in code), the user pays Klyro and Klyro's paymaster burns (the account contract refuses `approve` of a limited token, and the burn needs an allowance), Circle attestation, Klyro relays `receiveMessage` on Base, tracking and recovery (a burned-but-unminted message can always be minted later: show it, let anyone retry the mint, never re-burn) | A funded Base relayer key (`PAYCREST_BASE_SETTLEMENT_KEY` or a new `BASE_RELAYER_KEY`), `BASE_RPC_URL` |
| 3. Base → Stellar and more chains | Needs a user account that can sign on the source chain. EVM `canSend` is false today, so this waits for EVM sending; each extra chain is checked against Circle's published CCTP V2 domain list first | EVM send support; per-chain verification |
| 4. Naira through the engine | Linq cash-out and purchase as fiat adapters with separate fiat and chain statuses; Paycrest adapter re-enabled if approved | Paycrest account approval (refused so far) |
| 5. Developers | `/v1/connect/intents`, route and network listing, webhooks for the brief's event names, sandbox keys on testnet, SDK methods, docs | Testnet Linq/Paycrest sandboxes if a fiat sandbox is wanted |
| 6. Reliability | Disputes (user report, evidence upload, staff decision, notifications), unresolved-transfer views, alerting | Nothing |

## 5. What stays out of scope until decided

- **Provider marketplace:** only the adapter interface is designed for it now.
- **Unverified bridges:** NEAR Intents stays, labelled as a bridge with its own terms. It is never presented as CCTP or as native USDC.

## 6. Decisions needed

1. **Paycrest.** It refused the account. Build only the Linq adapter for now and keep Paycrest dormant?
2. **Colours.** The brief asks for charcoal/navy with cyan/teal/mint accents. Klyro moved away from navy and teal
   on purpose: they are Veil's colours (`#002E5D`, `#00A7B5`). Keep today's palette?
3. **First route.** Phase 2 (Stellar → Base, user-signed) is the only cross-chain route Klyro can execute end to
   end today without new wallet work. Start there?
4. **Regulatory.** Cross-chain transfers and naira settlement for third-party apps may need licensing (Nigeria:
   SEC Nigeria, CBN) and Circle's terms for CCTP relaying. This plan assumes those are handled outside the code.
