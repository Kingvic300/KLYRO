# Test results (cumulative, Parts 1 and 2)

> **History.** This describes the original Solana version of Klyro, not the live product, which runs on Stellar mainnet. Current documents are listed in [README.md](README.md).

Run on 2026-11-28 on macOS. Toolchain: Node 24.19, Postgres 16.15, Redis 8.10, Agave 3.1.10 `solana-test-validator` (Klyro-only ports 8929/6391), Anchor 1.2.2, playwright-core 1.65.1 with Chrome for Testing 1248.

**Environment labels:**
- **Local validator:** real execution of the Klyro program, **not devnet**.
- **VirtualPasskey:** genuine P-256 WebAuthn-format assertions from test code, not an authenticator.
- **CDP virtual authenticator:** Chrome's built-in WebAuthn emulator, driven by browser automation; not physical hardware.
- **Simulated providers:** Groq, KMS, email (in-memory), and Jupiter/SNS (in `data.test` only).
- **Fixture:** synthetic Linq data.
- **Live:** real provider requests.

| Suite | Command | Environment | Pass | Fail | Skip |
| --- | --- | --- | --- | --- | --- |
| Solana program (incl. restricted signers, recovery) | `npx vitest run test/program.test.ts` (in `backend/`) | Local validator, direct transactions, VirtualPasskey, Ed25519 guardian keys | 23 | 0 | 0 |
| Auth, sessions, registry, lookup | `test/auth.test.ts` | HTTP app + real Postgres + real Redis + local validator | 24 | 0 | 0 |
| Relayer, paymaster, failure recovery | `test/relay.test.ts` | same, with RPC and DB fault injection | 16 | 0 | 0 |
| Contacts, names, prices, indexer, infra | `test/data.test.ts` | same; Jupiter and SNS simulated | 16 | 0 | 0 |
| Security regressions SR-1..SR-4 | `test/security.test.ts` | same | 4 | 0 | 0 |
| Recovery, email codes, email guardian, notifications | `test/recovery.test.ts` | same; in-memory email provider | 9 | 0 | 0 |
| Assistant, app keys, sponsor admin, SDK client, naira fixtures, privacy, metrics, OpenAPI | `test/part2.test.ts` | same; Groq simulated; Linq fixture | 14 | 0 | 0 |
| KMS signer adapter | `test/kms.test.ts` | simulated AWS KMS (real SDK command types) + one real relay on the local validator | 4 | 0 | 0 |
| **Backend total** | `npm test -w backend` | | **110** | **0** | **0** |
| SDK (existing) | `npm test` | Node | 6 | 0 | 0 |
| Browser E2E | `npm run e2e -w frontend` | Chromium + CDP virtual authenticator + real frontend, backend and local validator | 5 / 5 steps | 0 | 0 |
| Demonstration A–K | `npm run demo -w backend` | real HTTP server + workers + local validator | all steps | 0 | 0 |
| Live provider check | `npx tsx backend/scripts/verify-providers.ts bonfida.sol` | **Live**, read-only: Jupiter price v3 and mainnet SNS | 2 / 2 | 0 | 0 |
| Backend typecheck | `npm run typecheck -w backend` | strict tsc | pass | | |
| Frontend typecheck, build | `npm run build` | tsc -b + vite | pass | | |
| Lint | `npm run lint` | oxlint | exit 0; 28 warnings (27 pre-existing patterns; 1 false positive in `Onboard.tsx`) | | |
| Clippy | `cargo clippy --features localnet` | | 0 warnings | | |
| Migrations | `npm run migrate` on an empty DB, then again | Postgres 16 | 26 tables; the rerun is a no-op | | |
| Dependency audit | `npm audit --omit=dev` | | 4 moderate (`@solana/web3.js` v1 transitives); 0 high | | |
| Secret scan | regex scan over tracked and untracked files | | 0 findings; `.keys`, `.env`, `.localnet` and the program keypair are git-ignored | | |
| CI | `.github/workflows/ci.yml` | | **authored, not run** on a hosted runner | | |

The backend suite was also run repeatedly during development. Two failures from the first cumulative run were analysed and fixed honestly:
- the legacy assistant route now intentionally returns 401;
- the expiry test now uses the cluster clock, because the local validator's clock was 2,572 s behind wall time.

## Mutation checks

Six security controls were removed one at a time and the suite rerun; every removal was detected. See `SECURITY_REVIEW.md`.

## Demo evidence (local validator; this run)

| Step | Signature / result |
| --- | --- |
| Account creation | `31VhKJQnFcCyD8gvqyajrYxA3PPnWpSgy2NKW5uvurU541kLPnz9vs8YwkuQkT1Nob2WmEKJ6gsCMN9ovybHESHW` |
| Sponsored 25 USDC payment, user holds 0 SOL | `NKNDCyLQp3E7zxZswf8icst16LQDQFZNBxfWRufRbDLzsskfLSiQK2uZdEwv8ied2DYPsBp5fMJCGHDTT1nNYTm`. Vault 100 → 75 USDC, vault SOL 0 → 0; the paymaster paid exactly 10,000 lamports = `meta.fee` |
| Tampering (amount, recipient, forged assertion) | 400 `signature_mismatch` ×3, balances unchanged |
| Duplicate request | same job; new key → 409 `nonce_mismatch`; no second settlement |
| Sponsor cap | 429 `sponsor_cap_reached` (vault-fee fallback offered: 10,000 lamports) |
| Recovery, 1 of 2 approvals | on-chain `Custom 6036` (ThresholdNotMet) |
| Recovery, 2 of 2, before the timelock | on-chain `Custom 6037` (TimelockActive) |
| Recovery executed | `2ymb3AQCuzfRo6K33wEovMWGm7UVJMCxuohdARgUmLAhDiCsJBcB9aJrhatvXXmZn6Y8nvB5NhFrimuSpDHe3arn`; epoch 1 → 2 |
| Old signer after recovery | session 401, sign-in 401, relay 400 `signature_mismatch` |
| New signer payment | `2G5E48QiR8ZWRSHUJffBo8DEEkmpv1SHWq12foQBju2NdLniz6y7mroknaxUY8v7CvHZ4W9AMJQ6eKxdHpiepdTL` |
| Assistant (simulated Groq) → user-signed payment | 0 jobs created by the assistant; the user-signed job confirmed |
| SDK sponsored payment | `3738rd6WktUQAbFgZiK2mHzvVc2tSXHKVVStFSv6QRZQsdLRccDXvcC3ZrBAxaf1J4mbTa4tiBdfrFmtzzw4s3Uc` |
| Naira | live route 400 `mainnet_only`; quote from the labelled fixture only |
| Browser: onboarding / 5 USDC payment | `43XcQogXviy1eEY4nBX4xrt9YeSoSPamVkdynBEuER26qNrSQc4qF3zFk7K72KvBdr8pp8uuPnySbirpdiR5dtjw` / `4HwtTVMqPmRkxZX8LeHeWEB6JaLgtpY39M9QrN6ZViuq8FhCU5aZV3siJQfBFAzk5qWZYxzezrF5Tgnnh5Y87aRw` |
| Browser: second client | stale-counter credential copy → 401 (clone detection); current copy → same account and synced contacts |
| Live providers | Jupiter SOL ≈ 70.63 USD; `bonfida.sol` → `Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v` |

Full JSON: `docs/evidence/final-demo.json`, `docs/evidence/browser-e2e.json`. Signatures differ on every run.
