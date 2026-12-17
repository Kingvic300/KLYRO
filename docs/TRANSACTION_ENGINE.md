# Transaction lifecycle and recovery: audit and plan (14 Dec 2026)

> **Partly built since.** The payment states and allowed transitions are in `backend/src/service/payments/lifecycle.ts`. Check the code before relying on "not built" below.

Status: proposal. Nothing below "Plan" is built. Audit is from reading the code; areas marked (not reviewed) were not checked.

## What already exists

| Spec area | Today | Where |
|---|---|---|
| Central record | `payment_intents` + `payment_legs`, projected from order rows via `payment_outbox` | `service/payments/payments.ts`, `migrations/046` |
| Event history | `payment_events`, updates blocked by trigger | `migrations/046` |
| Double-entry ledger | Append-only, balance enforced by trigger, integer units | `service/ledger/ledger.ts`, `migrations/043` |
| Reconciliation | Daily: books vs orders vs Linq; results are logged | `ledger.ts`, `ledger/linq-check.ts` |
| Outbox | Payment and ledger outboxes; webhook deliveries retry then go `dead` | `migrations/043`, `046`, `stellar/webhooks.ts` |
| Idempotency | `Idempotency-Key` on developer API writes only | `interceptors/idempotency.interceptor.ts` |
| Self-healing sends | Onramp delivery, cash-out refund, bill refund | `stellar/payouts.ts` |
| Disputes, staff roles, audit, locks | Present | `migrations/060-063`, `admin/roles.ts` |
| Chain adapters | Derive, deployed, balances, keys. No submit or status | `chains/` |

## Gaps

1. **The central record only observes.** Each flow has its own statuses and writes them itself. Nothing rejects an invalid transition; a change out of a final status is only noted.
2. **Coverage is partial.** No record for plain wallet sends, token buys, Klyro payouts, wallet moves, deposit forwarding, treasury moves, Sui rescues.
3. **No UNKNOWN state.** A timeout and work in progress both show as `processing` or a `'sending'` marker.
4. **Stuck sends.** These still have no saved hash before broadcast: cash-out deposit and forwarding, bridge, wallet moves, deposit forwarding, buys, payouts, treasury.
5. **Ledger covers cash-out, onramp, bill and CCTP only.** No bridge, buys, wallet moves or treasury.
6. **No refund entity.** Refunds are columns on orders (developer API refunds are payouts). No partial-refund total or refund lifecycle for naira flows.
7. **Unknown provider outcome.** A bill stays `paid` with no deadline if Linq never answers. A crash during the Linq call leaves no `provider_ref`.
8. **No alerting.** Reconciliation findings, low gas and failed refunds only reach logs.
9. **Controls.** No second approval for staff money actions; per-order naira limits exist, per-user daily limits were not found.
10. **Single instance assumed.** Paymaster transactions queue inside one process.
11. **Backups** stay on the database's own server.

(Not reviewed: current Linq webhook verification, Sui and Starknet failure handling, rate limits across all routes, float use outside the money paths.)

## Proposed architecture

Keep the monolith and extend what exists. No new services, no second ledger, no second transaction table.

- `payment_intents` becomes the one lifecycle record. A single `transition(intent, to, reason)` function is the only writer of its status, with an allowed-moves table.
- Order tables and workers stay. They report facts; the engine decides the status.
- Every send goes through `payouts` (hash saved before broadcast). Extend `fate()` to Sui digests and Starknet receipts behind the chain adapter.
- New `refunds` table (own id, parent intent, amount, status, idempotency key) with a database check that the sum never exceeds the refundable amount.
- New `review_cases` queue fed by reconciliation, shown in admin, with email alerts.

### Status mapping (old value stays readable during migration)

| Now | New |
|---|---|
| created | INITIATED |
| processing, source_confirmed, awaiting_destination | PROCESSING or PENDING |
| (none) | UNKNOWN, REVERSAL_PENDING, REVERSED, REFUND_PENDING |
| completed | SUCCESS |
| failed, refunded, expired | FAILED, REFUNDED, EXPIRED |
| requires_attention | RECONCILIATION_REQUIRED |

## Migration and compatibility

Additive only: new columns and tables, then backfill from existing rows. The developer API and webhooks return today's status names until a versioned change. Ledger entries are never rewritten.

## Phases (each done only when its tests pass)

1. Transition function, new statuses, UNKNOWN, missing flows recorded.
2. Ledger for the missing flows; idempotency on wallet and naira routes.
3. Every send through `payouts`; bill provider deadline.
4. `refunds` table and service.
5. Sui and Starknet status, finality and recovery.
6. Scheduled reconciliation that fixes clear cases and opens cases for the rest; alerts.
7. Admin queues and user timeline.
8. Failure injection: restarts, outages, duplicate and out-of-order webhooks.

## Decisions needed

- Refund automatically when Linq never confirms? Risk: paying twice if it delivers late.
- Second approver for staff refunds: above what amount?
- Where alerts and off-site backups go.
