# Klyro on Sui

`sources/account.move` gives a Sui account the rules of the Stellar contract: limits for one payment and one day, allowlist, lock, sessions and guardian recovery. The coins sit in a shared object, so the chain enforces the rules whoever signs. **Not audited, not deployed, and not used by the app yet.**

- An owner is a Sui address, which a passkey can be. The account's address is fixed by its first owner and is known before it exists.
- Coins sent to the account's address as objects are brought in with `receive`, which anyone may call. Coins sent to its *address balance* are not handled yet, and other objects sent to it are stuck.
- Every account shares this package. **The publisher must call `sui::package::make_immutable` in the same transaction**, or whoever holds the upgrade key could take everyone's money.
- With the allowlist on, the address Klyro's fee goes to must be listed too.

```sh
sui move test --build-env mainnet     # 31 tests
```

Checked 2026-12-18 with Sui 1.86.1. Publishing was simulated against mainnet at 1.08 SUI.
