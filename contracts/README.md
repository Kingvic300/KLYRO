<img src="../frontend/public/logo/logo-icon-128.png" alt="" width="56" height="56" />

# Klyro contracts

The Klyro Solana program (Anchor). **Nothing is written or deployed yet.** This folder will hold it. Below is the interface the frontend and the SDK already build transactions for, so the program should match it.

## Accounts

| Account | Seeds | Holds |
| --- | --- | --- |
| Smart account | `["smart_account", sha256(compressed P-256 passkey key)]` | Signers, guardians, recovery threshold and timelock, spending policy, sessions, fee mode, `rent_payer`, `rent_owed_lamports`, `last_active_at`. |
| Vault | `["vault", smart_account]` | The account's SOL. Its USDC sits in the vault's associated token account. |

The frontend uses the placeholder program ID `CJ4puhfR3T426aLtPgMPNPMm2Qis7oUqubQS2d3fTwJ3` (override with `VITE_KLYRO_PROGRAM_ID`). Addresses derived from it change once the real program ID is set.

## How a signed action works

Each transaction has two instructions:

1. A `Secp256r1SigVerify` precompile instruction that checks the passkey's P-256 signature over `authenticatorData ‖ sha256(clientDataJSON)`.
2. A Klyro instruction that reads the instructions sysvar, confirms that the precompile verified the expected key and message, checks the WebAuthn challenge, origin, relying party, user-verified flag and replay counter, and then runs the action.

`verifyApproval` in [`@klyro/sdk/server`](../sdk/README.md) runs the same checks off-chain, so relayers can refuse a bad approval before paying a fee.

## Instructions

| Instruction | Does |
| --- | --- |
| `execute` | Transfers SOL or USDC from the vault, within the spending policy. |
| `add_signer` | Adds another passkey or browser key. |
| `add_guardian`, `remove_guardian` | Changes recovery guardians. |
| `set_recovery_config` | Sets the guardian threshold and the timelock in seconds. |
| `create_session`, `revoke_session` | Gives an app a key with a USDC limit, an expiry and allowed programs, or takes it back. |
| `set_policy` | Sets the daily and per-transfer limits and whether new recipients are allowed. |
| `set_fee_mode` | Turns paymaster sponsorship on or off. |

Planned in the [backend PRD](../docs/Klyro-backend-PRD.pdf) for rent recovery:

| Instruction | Does |
| --- | --- |
| `close_account` | Needs the owner's passkey, zero USDC and no SOL. Closes the vault's USDC account and the smart account, and refunds rent to the sponsor, or to the user if they already repaid. |
| `reclaim_dormant` | Permissionless, only after 12 months empty and inactive. Returns the rent to the sponsor. |

## Before mainnet

- An external security audit.
- Deploy cost: about 1.5 to 3 SOL of program rent, most of it refundable, plus a paymaster float.
