# Implementation status

> **History.** This describes the original Solana version of Klyro, not the live product, which runs on Stellar mainnet. Current documents are listed in [README.md](README.md).

- **Stage:** Parts 1 and 2 implemented. Local-validator verified. **Not deployed** (devnet needs authorization).
- **Branch:** `feat/backend-part1`, local only (no push, PR or merge).
- **Next action:** independent review; then devnet deployment if authorized (`docs/DEPLOYMENT.md`).

## Modules

| Module | Status | Verified how |
| --- | --- | --- |
| Program: accounts, SOL and token transfers, signers, policy | Done | 23 program tests (local validator) |
| Program: restricted browser signers (Part 1 fix) | Done | program + API tests |
| Program: guardian recovery (`set_recovery`, `initiate`, `approve`, `cancel`, `execute`) | Done | program + API tests, demo F/G |
| Auth, sessions, registry, lookup, bootstrap | Done | auth tests, browser E2E |
| Relayer and paymaster | Done | relay, security and KMS tests; demo |
| Recovery coordination and worker | Done | recovery tests, demo |
| Email codes, email guardian | Done (Resend live delivery **unverified**: no key) | recovery tests with an in-memory provider |
| Notifications (email; push recorded as skipped) | Done | recovery tests |
| KMS signing (AWS KMS Ed25519) | Done (**live AWS unverified**: no credentials) | contract tests against a simulated KMS, including a real relay |
| Assistant (Groq) | Done (**live Groq unverified**: no key) | contract tests against a simulated Groq; demo I (simulated, labelled) |
| SDK `KlyroClient` + app keys + sponsor admin | Done | Part 2 tests against the backend; demo J over real HTTP |
| Naira rails | Infrastructure done, **live rails disabled** | fixture contract tests; routes return `mainnet_only` / `not_configured` |
| Activity, contacts, names, prices | Done; Jupiter + SNS **verified live** (read-only) | data tests; `scripts/verify-providers.ts` |
| Privacy export and deletion, metrics, OpenAPI, CI | Done (CI authored, **not run** on a hosted runner) | Part 2 tests |
| Frontend integration | Done | browser E2E (virtual authenticator) |

## Blockers and unverified items (none block the hackathon demo)

- **Linq:** no official API documentation found. A third-party report says Linq provides XLM, not USDC, liquidity. Solana USDC settlement is unconfirmed, and legal clearance is outstanding. Until all three are resolved, no adapter exists and the rails stay off.
- **Missing credentials:** `GROQ_API_KEY`, `EMAIL_API_KEY` (Resend), AWS KMS, a devnet deployer with ~3.9 SOL.
- **Mainnet:** secp256r1 activation unverified, no audit, upgrade authority not yet on a multisig.

## Frontend gaps that remain (labelled in the UI)

- Session keys, staking and the fee-sponsorship toggle have **no program instruction**. They are signed locally and labelled "not executed".
- A browser-key account cannot add a hardware passkey (restricted signer); the upgrade path is guardian recovery to a passkey.
- Guardian approval needs a Solana wallet with `signMessage` (Phantom and similar). It was not browser-tested with a real wallet; approvals were tested through the API.
- Naira pages still use the labelled `MOCK=1` test mode, not real rails.
