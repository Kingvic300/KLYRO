# Contract review, 2026-12-15

A read-through by Claude, not a formal audit. Nothing here was fuzzed or formally verified, and the
EVM wallet's own tests (`wallet-test.cjs`) were not re-run. It does not replace an outside audit before
real money rides on these contracts.

**Covered:** `contracts/evm/KlyroPaymaster.sol`, `contracts/evm/KlyroSmartWallet.sol`,
`contracts/stellar/account/src/lib.rs`, `contracts/stellar/factory/src/lib.rs`.
**Not covered:** `contracts/programs/klyro` (Solana: no Solana network is enabled in production) and
`contracts/starknet`.

Severity is about the loss to a user or to Klyro if it is abused: High = funds or control lost,
Medium = recovery or protection defeated, Low = limited or needs unusual conditions.

## What holds up

- **Stellar account:** passkey signatures need user presence and verification, the rpIdHash, the exact
  challenge and a low-S P-256 signature. The relying party is the exact hostname
  (`location.hostname`), not a parent domain, so sibling sites cannot ask for assertions. Replay is
  stopped by Soroban's own nonces. Session keys can only send one token, inside a limit, to one
  recipient, and can never manage the account. Joint signatures are domain separated and each account
  checks that its own hash is in the set.
- **Paymaster:** the signed hash covers every operation field, the chain id, the paymaster address, a
  per-sender nonce and the validity window, so a signature cannot be moved to another chain, paymaster
  or operation.
- **Smart wallet rules fail closed:** a limited token called in a shape the wallet cannot read reverts
  (`UnsupportedCall`), and an allowlisted wallet refuses calls to unlisted targets.

## Findings

### High

**W1 / A2. Nothing loosens the rules slowly, so a stolen signing device beats every rule.**
EVM wallet and Stellar account. Any owner passkey can, in one signature and with no delay, remove limits,
turn the allowlist off, unlock, add its own passkey, remove everyone else's, change the guardians or
upgrade the code. The rules therefore stop mistakes, malicious approvals and off-wallet signatures, but
not the case people worry about most: a thief holding an unlocked device. The contracts' own comments say
the owner is not bound. Fix: a delay (for example 24 hours) on everything that loosens protection or
changes who controls the account, that a guardian can cancel or any owner can veto.

### Medium

**A1. One guardian can block a Stellar recovery.** `approve_recovery` replaces the pending request when
it is called with a different key, even after the threshold was met and the timelock is running, and
that resets `executable_at`. One compromised or hostile guardian can keep restarting it. The EVM wallet
already refuses this after the threshold is met (`NotReady`); the Stellar account does not. Not covered
by a test. Fix: copy the EVM rule.

**A3. `upgrade(wasm_hash)` accepts any code.** A single owner signature replaces the account's code. A
phished signature for an opaque upgrade is total loss. Fix: allow only hashes Klyro has published, or
put it behind the delay in W1.

**W2. One guardian can reset the EVM recovery before the threshold.** A different key wipes the other
guardians' approvals. A guardian can also lock the wallet repeatedly (by design; only an owner unlocks).

**W3. Guardians and rules survive a recovery.** After a recovery from a compromise the old guardians,
limits and allowlist stay. A compromised guardian keeps its power.

**P1. The paymaster's signer is one hot key.** The same key (`EVM_RELAYER_KEY`) is the immutable verifying
signer and the transaction submitter. If it leaks, an attacker can sign operations for any sender and
spend the paymaster deposit on gas. User funds are not at risk. The signer cannot be rotated: a new one
means a new paymaster address. Keep the deposit small (as planned), alert on a falling deposit, and
withdraw the surplus.

### Low

- **W4. Limits cover fungible tokens only.** ERC-20 `transfer`, `approve`, `increaseAllowance` and
  `transferFrom` with exact calldata. NFTs (ERC-721/1155), ERC-777, tokens with no limit set and anything
  sent to an allowlisted contract are not limited.
- **P2. A user can make Klyro pay for a failed send.** Prepare a send, move the funds out another way, then
  submit: the operation fails after validation, Klyro pays the gas and gets no fee. Cheap on Base, costly
  on Ethereum. The daily cap (now taken at submit) bounds it.
- **W5. `isValidSignature` is refused whenever any rule is on.** This stops permit-style signatures from
  bypassing the rules, but breaks wallet logins and Permit2 for those wallets.
- **A4. Passkeys are checked only for the `0x04` prefix, not for being on the curve.** A guardian-approved
  off-curve key replaces every passkey and leaves the account unusable until guardians recover again.
  Anyone can also create an account for a garbage key through the factory (harmless).
- **A5. Rules cover `transfer`, `approve`, `burn` and `burn_from` only.** Other token functions and
  arbitrary contract calls made through `execute` are not held to the allowlist or limits.
- **W6. The wallet emits no event when a guardian approves a recovery.** Watchers see only the threshold.

### Operational

- **A6. Stellar rent.** An account's instance is archived after about 30 days unused (restorable). The
  shared WASM code entry is kept alive by the operator (`stellar contract extend --wasm-hash ...`). If it
  expires, every account stops working until someone restores it. Put the extension on a schedule with an
  alert.
- **F1. The factory has no admin** and a fixed account WASM, which is good for trust, but a fix for new
  accounts means a new factory and new addresses.
- **W7. Before deploying `KlyroSmartWallet`:** its README lists what is untested (passkey signatures, the
  EntryPoint path, cross-chain replay). Upgrades replayed across chains need the implementation at the same
  address on every chain.

## Suggested order

1. A1 (copy the EVM guardian rule into the Stellar account) and A3.
2. W1 / A2: the delay on loosening protection. This changes what the product can promise.
3. P1 monitoring now (it needs no contract change), and A6 scheduling.
4. Solana and Starknet, then an outside audit of the Stellar account before it holds large balances.

## Status of the fixes (same day)

Source changes only. **Nothing here is deployed**: the Stellar account on mainnet keeps its old code until
the new WASM is built, uploaded, the factory is pointed at it for new accounts, and each existing account's
owner upgrades (the app's upgrade button now does the announce-then-install steps).

| Finding | State |
|---|---|
| A1, one guardian blocks a Stellar recovery | **Fixed in source.** `approve_recovery` returns `RecoveryPending` once the countdown has started. Test: `one_guardian_cannot_restart_a_recovery_that_is_already_counting_down`. |
| A3, Stellar upgrade accepts any code | **Fixed in source.** `propose_upgrade`, then `upgrade` after 24 hours; the owner or any guardian can cancel. App and server have the new actions. Test: `an_upgrade_waits_and_a_guardian_can_stop_it`. The install step itself (the code swap) is not exercised by the unit test. |
| W2, EVM recovery reset by one guardian | **Fixed in source, not compiled.** A different key cannot replace a proposal that already has approvals, until an owner cancels or 7 days pass. |
| W3, guardians survive an EVM recovery | **Fixed in source, not compiled.** Recovery now clears the guardians (the recovered owner sets them up again); limits and the allowlist stay. |
| EVM upgrade without delay | **Fixed in source, not compiled.** `proposeUpgrade`, then `upgradeToAndCall` after 24 hours; owner or guardian can cancel. Moving a Coinbase wallet to this contract the first time is still one step. |
| P1, hot paymaster signer | **Monitored, not removed.** A 15-minute check logs an error and adds a line to the daily email when the deposit falls fast or runs low. The key is still one hot key. |
| W1 / A2, no delay on loosening protection | **Not done.** Upgrades now have the delay. Removing limits, turning the allowlist off, adding or removing passkeys and changing guardians still take effect at once. That needs queued changes in both contracts, new screens, and a decision on how long and who can veto. |
| A6, Stellar rent | **Done.** Admin shows days left per entry and the fee account's balance, and the daily email warns. The server already renews it hourly. |

The EVM contract edits need a build and a run of `wallet-test.cjs` (README steps) before anyone trusts them.
