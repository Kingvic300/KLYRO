# Klyro on EVM

`KlyroPaymaster.sol` is deployed; rebuild it with `compile.cjs`.

## KlyroSmartWallet.sol (not audited, not deployed)

Adds lock, spending limits, an address allowlist and guardian recovery to an existing Coinbase Smart
Wallet v1.1, which moves to it with `upgradeToAndCall` and keeps its address, owners and money.

To build and test, in an empty folder:

1. `git clone --branch v1.1.0 https://github.com/coinbase/smart-wallet`, then `git submodule update --init`
   for `lib/solady`, `lib/webauthn-sol`, `lib/account-abstraction`, and inside `webauthn-sol` for `lib/FreshCryptoLib`.
2. `npm i --no-save solc@0.8.23 ganache@7 ethers@6 @openzeppelin/contracts@5`
3. Copy the `wallet-*.cjs` files and `KlyroSmartWallet.sol` here, run `node wallet-compile.cjs`, then `node wallet-test.cjs`
   (the rules) and `node wallet-passkey-test.cjs` (passkeys, the EntryPoint, the live Coinbase wallet's code, two chains).
4. `KEY=0x… node wallet-deploy.cjs` is a dry run on Base Sepolia; `--send` deploys. It refuses mainnets.

Live wallets run Coinbase's v1.0 code (0x0001…9e72 on Base, Monad and Base Sepolia, checked 2026-12-18). Its owner
storage is the same as v1.1's, and the passkey test upgrades from that code.

Build with `runs: 10000`: at the usual 999999 the contract is over the 24,576-byte limit.

Known limits, to settle before deploying:
- The rules do not bind someone who holds an owner passkey: an owner can change them or upgrade.
- A locked wallet still pays gas for a user operation that then fails, so a stolen passkey can burn gas money.
- A spender approved before a limit was set (including through Permit2) is not limited by it.
- With the allowlist on, the address Klyro's fee goes to must be listed too, or every send fails.
- With any rule on, message signatures (USDC permit, dapp sign-in) are refused.
- Not tested: a real phone's passkey, and Klyro's paymaster paying for an upgraded wallet.
