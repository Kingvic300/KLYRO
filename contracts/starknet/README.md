# Klyro on Starknet (Cairo)

The second network inside every Klyro wallet. Users never see it as a separate thing: balances are
merged, a `0x…` recipient is paid from here, and Security settings apply to both accounts.

## Contracts

`KlyroAccount` (`src/lib.cairo`): a smart account owned by WebAuthn passkeys (P-256, checked with the
`secp256r1` syscall). It matches the Stellar account feature for feature:

- **Sponsored:** anyone may submit `execute_signed(calls, nonce, expires_at, signature)` and pay the fee
  (Klyro's relayer does). The challenge is
  `poseidon('KLYRO_SN_V1', chain_id, account, nonce, expires_at, hash(calls))`, as in
  `backend/src/gateway/starknet.ts`.
- **Passkeys:** up to 5 devices (`add_passkey` / `remove_passkey`).
- **Rules on every outgoing call:** emergency lock (the owner or a guardian locks; only the owner
  unlocks), per-transfer and daily limits per token, an allowlist of up to 50 addresses, and no approval
  of 2^100 or more.
- **Recovery:** 1 to 7 guardians, a threshold, and a timelock from 10 minutes to 30 days.
  `execute_recovery` replaces every passkey and ends every session.
- **Sessions:** Stark-curve keys with a token, a limit, an expiry (at most 30 days) and an optional
  fixed recipient (`execute_session`).
- **Batches:** up to 10 calls. A call to the account itself must be alone in its batch.
- **One confirmation for every network:** `execute_joint(calls, nonce, expires_at, signature, hashes, index)`
  accepts an assertion over `sha256('KLYRO_JOINT_V1' || hashes...)`, where `hashes[index]` is this
  call's signing hash. The wallet's Stellar account checks the same assertion with its own hash.
- **Upgrade:** `upgrade(class_hash)` with `replace_class_syscall`.
- **Dry runs:** `simulate(calls)` runs the calls with every rule and always reverts with
  `klyro: simulated`, so the backend can check an action before it is signed.

`KlyroFactory` (`src/factory.cairo`): `deploy(x, y, rp_id_hash)` deploys an account with salt
`poseidon(x.low, x.high, y.low, y.high, rp.low, rp.high)`. The deployer is the factory, so the backend
knows each wallet's address before it exists and can receive money there first. It is deployed at the
wallet's first outgoing transaction.

## Test

```sh
npx tsx ../../backend/scripts/starknet-vectors.ts   # real WebAuthn assertions -> tests/vectors.cairo
snforge test                                         # 6 tests
```

## Deploy (Sepolia)

The tests run on Cairo 2.21 (Scarb 2.21). Starknet refuses the Sierra 1.9.5 that Scarb 2.21 emits, so
build the classes you declare with Scarb 2.12:

1. Run `scarb build` with Scarb 2.12.x. It writes `target/dev/*.contract_class.json` and
   `*.compiled_contract_class.json` (`casm = true`).
2. Fund a deployer/relayer account with STRK on Sepolia.
3. Run `STARKNET_RELAYER_ADDRESS=0x… STARKNET_RELAYER_KEY=0x… npx tsx backend/scripts/starknet-deploy.ts`
   for a dry run, then again with `--yes`. It declares both classes, deploys the factory, and prints
   `STARKNET_FACTORY` and `STARKNET_ACCOUNT_CLASS`.
4. Set those values in `backend/.env` (see `backend/.env.example`) and restart the backend.
