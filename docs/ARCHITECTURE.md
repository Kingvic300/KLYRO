# Architecture

How the live product fits together. Where things are in the code: [../AGENTS.md](../AGENTS.md) and [CODE_MAP.md](CODE_MAP.md).

```mermaid
flowchart LR
  app["Wallet and site<br/>frontend/"] --> api
  admin["Staff console<br/>admin/"] --> api
  other["Other apps<br/>Klyro Connect"] --> api
  subgraph server["backend/: one process"]
    api["API<br/>guards, controllers, services"]
    workers["Workers<br/>service/workers.ts"]
  end
  api --> pg[("Postgres<br/>the truth")]
  workers --> pg
  api --> redis[("Redis<br/>prepared payments, sign-ins,<br/>rate limits, caches")]
  api --> stellar["Stellar<br/>account contract"]
  api --> chains["Sui, Base, Monad"]
  workers --> rails["Linq: naira<br/>NEAR Intents, CCTP: other chains"]
```

## Who can do what

- **The passkey** is the only thing that can move a person's money. It never leaves their device.
- **The account contract** on Stellar checks the signature, limits, allowlist and lock, whatever the server says.
- **The server** builds and simulates payments, pays network fees from the paymaster, and can refuse. It cannot change what was signed.
- **Klyro holds money for a short time** during naira purchases, cash-outs (and the swap before one, when it starts from another coin), bills, bridges and shared-address deposits. Workers finish or refund those orders, and the ledger records them.
- **Sui, Base and Monad** accounts have no contract-enforced limits, lock or timelocked recovery of their own. Keep this in mind when adding features there.
- **Bitcoin and Gno keys** are derived in the browser from the passkey. The server never sees them.

## A naira order

Order row → person pays (USDC on-chain, or naira to a bank account) → a worker sees it arrive → Linq pays out, or Klyro sends USDC → done, or refunded. Each step is saved first, so a restart continues where it stopped. The twelve payment states are in `backend/src/service/payments/lifecycle.ts`. An uncertain send is `UNKNOWN` until the chain is checked.

## Storage

Postgres holds accounts, orders, payment records, the double-entry ledger, staff audit and server logs. The schema is the sum of `backend/migrations/`. Redis holds short-lived things; when it is down, rate-limited routes refuse instead of running without limits.

## Deploy

A push to `main` runs the safety checks, builds images and deploys them in steps with automatic rollback ([../deploy/README.md](../deploy/README.md)).

---

# The original Solana backend (Part 1)

Kept because the code is still here. It is not what runs in production.

```
browser / SDK ──HTTPS──▶ NestJS app (backend/src/app.module.ts; controller/ → service/ → gateway/, data/)  ── one process, modular
                          ├ auth/       challenges · WebAuthn verify · sessions
                          ├ accounts/   bootstrap create · registry · lookup · /me
                          ├ relayer/    validate → verify → simulate → reserve → sign → persist → send
                          ├ sponsor/    Postgres caps + reservations · paymaster float
                          ├ activity/   relayer + polling indexer (checkpoints)
                          ├ contacts/ names/ prices/
                          ├ legacy/     pre-existing assistant + stubs + MOCK flows
                          └ workers.ts  relay reconcile 2 s · index 10 s · cleanup 1 h
                              │                │                │
                          Postgres 16       Redis           Solana RPC ──▶ Klyro program
                          (truth: accounts,  (rate limits,                 (verifies every passkey
                          sessions, jobs,    price/name                     signature, moves funds)
                          caps, activity)    caches only)
```

**Trust boundary.** Only the Klyro program moves funds, and only for an action whose message (rebuilt on-chain) the registered passkey signed. The backend holds the paymaster key (fee payer only) and off-chain data. Compromising the backend lets an attacker refuse service, spend the paymaster float, or read contacts. It cannot forge or alter a user's action.

**A relayed transaction** is always `[ComputeBudget limit, (ComputeBudget price), Secp256r1SigVerify, one Klyro instruction]`, built server-side from a structured action.

**Program accounts.** `smart_account` PDA `["smart_account", sha256(creating key)]` holds signers (≤5), nonce, policy, daily spend, and reserved guardian fields. `vault` PDA `["vault", smart_account]` is a system account that holds SOL and owns the token accounts.

**Part 2 seams.** Guardian, threshold and timelock fields already exist in `SmartAccount` (unused); the `ServiceSigner` interface is where a KMS signer goes; `sponsors.api_key_hash` and `X-Klyro-App-Key` lookup exist for SDK app keys; `legacy/` is where the assistant, naira and email routes get rebuilt.
