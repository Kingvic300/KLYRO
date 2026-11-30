# Klyro on Starknet (Cairo)

`KlyroAccount`: a smart account owned by a WebAuthn passkey (P-256, checked with Starknet's `secp256r1` syscall).

- **Sponsored:** anyone may submit `execute_signed(calls, nonce, expires_at, signature)` and pay its fee (Klyro's relayer does). The calls only run when the passkey signed exactly them. The challenge is `poseidon('KLYRO_SN_V1', chain_id, account, nonce, expires_at, hash(calls))`, the same as `backend/src/starknet/hash.ts`.
- **Rules for every outgoing call:**
  - an emergency lock (`lock` / `unlock`);
  - daily limits per token on `transfer` (`set_limit` / `remove_limit`);
  - no approval of a limited token, and no unlimited approval (an amount with a high word).
- **Settings:** a signed call from the account to itself.
- **Owner rotation:** `set_passkey`.

## Test

```sh
npx tsx ../../backend/scripts/starknet-vectors.ts   # real WebAuthn assertions -> tests/vectors.cairo
snforge test                                         # 4 tests
```

## Deploy (Sepolia)

The tests run on Cairo 2.21 (Scarb 2.21), but Starknet 0.14 only accepts Sierra up to 1.7, so build the class with Scarb 2.12:

```sh
scarb --version            # 2.12.x for the build you declare
sncast --account <deployer> declare --contract-name KlyroAccount --url https://starknet-sepolia-rpc.publicnode.com
```

Status: tested in snforge. Not deployed yet; this machine has only Scarb 2.21, whose Sierra 1.9.5 the network refuses ("Invalid contract class").
