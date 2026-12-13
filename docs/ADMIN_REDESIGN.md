# Klyro Admin redesign: what exists and where it goes

| Brief section | Today | Data source | Phase |
|---|---|---|---|
| Navigation, global search | Sidebar, page jump box | `/v1/admin/catalog`, `/v1/admin/search` | 1 (done) |
| Overview metrics, charts, activity | Overview | `/v1/admin/overview`, `/v1/admin/metrics` | 1 (done) |
| System health | Server page | `/v1/admin/health`: live checks and recorded errors | 1 (done) |
| Users, profiles, notes, locks | Users, User page | `browse/users`, `users/:a` | 2 (partly done) |
| Transactions investigation | `stellar_events` table | needs one joined transaction view | 2 |
| Deposits, naira, treasury | Deposits, naira tables, Treasury page | existing tables; reconciliation needs backend | 2 |
| Cross-chain monitor | Cross-chain table | `bridge_orders`, `cctp_transfers` | 3 |
| Cases: assignment, priority, internal notes | Disputes | needs columns and endpoints | 3 |
| Developer keys, usage, rotation | Apps, webhooks, usage tables | rotation from Admin needs backend | 3 |
| Roles | Five roles, server enforced | done; per-permission editing and before/after audit values need backend | 4 |

## Not recorded today (so not shown)

- Network per event: `stellar_events` is Stellar only; Sui, Starknet, Solana and EVM activity is not in it, so there is no network filter on transaction charts.
- USD value of a transfer at the time: volume is shown per asset and never summed across assets.
- Suspicious-activity flags, and RPC health history (health is checked when the page loads).
