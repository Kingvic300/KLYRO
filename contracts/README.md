<img src="../frontend/public/logo/logo-icon-128.png" alt="" width="56" height="56" />

# Klyro contracts

The Klyro Solana program (Anchor 1.2.2), `programs/klyro/src/lib.rs`. Program id `9cYdxP2Qy7uSAd8cxmf5xKNVaV4yc1SDVLjDrTnndVbG` (keypair in `target/deploy/`, not committed). **Tested on a local validator only. Not deployed to devnet or mainnet. Not audited.**

## Build and deploy (local)

```sh
cargo build-sbf --manifest-path programs/klyro/Cargo.toml --features localnet   # chain id 3
npm run localnet -w backend                                                     # validator + deploy + paymaster
```

Build without features for devnet (chain id 2) and with `--features mainnet` for mainnet (chain id 1). The chain id is part of every signed message, so one build serves exactly one network.

## Accounts

| Account | Seeds | Holds |
| --- | --- | --- |
| Smart account | `["smart_account", sha256(creating P-256 key, 33 bytes)]` | Up to 5 signers (key, kind, rpIdHash), nonce, policy, daily spend, guardians (up to 7), threshold, timelock and recovery epoch. |
| Vault | `["vault", smart_account]` | SOL (system account) and, as owner, the token accounts. |
| Recovery request | `["recovery", smart_account, sha256(new key)]` | New key, approval bitmask, epoch, and when it reached the threshold and becomes executable. |

## How an action is authorized

Each transaction has a `Secp256r1SigVerify` instruction immediately followed by one Klyro instruction. Klyro reads the precompile instruction through the instructions sysvar and requires that it verified the signer's registered key over `authenticatorData ‖ sha256(clientDataJSON)`, with the registered rpIdHash and the UP and UV flags. It also requires a `webauthn.get` clientDataJSON whose challenge is `base64url(sha256(message))`. The message (format in `docs/API_CONTRACT.md`) is rebuilt from the instruction's own arguments and accounts, so nothing can be substituted after signing. The nonce must match and is incremented. Klyro must be called top-level, not through CPI.

## Instructions

| Instruction | Does |
| --- | --- |
| `create_account` | Creates the account. Needs the new key's own signature (no front-running). The payer pays rent. |
| `transfer_sol` | Vault → recipient, within per-transfer and daily SOL limits. |
| `transfer_token` | Vault's token account → a token account owned by the signed recipient, policy mint only, within limits. Browser-kind signers are capped at 100 / 200 whole tokens. |
| `add_signer`, `remove_signer` | Up to 5 signers; the last one cannot be removed. |
| `set_policy` | Per-transfer and daily limits, and the token mint. |
| `set_recovery` | Guardians (≤ 7 Solana keys), threshold and timelock. Starts a new recovery epoch. |
| `initiate_recovery` | Permissionless; the NEW key must sign the request. Opens a request PDA `["recovery", account, sha256(new key)]`. |
| `approve_recovery` | A guardian's Ed25519 signature (Ed25519 precompile) over the approval text; starts the timelock at threshold. |
| `cancel_recovery` | Any current signer, passkey-signed. Closes the request. |
| `execute_recovery` | Permissionless after threshold + timelock: the new key replaces every signer. Policy and guardians are unchanged. |

`add_signer`, `remove_signer`, `set_policy` and `set_recovery` need a **passkey** signer: browser-key signers are restricted to capped transfers (100 / 200 tokens, 0.5 / 1 SOL per transfer / per day) and cancelling recoveries.

Each instruction can include a user-signed `vault_fee` (≤ 100,000 lamports) that the vault pays to the fee payer.

Session keys, the sponsorship toggle, staking and rent recovery are **not implemented**. Errors are codes 6000+ (see `KlyroError`).

## Before mainnet

External audit; upgrade authority moved to a multisig; precompile activation verified on mainnet.
