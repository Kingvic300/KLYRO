# Klyro on Gno.land

`account/` holds GNOT for people under the rules of the Stellar contract: limits for one payment and one day, allowlist, lock, sessions and guardian recovery. **Not audited, not deployed, and not used by the app yet.**

- Only GNOT moved in with `Deposit` is protected. GNOT at a person's own `g1` address is not, and what an exchange sends arrives there first.
- Nobody can change the code or move anyone's GNOT. A fix means a new package, and people moving to it.
- Calls must come straight from a person. Contracts and scripts in between are refused.
- `gnomod.toml` names the address that deploys it: change it to the deployer's before publishing.

```sh
gno test -v ./account     # 8 tests
```

Checked 2026-12-18: the tests pass, and on a local node real signed transactions deployed it, deposited, sent, and were refused over the limit, from a stranger and through a script. Deploying locked 3.3 GNOT as storage and needs about 0.02 GNOT of gas; opening an account locks about 0.38 GNOT.
