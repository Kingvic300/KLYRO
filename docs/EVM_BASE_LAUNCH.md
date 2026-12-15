# Base wallets on mainnet: settings and test plan

Turns on send from the Klyro smart wallet on **Base only**. Ethereum and Monad stay off until Base has run
cleanly (Monad has no testnet with the wallet factory, so its first mainnet send is its first real test).

What this switches on: one Coinbase Smart Wallet v1.1 per Klyro wallet (its passkeys are the owners), gas
paid by `KlyroPaymaster` from a deposit Klyro funds, and a fee taken from each send (network fee + 50%,
at least $0.01, in the asset sent).

What it does **not** have: lock, limits, allowlist or guardian recovery on Base. `KlyroSmartWallet.sol`
adds them but is not audited and not deployed. A stolen device passkey can empty a Base wallet. Test with
small amounts and say so in the app before opening it to others.

## 1. Settings

Put these in `/opt/apps/env/klyro.env` on the server (chmod 600). Never in git, chat or the frontend.

| Setting | Value | Why |
|---|---|---|
| `EVM_WALLETS_ENABLED` | `true` | The switch. Off by default. |
| `EVM_WALLET_NETWORKS` | `base` | Only Base. The default also lists monad. |
| `EVM_RELAYER_KEY` | a **new** `0x` + 64 hex key | Signs and submits operations, is refunded from the deposit. Not `BASE_RELAYER_KEY`: CCTP keeps its own funded key. |
| `EVM_PAYMASTER_OWNER` | an address you control, **not** the relayer | Can withdraw the paymaster's deposit. Part of the paymaster's address, so it cannot change later. Use a hardware or multisig address. |
| `EVM_SPONSOR_DAILY_OPS` | `3` for the first week, then `10` | Sponsored sends per wallet per day: caps what a bug or abuse can spend. |
| `EVM_FEE_MARKUP_BPS`, `EVM_FEE_MIN_USD` | leave the defaults (`5000`, `0.01`) | Fee per send. |
| `EVM_FEE_COLLECTOR` | leave unset | Fees then go to the relayer and refill its gas. |
| `STELLAR_NETWORK` | `mainnet` (already) | Selects the mainnet network list. |

Make the key on a trusted machine and write it straight into the file:

    node -e "console.log('0x'+require('crypto').randomBytes(32).toString('hex'))"

## 2. Free checks first (nothing is spent)

From `backend/`:

    npx tsx scripts/evm-wallet-check.ts base-sepolia    # expect PASS on all three lines
    npx tsx scripts/evm-wallet-check.ts sepolia
    npx vitest run -c vitest.stellar.config.ts test/stellar/client-verify-evm.test.ts

These prove, by simulation, that the passkey signature, the paymaster signature and the owner sync are
accepted. They do not prove anything about Base mainnet.

## 3. Deploy the paymaster and fund its deposit

1. With the settings above in the env used by the script, dry run (spends nothing):

       npx tsx --env-file=.env scripts/evm-paymaster.ts

   It prints the relayer address, the owner, the paymaster address (the same on every chain) and what
   is missing on Base.
2. Send ETH **on Base** to the relayer address: the deploy cost it prints plus the deposit you want.
   Start with a small deposit (for example 0.01 ETH) and top up from the hourly numbers; Base sends cost
   cents each.
3. Deploy and deposit:

       npx tsx --env-file=.env scripts/evm-paymaster.ts --send --deposit=base:0.01

4. Check on basescan.org that the paymaster address has code, and that the EntryPoint v0.6
   (`0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789`) `balanceOf(paymaster)` equals the deposit.

## 4. Turn it on

1. Add the settings to the server env file and recreate `klyro-api` (the deploy's canary rolls back on a
   failed health check, so use the normal deploy path if you can).
2. Confirm:

       curl -s https://api.klyro.usestakesync.xyz/v1/evm/wallet/config

   It should say `enabled: true` with one network, `base`. Anything else: stop and read the API log.

## 5. Mainnet test (about $5 in total, with your own wallet)

Do these in order. Stop at the first failure and turn it off (section 6).

1. **See the address.** Open Networks in the app. The Base address is the same one you would use on
   Ethereum and Monad. It exists before it is deployed.
2. **Receive.** Send $2 of USDC on Base from an exchange or another wallet to that address. The app should
   show the balance on its next refresh.
3. **First send, with a deploy.** Send $1 USDC to a second address you own. At the review screen check the
   amount, the recipient and the fee, and that **Cancel** leaves nothing sent. Then confirm.
   Expect: the passkey prompt appears once; the result links to basescan; the recipient got $1; your
   balance fell by $1 plus the fee; the fee is at least $0.01; the wallet contract now exists at your
   address.
4. **Second send.** Same again. It should be cheaper because nothing is deployed this time.
5. **Native ETH.** Send a tiny amount of ETH. The fee comes out of the ETH.
6. **Refusals.** Each must be refused with a clear message and no transaction: a malformed address; more
   than the balance; the review screen reopened after it was confirmed once (a reviewed request can be
   used once only).
7. **Daily cap.** With `EVM_SPONSOR_DAILY_OPS=3`, make a fourth send in one day. It must be refused.
   Then restore the value you want.
8. **Second device.** Add another passkey to the wallet, then send again. The new passkey becomes an owner
   on Base in that same operation (`inSync` turns true in `GET /v1/stellar/accounts/:address/evm`).
9. **Gas accounting.** After the sends, the paymaster deposit on the EntryPoint has fallen by about the gas
   used, the relayer's ETH has not fallen by more than its own small gas, and the fees reached the
   collector. If the relayer's balance is draining, turn it off.

Record the transaction links in `docs/TEST_RESULTS.md`. Then update the Base profile in
`backend/src/chains/adapters.ts`: it still says "receive only", so `GET /v1/chains` will keep showing
send as `none` even with the wallet on. Set send, simulate, sponsor and multi_device for Base, and mark
`verified` as `live` only for what steps 3 to 8 proved.

## 6. Turning it off

Set `EVM_WALLETS_ENABLED=false` and recreate `klyro-api`. Wallets keep their money: the owners are the
users' passkeys, and nothing is held by Klyro. Sends stop, because the paymaster only pays for operations
the server signs. The owner address can withdraw what is left of the deposit.

## 7. Then

- Monad: same steps with `EVM_WALLET_NETWORKS=base,monad` and MON for the relayer. Monad charges the gas
  limit, not the gas used, so watch the first deposits closely.
- Ethereum: only after its gas float is funded.
- Lock, limits, allowlist and guardian recovery: audit and deploy `KlyroSmartWallet.sol`, close the gaps
  in `contracts/evm/README.md`, then upgrade wallets one by one.

## 8. Withdrawing: how much is safe

Two balances, two rules.

**Send fees** (at `EVM_FEE_COLLECTOR`, or the relayer if unset). Take them out any time. If the collector is
the relayer, leave **0.002 ETH** on it for its own gas and move the rest, USDC included, to your own address.

**Paymaster deposit** (the gas float). Sends stop when it reaches zero, so only withdraw the surplus.

    keep      = the larger of 0.005 ETH and 30 days of what it has actually burned, doubled
    burn/day  = (deposit at start + top-ups - deposit now) / days since the first send
    withdraw  = deposit now - keep       (nothing, if that is negative)

- **First week: withdraw nothing.** There is no measured burn yet. Run the test plan, then use the first
  7 days of real sends to set `burn/day`.
- **Example:** it burned 0.0004 ETH a day, so keep = max(0.005, 30 x 0.0004 x 2 = 0.024) = 0.024 ETH. With
  0.03 ETH in the deposit, withdraw at most 0.006 ETH.
- **Read the numbers:** `getDeposit()` on the paymaster, or `balanceOf(paymaster)` on the EntryPoint
  `0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789`, both on basescan. The wallet's own EVM home endpoint also
  returns the deposit per network.
- **Never withdraw it all** while wallets are live: the next send fails until the owner tops it up. A
  Base gas spike raises the burn, which is why the rule doubles it.
- Withdraw in one transaction from the owner address: `withdrawTo(your address, amount)` on the paymaster.
  Check the address and the amount twice. It cannot be undone.
