<img src="../frontend/public/logo/logo-icon-128.png" alt="" width="56" height="56" />

# Klyro backend

The Klyro server. It registers passkey accounts, issues sessions, relays signed actions to the Klyro program, pays their fees from a paymaster, coordinates guardian recovery and sends email. It holds every secret the browser must never see. Built with Hono on Node.js (run with `tsx`), Postgres and Redis.

It cannot move funds on its own: every action is signed by the user's passkey over a `KLYRO_V1` message, and the program rebuilds and checks that message on-chain.

## Run

```sh
cp .env.example .env
npm run localnet     # local validator (RPC 8929), Redis 6391, program, funded dev paymaster in .keys/
npm run migrate      # Postgres migrations + default sponsor
npm run dev          # http://127.0.0.1:8787, with workers
```

| Command | Does |
| --- | --- |
| `npm test` | 110 tests against real Postgres, Redis and the local validator. Needs `createdb klyro_test`. |
| `npm run test:program` | Program tests only. |
| `npm run demo` | Walkthrough A–K over the real API; writes `docs/evidence/final-demo.json`. |
| `npm run sponsor -- <name>` | Creates a sponsor and its first app key. |
| `npm run typecheck` | Strict `tsc`. |
| `npx tsx scripts/verify-providers.ts` | Live, read-only check of Jupiter prices and `.sol` names. |

## API

The API is under `/v1`. The full contract is in [`docs/API_CONTRACT.md`](../docs/API_CONTRACT.md), and the live OpenAPI is at `GET /v1/openapi.json`. Every error is `{ error, code }`, so clients can switch on `code`. Requests from origins not in `CORS_ALLOWED_ORIGINS` are refused before any handler runs.

| Area | Routes |
| --- | --- |
| Protocol | `GET /v1/protocol`: program id, chain id, rpId and USDC mint for building messages. |
| Auth | `POST /v1/auth/challenge`, `/v1/auth/session`, `/v1/auth/refresh`, `/v1/auth/logout`. |
| Accounts | `POST /v1/accounts` (on-chain registration), `POST /v1/accounts/lookup` (new device), `GET /v1/accounts/me`. |
| Relay | `POST /v1/relay`, `GET /v1/relay/:id`. Idempotent; sponsored or paid from the vault. |
| Data | Activity, contacts sync, `.sol` names, SOL price. |
| Recovery | Start, approve, cancel and status of guardian recovery; email guardian. |
| Email | Six-digit verification codes and alerts. |
| Assistant | Session-bound Groq chat that only proposes actions. |
| Apps | App keys and sponsor admin (`kk_…` keys with scopes). |
| Privacy, ops | Data export and deletion, `/v1/metrics` (bearer token), `/health`. |
| Naira | Order and quote infrastructure; live routes answer `mainnet_only` / disabled. |

`/assistant/chat` at the root still works for the existing frontend but needs a session. The old root email and guardian routes answer `410` and point to `/v1`.

## Settings

All settings are in [`.env.example`](.env.example). The ones that matter most:

| Variable | What it does |
| --- | --- |
| `DATABASE_URL`, `REDIS_URL` | Postgres and Redis. Rate limits fail closed if Redis is down. |
| `DEVNET_RPC_URL`, `DEVNET_PROGRAM_ID`, `DEVNET_CHAIN` | The network. Locally this is the validator on 8929 with `DEVNET_CHAIN=localnet`. |
| `CORS_ALLOWED_ORIGINS`, `WEBAUTHN_ORIGINS`, `WEBAUTHN_RP_ID` | Allowed origins and the passkey relying party. |
| `PAYMASTER_SIGNER`, `GUARDIAN_SIGNER` | `local` (development key files) or `aws-kms`. Production and mainnet refuse `local`. |
| `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `OTP_PEPPER` | `resend` in production; `console` prints emails in development. |
| `GROQ_API_KEY` | Turns on the assistant. |
| `SPONSOR_*`, `PAYMASTER_*` | Sponsor caps and paymaster balance alerts. |
| `LINQ_ENABLED`, `LINQ_API_KEY` | Naira rails. Keep off: Linq has no sandbox and its Solana USDC support is unverified. |
| `NAIRA_MOCK` | `1` serves simulated naira routes at the root for UI work. No money moves. |

With `NODE_ENV=production` the server refuses to start with development signers, the console email provider or default secrets. Never commit `.env` or `.keys/`; both are git-ignored. See [`docs/DEPLOYMENT.md`](../docs/DEPLOYMENT.md).

## Layout

| Path | What |
| --- | --- |
| `index.ts`, `src/main.ts` | Entry point. |
| `src/app.ts` | Middleware, health, route wiring. |
| `src/config.ts`, `src/bootstrap.ts`, `src/context.ts` | Settings (validated, fail closed) and service wiring. |
| `src/auth/` | Challenges, WebAuthn verification, sessions. |
| `src/accounts/` | Registration, registry, lookup. |
| `src/relayer/` | The relayer and its reconciliation worker. |
| `src/sponsor/` | Caps, reservations, paymaster float, app keys. |
| `src/chain/` | RPC, transaction building and simulation, service signers (dev key file or AWS KMS). |
| `src/activity/`, `src/contacts/`, `src/names/`, `src/prices/` | Feed and indexer, contacts sync, `.sol` names, SOL price. |
| `src/recovery/` | Recovery coordination and worker. |
| `src/email/`, `src/notify/` | Email codes, email guardian, notifications (Resend, console, memory). |
| `src/assistant/` | Session-bound Groq assistant. |
| `src/ngn/` | Naira order infrastructure (disabled; fixture adapter for tests). |
| `src/privacy.ts`, `src/openapi.ts`, `src/lib/` | Export and delete, OpenAPI, DB, Redis, rate limits, logging, metrics. |
| `src/legacy/` | Root routes kept for the frontend, and the simulated naira mode. |
| `src/workers.ts` | Relay, recovery and notification loops (`WORKERS=1`). |
| `migrations/` | SQL migrations. |
| `scripts/` | Local stack, migrations, sponsor setup, demo, live provider check. |
| `test/` | Vitest suites; `global-setup.ts` starts the validator and deploys the program if needed. |

The original requirements are in [`docs/Klyro-backend-PRD.pdf`](../docs/Klyro-backend-PRD.pdf).
