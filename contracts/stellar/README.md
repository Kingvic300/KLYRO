<img src="../../frontend/public/logo/logo-icon-128.png" alt="" width="56" height="56" />

# Klyro on Stellar (Soroban)

Two Soroban contracts give Stellar the same passkey wallet as the Solana program.

| Contract | What it does |
| --- | --- |
| `account/` (`klyro-account`) | A custom account. `__check_auth` accepts a **passkey** (WebAuthn over P-256, verified with the host's `secp256r1_verify`) or a **session key** (Ed25519) and enforces per-token limits, session limits and guardian recovery. |
| `factory/` (`klyro-factory`) | Deploys one account per passkey at an address derived from `sha256(passkey ‖ rpIdHash)`. Anyone may call it (the relayer pays); a new account starts with no guardians, so deploying it for someone else gains nothing. |

Users never hold XLM for fees: the relayer's paymaster account is the source of every transaction, and the smart account only signs its Soroban authorization entry.

## Account rules

- **Passkey signature:** registered key, `clientDataJSON` of type `webauthn.get` whose challenge is `base64url(authorization payload)`, the registered rpIdHash and the UP and UV flags in `authenticatorData`, and a low-S P-256 signature over `authenticatorData ‖ sha256(clientDataJSON)`.
- **Limits:** `set_limit(token, per_tx, daily)`. Every `transfer` of that token from the account is held to them, whoever signed. `approve`, `burn` and `burn_from` of a limited token are refused, since they would side-step the limits.
- **Session keys:** `create_session(key, token, limit, expires_at, recipient)`, at most 30 days. The key can only call `transfer` on its token, from this account, within its own limit (and the account's limits), to its one recipient when set. It can never manage the account. `revoke_session` removes it.
- **Recovery:** `set_recovery(guardians, threshold, timelock)` with 1 to 7 guardians (any Stellar addresses) and a timelock of 10 minutes to 30 days. Guardians call `approve_recovery(guardian, new_key)`; at the threshold the timelock starts; then anyone may call `execute_recovery`, which replaces every passkey and voids every session. The owner can `cancel_recovery`; `set_recovery` also cancels a pending one.
- **Allowlist:** `set_allowlist(on)`, `allow(address)`, `disallow(address)` (up to 50). While on, every transfer or approval from the account, by any signer, must go to an address on the list.
- **Emergency lock:** `lock()` by the owner or `guardian_lock(guardian)` by any guardian. While locked, every call outside the account itself is refused and session keys cannot sign at all. Only the owner's passkey can `unlock()`.
- **No unlimited approvals:** an `approve` of 2^100 or more is always refused.
- **Batching:** `execute(calls)` runs up to 10 calls under one passkey signature. Each call is held to the lock, the allowlist, the approval rule and the limits; calls back into the account are refused, and a refused call undoes the whole batch.
- **Upgrade:** `propose_upgrade(wasm_hash)`, then `upgrade(wasm_hash)` 24 hours later, owner only. The owner (`cancel_upgrade`) or any guardian (`guardian_cancel_upgrade`) can stop it before then. Keys, settings and funds stay. Accounts made with the 2 December code, which mainnet still uses, upgrade at once.
- **Events:** every settings change publishes `("klyro", what)` with who made it, for the security timeline.
- **Storage rent:** every use extends only the account's own instance (about 30 days). The shared WASM code is kept alive by the operator, so no user pays its rent.

## Build and test

```sh
stellar contract build     # target/wasm32v1-none/release/*.wasm (account 24 KB, factory 1.7 KB)
cargo test                 # 18 tests with real P-256 and Ed25519 signatures; build first
```

`rust-toolchain.toml` uses stable Rust (soroban-sdk 29 needs a newer compiler than the Solana program's 1.89).

## Testnet

| | |
| --- | --- |
| Factory, current source (22 December 2026) | `CBQ4SR526PUSYCHQFKDPDEGNUSEVJA7O6OGY3LJ2RPOYDBJEBC6XB4MM` |
| Its account WASM hash | `5cc4400f2cd1bee3b341c102e3121e41cf85b347a2e1264a384ad95fa2e0b2ac` |
| Factory, same code as mainnet | `CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ` |
| Its account WASM hash | `71ea402639c38ae4fd9584cfaedb2365c32f3b69850fafd9069a85e1fca2644e` |

## Mainnet

Deployed on 2026-12-02 with `scripts/stellar-deploy.ts` (46.71 XLM spent).

| | |
| --- | --- |
| Factory | `CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q` |
| Account WASM hash | `71ea402639c38ae4fd9584cfaedb2365c32f3b69850fafd9069a85e1fca2644e` |
| Factory WASM hash | `c1645980a300b471ebab838712c2f253e72859f2c0821c32df46bbf2191e7958` |
| Deployer | `GAXLYWHWY5TEKEVRN6BJYTKJF6IBDQJZP7DC5XMWM4UOEEF5IK4XB2XM` |
| Paymaster | `GCPX2AGLVOZE3LLQMK2INQRB3TOFBXNY6F75MYGCWUPCNLESQOJ6WPPV` |

`npm run prove -w backend` (`backend/scripts/stellar-smoke.ts`) runs the whole flow on testnet with no setup: account creation through the factory, a passkey-signed XLM transfer, a passkey-set limit refusing an over-limit transfer, a session key paying without the passkey and being refused over its limit, the allowlist refusing a stranger, the emergency lock refusing both the passkey and the session key, and a two-transfer batch under one signature.

## Deploy

```sh
stellar contract build
cd ../../backend
# Dry run: prices every step, sends nothing.
STELLAR_NETWORK=mainnet DEPLOYER_SECRET=S… PAYMASTER_SECRET=S… npx tsx scripts/stellar-deploy.ts
# Deploy.
STELLAR_NETWORK=mainnet DEPLOYER_SECRET=S… PAYMASTER_SECRET=S… npx tsx scripts/stellar-deploy.ts --yes
```

`scripts/stellar-deploy.ts` uploads both WASMs (skipped if already on-chain), deploys the factory at an address fixed by the deployer and the account WASM, renews the code and the factory to the maximum lifetime (about 180 days), creates the paymaster if needed (`PAYMASTER_FUND_XLM`, default 50) and adds its USDC trustline. Re-running it only does what is missing. Tested on testnet on 2026-11-30: a fresh deployer and paymaster, then a user account created through the new factory.

### Keeping it running

The backend's hourly upkeep (`src/stellar/upkeep.ts`, also in `GET /v1/cron/tick`):

- **Rent.** Each user account renews its own storage when used. The shared account code, the factory and its code are renewed by the paymaster when fewer than `STELLAR_RENEW_BELOW_DAYS` (60) remain. A dormant account whose storage was archived is restored automatically the next time it is used (the paymaster pays).
- **Paymaster funds.** Logged as errors below `STELLAR_PAYMASTER_MIN_XLM` (100) or `STELLAR_PAYMASTER_MIN_USDC` (50). Below half the XLM minimum, new account creation pauses until it is topped up; payments keep working.
- **Status.** `GET /v1/stellar/health` reports each entry's days of rent left and the paymaster's balances.

## Mainnet budget

Measured on 2026-11-29; uploads re-measured on 2026-11-30. Uploads were simulated against mainnet itself (`backend/scripts/stellar-budget.ts`); per-user costs scale testnet charges by mainnet's rent settings, which differ from testnet only in rent (mainnet: 120-day minimum lifetime for new entries, and a higher rent rate per KB). Rent figures for accounts are an upper bound.

| Item | XLM |
| --- | --- |
| Upload account WASM (24.7 KB, includes 120 days of rent) | 31.94 |
| Upload factory WASM (1.7 KB) | 3.84 |
| Deploy the factory | about 1 |
| Minimum balances: deployer and paymaster (1 XLM each) | 2 |
| **Deploy total** | **about 39** |
| Keep the account WASM alive for a further year | about 83 |
| Each new user account (paid by the paymaster) | up to 0.75 |
| Each passkey transfer | about 0.0012 |
| Each session key (120-day minimum rent) | about 0.3 |
| Each session transfer | about 0.011 |
| Each active account's monthly rent renewal, after its first 120 days | about 0.14 |

Rent depends on the network's total state size and changes over time: re-run `stellar-budget.ts` right before deploying.

## One confirmation for every network

`Signature::Joint { passkey, hashes, index }` lets one passkey assertion authorize this account and the
wallet's accounts on other networks. The WebAuthn challenge is
`sha256("KLYRO_JOINT_V1" || hashes[0] || ... || hashes[n-1])` (2 to 8 hashes), and `hashes[index]` must
be this account's Soroban payload. Existing accounts get it with `upgrade`. After you deploy the new WASM,
add its hash to `STELLAR_JOINT_WASMS`.
