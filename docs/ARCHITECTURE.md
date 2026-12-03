# Architecture (Part 1)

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
