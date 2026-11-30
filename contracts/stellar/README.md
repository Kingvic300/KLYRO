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
- **Upgrade:** `upgrade(wasm_hash)`, owner only. Keys, settings and funds stay.
- **Events:** every settings change publishes `("klyro", what)` with who made it, for the security timeline.
- **Storage rent:** every use extends only the account's own instance (about 30 days). The shared WASM code is kept alive by the operator, so no user pays its rent.

## Build and test

```sh
stellar contract build     # target/wasm32v1-none/release/*.wasm (account 24 KB, factory 1.7 KB)
cargo test                 # 15 tests with real P-256 and Ed25519 signatures
```

`rust-toolchain.toml` uses stable Rust (soroban-sdk 29 needs a newer compiler than the Solana program's 1.89).

## Testnet

| | |
| --- | --- |
| Factory | `CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ` |
| Account WASM hash | `71ea402639c38ae4fd9584cfaedb2365c32f3b69850fafd9069a85e1fca2644e` |

`backend/scripts/stellar-smoke.ts` runs the whole flow on testnet: account creation through the factory, a passkey-signed XLM transfer, a passkey-set limit refusing an over-limit transfer, a session key paying without the passkey and being refused over its limit, the allowlist refusing a stranger, the emergency lock refusing both the passkey and the session key, and a two-transfer batch under one signature.

## Deploy

```sh
stellar contract upload --wasm target/wasm32v1-none/release/klyro_account.wasm --source <deployer> --network mainnet
stellar contract deploy --wasm target/wasm32v1-none/release/klyro_factory.wasm --source <deployer> --network mainnet -- --account_wasm <account wasm hash>
stellar contract extend --wasm-hash <account wasm hash> --ledgers-to-extend 3110400 --source <deployer> --network mainnet   # keep the code alive (max TTL, about 6 months)
```

## Mainnet budget

Measured on 2026-11-29. Uploads were simulated against mainnet itself (`backend/scripts/stellar-budget.ts`); per-user costs scale testnet charges by mainnet's rent settings, which differ from testnet only in rent (mainnet: 120-day minimum lifetime for new entries, and a higher rent rate per KB). Rent figures for accounts are an upper bound.

| Item | XLM |
| --- | --- |
| Upload account WASM (20 KB, includes 120 days of rent) | 27.22 |
| Upload factory WASM (1.7 KB) | 3.84 |
| Deploy the factory | about 1 |
| Minimum balances: deployer and paymaster (1 XLM each) | 2 |
| **Deploy total** | **about 34** |
| Keep the account WASM alive for a further year | about 83 |
| Each new user account (paid by the paymaster) | up to 0.75 |
| Each passkey transfer | about 0.0012 |
| Each session key (120-day minimum rent) | about 0.3 |
| Each session transfer | about 0.011 |
| Each active account's monthly rent renewal, after its first 120 days | about 0.14 |

Rent depends on the network's total state size and changes over time: re-run `stellar-budget.ts` right before deploying.
