<img src="../frontend/public/logo/logo-icon-128.png" alt="" width="56" height="56" />

# Klyro backend

The Klyro server. It registers passkey accounts, issues sessions, relays signed actions to the Klyro program, pays their fees from a paymaster, coordinates guardian recovery and sends email. It holds every secret the browser must never see. Built with NestJS (Express platform) on Node.js (run with `tsx`), Postgres and Redis. It uses the standard Nest layout:

```
src/
  app.module.ts          every feature module, in match order
  core/core.module.ts    provides the shared context (config, Postgres, Redis, chains) as CTX
  common/                guards (network, session, Stellar sign-in, staff, app keys, rate limits),
                         parameter decorators (session, network, validated body and query),
                         the error filter and the request middleware
  modules/<feature>/     <feature>.module.ts, <feature>.controller.ts, <feature>.service.ts
  nest/server.ts         bootstrap: middleware, CORS, error filter; listen() and request() for tests
```

Controllers only map HTTP onto service calls; services hold the logic and get the context with `@InjectCtx()`. Domain code that is not HTTP (chains, sessions, workers, providers) stays in its own folders (`src/stellar`, `src/auth`, `src/relayer`, ...).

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
| `npm test` | 130 tests against real Postgres, Redis and the local validator. Needs `createdb klyro_test`. |
| `npm run test:program` | Program tests only. |
| `npm run demo` | Walkthrough A–K over the real API; writes `docs/evidence/final-demo.json`. |
| `npm run sponsor -- <name>` | Creates a sponsor and its first app key. |
| `npx tsx scripts/devnet-smoke.ts` | Against a running devnet backend: creates a passkey account on devnet, funds its vault from the Solana CLI wallet, and confirms a sponsored transfer. |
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

## Deploy on Vercel

`vercel.json` here deploys the API as one Vercel function. `scripts/vercel-build.mjs` compiles the SDK, bundles the server into a single ESM file with esbuild and writes `.vercel/output` (Build Output API): the function, a route that sends every path to it, and a daily cron.

1. Create a Vercel project from this repository with **Root Directory** `backend`.
2. Host Postgres and Redis elsewhere (for example Neon and Upstash), then run `DATABASE_URL=… npm run migrate` once against the new database.
3. Set the environment variables:

| Variable | Value |
| --- | --- |
| `DATABASE_URL`, `REDIS_URL` | The hosted Postgres and Redis. |
| `DEVNET_RPC_URL`, `DEVNET_PROGRAM_ID`, `DEVNET_CHAIN=devnet`, `DEVNET_USDC_MINT` | The devnet program and a private devnet RPC (the public one rate-limits). |
| `CORS_ALLOWED_ORIGINS`, `WEBAUTHN_RP_ID`, `APP_URL` | The frontend's exact origin and hostname. |
| `CRON_SECRET` | 16+ random characters. Vercel Cron sends it to `GET /v1/cron/tick`. |
| `GUARDIAN_SIGNER` | `aws-kms`, or `none`. `local` is refused: the filesystem is read-only. |
| `PAYMASTER_SIGNER`, keys | Production: `aws-kms` with `DEVNET_PAYMASTER_KMS_KEY_ID`. A devnet demo may instead set `KLYRO_ENV=development` and `DEVNET_PAYMASTER_KEYPAIR` to the keypair JSON itself (a 64-number array). |
| `IP_HASH_SECRET`, `OTP_PEPPER` | Random, 32+ characters. |

4. Point the frontend at it: `VITE_KLYRO_API=https://<backend>.vercel.app`.

**How it differs from `npm start`.** A function has no background loops (`SERVERLESS` turns on automatically when `VERCEL` is set):

- Relay jobs advance while the app polls `GET /v1/relay/:id`, so payments confirm without a worker.
- Recovery execution after the timelock, email notifications, indexing and cleanup run from `GET /v1/cron/tick`. The bundled cron runs **daily**, the only schedule Vercel's Hobby plan allows. On Pro, change the schedule in `scripts/vercel-build.mjs` to `* * * * *`, or call the route every minute from any scheduler with `Authorization: Bearer $CRON_SECRET`.
- The Postgres pool is 3 connections per instance (`PG_POOL_MAX`).

Check it locally: `node scripts/vercel-build.mjs` writes `.vercel/output/functions/api.func/index.mjs`.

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
