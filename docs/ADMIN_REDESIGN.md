# Klyro Admin redesign: what exists and where it goes

| Brief section | Where it is |
|---|---|
| Navigation, global search | Grouped sidebar; `/` or Ctrl K |
| Overview | Period and custom dates, previous-period line, attention list, health, latest transactions |
| Transactions, deposits, withdrawals | `/transactions`: nine record types in one list, filters, stuck toggle, detail with related records, CSV. Every record says who it belongs to (`service/admin/who.ts`): their verified name, Klyro ID or the name typed at sign-up, or the app and its customer |
| Cross-chain | `/cross-chain` |
| Treasury | Balances, amounts still owed, deposit-account reconciliation, on-chain movements |
| Users | Filters, last active, notes, locks, other-chain accounts, transactions, staff actions |
| Disputes and inbox | Assignee, priority, staff-only notes, timeline, wallet history |
| Staff and audit | Six roles checked on the server; before and after recorded for role changes and dispute triage |
| Developers | One page per developer: account, apps, keys (prefix only), usage, balance, top-ups, and what Klyro has earned from each app and in all. Approvals and failed webhooks appear in the Inbox when there are any |
| Server logs | Request log and errors grouped by cause, 14 days, secrets removed |
| Support | Conversations from the app, answered from the Inbox |

## Deliberately not built

- Rotating a developer's API key from Admin: staff would end up holding another company's secret. The owner rotates it in their developer account; staff can revoke.
- Editing permissions one by one: roles are fixed sets in `backend/src/service/admin/roles.ts`.
- A general support inbox: cases are transaction disputes, the only way people can write in today.

## Not recorded today (so not shown)

- Sui and Starknet activity is not stored as transactions, and the overview charts count Stellar activity only.
- USD value of a transfer at the time: volume is shown per asset and never summed across assets.
- Suspicious-activity flags, and RPC health history (health is checked when the page loads).
