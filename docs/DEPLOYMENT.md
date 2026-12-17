# Deployment

> **Partly history.** This covers the original Solana program, KMS and secret rotation. The live app deploys through GitHub Actions on every push to `main`: see [../deploy/README.md](../deploy/README.md).

**The program is deployed on devnet** at `FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b` (deployed 2026-11-29, upgrade authority `9MgBxuW5htGtMkjep14R5DNBMULGePTC5ccxiML9Bucv`). The backend is not hosted yet. Mainnet is out of scope: it also needs an external audit, a KMS-backed paymaster, an upgrade-authority multisig, verified secp256r1 activation on mainnet, and (for naira) legal clearance.

## Readiness

| Target | State |
| --- | --- |
| Local validator | Verified: program, backend, frontend, browser E2E, demo A–K. |
| Devnet | Program deployed and byte-verified against the build. Backend and frontend not yet pointed at it. The secp256r1 precompile is active on devnet (since epoch 881). |
| Production | Not ready: needs a live KMS check, external audit, monitoring, and legal sign-off for naira. |

## 1. Program on devnet

Program id `FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b` (keypair `contracts/target/deploy/klyro-keypair.json`, git-ignored: keep it in a secret store).

```sh
cd contracts
cargo build-sbf --manifest-path programs/klyro/Cargo.toml          # DEFAULT build = devnet chain id 2, min timelock 600 s (sBPF v0; devnet still accepts it)
solana -u devnet balance <deployer>                                # needs ~3.9 SOL (see below)
solana program deploy -u devnet -k <deployer.json> --program-id target/deploy/klyro-keypair.json target/deploy/klyro.so
solana program set-upgrade-authority -u devnet FS8s…da6b --new-upgrade-authority <multisig>   # recommended, needs authorization
```

**Never deploy a `--features localnet` build to devnet:** it uses chain id 3 and a 5-second minimum timelock.

| Cost | SOL |
| --- | --- |
| Program data (370,672-byte .so, 2× buffer) | ≈ 3.77 rent, mostly refundable on close |
| Per smart account (826 bytes, paid by the paymaster) | ≈ 0.0048 rent |
| Per recovery request (200 bytes; refunded to the payer when it closes) | ≈ 0.0017 |
| Per sponsored transaction | 10,000 lamports (payer + secp256r1 signature) + priority fee |
| Paymaster float (PRD) | top up daily to 5 SOL; alert under 1 SOL |

## 2. Backend

Requirements: Node 22+, Postgres 16, Redis 7+, a Solana RPC (a private devnet RPC is recommended; public RPCs rate-limit).

```sh
createdb klyro && DATABASE_URL=postgres://…/klyro npm run migrate -w backend
npm run sponsor -w backend -- my-app        # optional: a sponsor + app key for SDK integrators (shown once)
NODE_ENV=production npm start -w backend     # one process; WORKERS=1 runs relay, indexer, recovery and notification loops
```

Production environment (see `backend/.env.example` for every variable):

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` (refuses development signers, console email and default secrets) |
| `DATABASE_URL`, `REDIS_URL` | per environment; never shared between devnet and mainnet |
| `CORS_ALLOWED_ORIGINS`, `WEBAUTHN_ORIGINS`, `WEBAUTHN_RP_ID` | the app's exact origin(s) and domain |
| `DEVNET_RPC_URL`, `DEVNET_PROGRAM_ID`, `DEVNET_CHAIN=devnet`, `DEVNET_USDC_MINT` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (Circle devnet USDC) |
| `PAYMASTER_SIGNER=aws-kms`, `DEVNET_PAYMASTER_KMS_KEY_ID`, `AWS_REGION` | AWS KMS key, spec `ECC_NIST_EDWARDS25519`, usage `SIGN_VERIFY` |
| `GUARDIAN_SIGNER=aws-kms` | the service role needs `kms:CreateKey`, `kms:GetPublicKey`, `kms:Sign` (scope with tags `klyro=email-guardian`) |
| `EMAIL_PROVIDER=resend`, `EMAIL_API_KEY`, `EMAIL_FROM` | a verified Resend sender domain |
| `IP_HASH_SECRET`, `OTP_PEPPER`, `METRICS_TOKEN` | random, ≥ 32 characters each |
| `APP_URL` | public app URL (cancel links in emails) |
| `TRUST_PROXY=1` | only behind a proxy you control |
| `LINQ_ENABLED` | leave `0`. No verified Linq adapter exists. |

**KMS verification still required:** the AWS KMS adapter was tested against a simulated KMS only. Before relying on it: create the key, run the backend against devnet, and confirm a sponsored transaction lands. The adapter refuses to start if the key is not Ed25519 or does not offer `ED25519_SHA_512`, and it verifies every signature locally before use.

Health: `GET /health` (features), `GET /v1/health/ready` (503 if DB or Redis is down), `GET /v1/metrics` (Bearer `METRICS_TOKEN`). Alert on `relay_failure_rate_1h > 0.02`, `paymaster_balance_lamports < 1e9`, `webhook_lag_seconds > 300`, and `dead_notifications > 0`.

## 3. Frontend

```sh
VITE_KLYRO_API=https://api.example.com VITE_KLYRO_NETWORK=devnet VITE_SOLANA_RPC=https://<devnet rpc> \
VITE_KLYRO_PROGRAM_ID=FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b npm run build -w frontend
```

The passkey relying party is the page's hostname, so `WEBAUTHN_RP_ID` must equal it.

## 4. Backups and operations

- Postgres: daily backups kept 30 days, point-in-time recovery (WAL archiving), monthly restore test into a scratch database followed by `npm run migrate` (a no-op if the schema is current). Redis holds only caches and rate-limit counters; it needs no backup.
- **Secret rotation, every 90 days or on suspicion:**
  - **Paymaster:** create a new KMS key, fund it, switch `*_PAYMASTER_KMS_KEY_ID`, drain the old key. Nothing on-chain references the paymaster.
  - **Email-guardian keys:** per account. Rotating one needs the owner's passkey-signed `set_recovery` (new guardian in, old out); schedule deletion of the old KMS key afterwards.
  - **Peppers:** rotating `OTP_PEPPER` invalidates outstanding codes (10-minute impact); rotating `IP_HASH_SECRET` only changes log correlation.
  - **App keys:** create, deploy, then revoke via `/v1/sponsor/keys`.
  - **Provider keys** (`GROQ_API_KEY`, `EMAIL_API_KEY`): rotate at the provider, update the secret store, restart.
- Environments never share databases, Redis, program ids, RPC credentials or paymaster keys.

## 5. Local stack (isolated ports)

`npm run localnet -w backend` starts:
- a validator on RPC 8929 (pubsub 8930, faucet 9929, gossip 8935, dynamic ports 8940–8970), with its ledger in `backend/.localnet/`;
- Redis on 6391;
- the localnet program build.

Tests use databases `klyro_test` and `klyro_e2e`, and Redis DBs 3 and 15. The browser E2E serves the app on 5190 and the API on 8797. Note: the local validator's clock can lag wall time (43 minutes was observed); on-chain expiry and timelocks follow the cluster clock.
