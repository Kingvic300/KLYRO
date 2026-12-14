# Klyro on EVM

`KlyroPaymaster.sol` is deployed; rebuild it with `compile.cjs`.

## KlyroSmartWallet.sol (not audited, not deployed)

Adds lock, spending limits, an address allowlist and guardian recovery to an existing Coinbase Smart
Wallet v1.1, which moves to it with `upgradeToAndCall` and keeps its address, owners and money.

To build and test, in an empty folder:

1. `git clone --branch v1.1.0 https://github.com/coinbase/smart-wallet`, then `git submodule update --init`
   for `lib/solady`, `lib/webauthn-sol`, `lib/account-abstraction`, and inside `webauthn-sol` for `lib/FreshCryptoLib`.
2. `npm i --no-save solc@0.8.23 ganache@7 ethers@6 @openzeppelin/contracts@5`
3. Copy `wallet-compile.cjs`, `wallet-test.cjs` and `KlyroSmartWallet.sol` here, run `node wallet-compile.cjs`, then `node wallet-test.cjs`.

Build with `runs: 10000`: at the usual 999999 the contract is over the 24,576-byte limit.

Known limits, to settle before deploying:
- The rules do not bind someone who holds an owner passkey: an owner can change them or upgrade.
- A locked wallet still pays gas for a user operation that then fails, so a stolen passkey can burn gas money.
- A spender approved before a limit was set (including through Permit2) is not limited by it.
- Not tested: passkey signatures, the EntryPoint path and cross-chain replay.
