# Monad wallets on mainnet: settings and test plan

Read `docs/EVM_BASE_LAUNCH.md` first. Monad uses the same code, relayer key, paymaster owner and fee rules.
This page only covers what differs. Do **not** start it until Base has run for at least a week with every
test in the Base plan passing and no unexplained drain on the relayer.

## What is different about Monad

- **No testnet proof.** Monad's testnet has no Coinbase Smart Wallet factory, so the free simulation checks
  (`evm-wallet-check.ts`) cannot run for it. The factory, the wallet implementation and EntryPoint v0.6 were
  found deployed on Monad mainnet on 2026-12-11. Your first mainnet send is its first real test.
- **Gas is charged on the limit, not on what is used.** The relayer pays for the whole gas limit of its
  transaction and is refunded only for the gas the operation used. The code keeps a 15% margin on the
  estimate for this reason. The fee users pay is the expected network cost plus 50%, which must cover the
  gap. Section 3 checks that it does.
- **The native coin is MON,** priced from CoinGecko (`monad`). If that price is unavailable, sends are
  refused with "the Monad fee can't be worked out": a refusal, not a free send.
- **USDC** is Circle's native USDC on Monad, `0x754704Bc059F8C67012fEd69BC8A327a5aafb603` (6 decimals,
  chain id 143, explorer monadscan.com).
- **One relayer address on every chain**, and one paymaster address too: the paymaster is deployed by CREATE2
  from the relayer and the owner, so on Monad it appears at the **same address as on Base**.

## 1. Settings

Only one setting changes, in `/opt/apps/env/klyro.env`:

| Setting | Value |
|---|---|
| `EVM_WALLET_NETWORKS` | `base,monad` |

Leave `EVM_RELAYER_KEY`, `EVM_PAYMASTER_OWNER`, `EVM_SPONSOR_DAILY_OPS` (keep `3`), the fee settings and
`EVM_FEE_COLLECTOR` as they are. Do not recreate `klyro-api` until section 2 is finished.

## 2. Fund and deploy the paymaster on Monad

1. Dry run with `EVM_WALLET_NETWORKS=base,monad` in the script's env (spends nothing):

       npx tsx --env-file=.env scripts/evm-paymaster.ts

   For Monad it prints the relayer's MON balance, the deploy cost and whether the paymaster exists. Check
   that the paymaster address equals the one on Base.
2. Send MON to the relayer address (`0x109D971E1DDb619dFE313b0D5532860b8C96b29f`) on Monad: the deploy cost
   plus the deposit. Start small, for example the equivalent of $10 as the deposit.
3. Deploy and deposit, for Monad only:

       npx tsx --env-file=.env scripts/evm-paymaster.ts --send --deposit=monad:<amount of MON>

   Base is skipped if it already holds what is needed. Check on monadscan.com that the paymaster has code and
   that the EntryPoint `balanceOf(paymaster)` equals the deposit.
4. Now add `monad` to `EVM_WALLET_NETWORKS` on the server and recreate `klyro-api`. Confirm that
   `GET /v1/evm/wallet/config` lists `base` and `monad`.

## 3. Mainnet test (about $5, your own wallet)

Same order as Base. Stop at the first failure and remove `monad` from `EVM_WALLET_NETWORKS`.

1. **Address.** Networks shows the same address as on Base.
2. **Receive.** Send $2 of USDC on Monad, and a little MON, to that address.
3. **First send, with a deploy.** Send $1 USDC to an address of yours. At the review, check the fee is shown
   in USDC and Cancel sends nothing. Confirm. The wallet is created in the same operation.
4. **Second send,** and a tiny **MON** send (the fee comes out of the MON).
5. **Refusals,** the daily cap, and adding a second device, exactly as on Base.
6. **The gas-limit check, the one that matters here.** Note the relayer's MON balance and the paymaster
   deposit before step 3 and after step 4. For each send:

       what the relayer spent  =  relayer MON before  -  relayer MON after   (plus the refund it received)
       what Klyro earned       =  fee paid by the user, in USDC, at the MON price

   The deposit should fall by about the gas the operation used, and the fee should be more than the
   relayer's own loss from paying the limit. If the relayer loses more than the fee brings in, raise
   `EVM_FEE_MARKUP_BPS` (try `8000`) or turn Monad off. Do not leave it running at a loss.
7. **Price outage.** If you can, confirm that with the price unavailable a send is refused rather than made
   free.

Record the transaction links in `docs/TEST_RESULTS.md`, then update the Monad profile in
`backend/src/chains/adapters.ts` the same way as Base.

## 4. Admin and withdrawals

- The Treasury page shows Monad's deposit and the relayer's balance. It gives **no safe-to-withdraw figure**
  for MON yet: use the same rule by hand (keep 30 days of measured burn, doubled) and use "Withdraw anyway".
- The owner's browser wallet must have Monad added (chain id 143, RPC `https://rpc.monad.xyz`). Admin asks
  the wallet to switch to it, and the switch fails if the wallet does not know the network.

## 5. Turning it off

Remove `monad` from `EVM_WALLET_NETWORKS` and recreate `klyro-api`. Wallets keep their money. The owner can
withdraw what is left of the deposit.
