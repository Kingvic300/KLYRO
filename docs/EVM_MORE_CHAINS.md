# Turning on Ethereum, Arbitrum, Optimism, Polygon and Avalanche

The code for all five is in. They stay off until the server lists them in `EVM_WALLET_NETWORKS`, because a
network can only be used once its paymaster exists and holds a deposit there. Switching one on early would
let money arrive at an address the wallet cannot yet spend from, and every send would fail with
"Klyro cannot pay the network fee".

Every wallet already has one address that is the same on all of these chains, so once a network is on, every
account has it. Nothing is created per account.

## Per chain (same steps as docs/EVM_MONAD_LAUNCH.md)

1. Dry run, spends nothing: `npx tsx --env-file=.env scripts/evm-paymaster.ts` with the new ids in
   `EVM_WALLET_NETWORKS`. It prints the relayer address and what is missing. The paymaster address must be
   the same as on Base.
2. Send gas to the relayer on that chain: the native token (ETH on Arbitrum and Optimism, POL, AVAX, ETH on
   Ethereum) for the deploy plus the deposit. Ethereum mainnet is the dear one; start small elsewhere.
3. `npx tsx --env-file=.env scripts/evm-paymaster.ts --send --deposit=arbitrum:<amount>` (one chain at a time).
4. Add the id to `EVM_WALLET_NETWORKS` on the server, recreate `klyro-api`, and make one small send.

USDT is held and sent on all of these except Injective, with the fee taken in USDT. The contracts are fixed in `EVM_USDT`
(`sdk/src/verify-evm.ts`). `npx tsx scripts/evm-usdt-check.ts <id>` sends some in simulation and spends nothing; all seven passed
on 2026-12-30. Optimism has two tokens called USDT: Klyro holds USD₮0 (`0x01bF…1071`), and NEAR Intents lists the older one as
USDT, so USDT held on Optimism can be sent but not cashed out. Base's has no bridge route at all.

Ids: `ethereum`, `arbitrum`, `optimism`, `polygon`, `avalanche`, `injective`.

## Ethereum, Arbitrum and Optimism

Checked on 2026-12-29: the wallet factory is on all three, and `npx tsx scripts/evm-wallet-check.ts ethereum` (or `arbitrum`,
`optimism`) passes a whole passkey send in simulation. The paymaster is not deployed on any of them yet.

What to send to the relayer (`evm-paymaster.ts` prints its address), ETH on that network itself:

| Network | Send | Of which `--deposit` |
|---|---|---|
| Ethereum | 0.04 ETH | 0.02 |
| Arbitrum | 0.002 ETH | 0.001 |
| Optimism | 0.002 ETH | 0.001 |

A send is refused unless both the deposit and the relayer could cover its gas limits. On Ethereum, 0.02 of each is enough up to
about 5 gwei; above that sends stop with "Klyro cannot pay the network fee" until gas falls or more is added. People pay the
fee themselves, so this is a float, not a cost.

## Ethereum without a deposit

`EVM_NO_PAYMASTER_NETWORKS=ethereum` (with `ethereum` in `EVM_WALLET_NETWORKS`) skips the paymaster there: no contract to deploy and
no deposit. Operations carry a gas price of zero, so the wallet is never charged gas by the network; the relayer pays, and the
fee in the send (USDC, USDT or ETH) pays the relayer back in the same transaction. `EVM_FEE_COLLECTOR` is not used there.

- The relayer still needs a float, because it pays first: a send is refused unless it could cover about 1.8M gas.
- A fee paid in USDC or USDT does not refill its ETH. The gas treasury swaps USDC; USDT piles up until someone moves it.
- If a send fails on-chain after its check, its fee is lost to Klyro. Sends are run first to keep that rare, and capped a day per wallet.
- A signed send has no end time. It stops being valid when the wallet's next operation there goes through.
- Claim links carry their fee when they are made, so the relayer fronts the claim itself.

`npx tsx scripts/evm-no-paymaster-check.ts sepolia` (or `ethereum`) runs whole sends against the live network in simulation and
spends nothing. The `evm-sends` workflow runs it on GitHub.

## Ethereum's Glamsterdam upgrade

It makes new accounts and storage cost several times more gas (EIP-8037). Live on Sepolia since 2026-10-06; planned for mainnet on
2027-01-26 when checked on 2027-01-01. On Sepolia a first send uses about 1.4M gas, against 0.4M on Ethereum before it. Klyro asks the
node what creating a wallet costs (`creationExtra`, every ten minutes) and sets gas limits and fees from that, so nothing has to be
changed on the day. A first send will cost people about four times more gas there, and the relayer's float must be larger too.

## Injective

Done on mainnet on 2026-12-27: wallet code, factory and paymaster are deployed, with 0.2 INJ deposited. Only step 4 is a server setting.

Same steps, with one first: Coinbase has not put its wallet there. `npx tsx --env-file=.env scripts/evm-wallet-factory.ts
injective --send` does it, at the same addresses as everywhere, for about 0.0012 INJ. Do not list `injective` in
`EVM_WALLET_NETWORKS` before that: money could arrive at an address nobody can move it from.

1. Send 0.5 INJ to the relayer (`evm-paymaster.ts` prints its address) on Injective.
2. The factory script above, then `evm-paymaster.ts --send --deposit=injective:0.2` with `injective` in `EVM_WALLET_NETWORKS`.
3. `npx tsx scripts/evm-wallet-check.ts injective` runs a whole passkey send in simulation and spends nothing.
4. Add `injective` to `EVM_WALLET_NETWORKS` on the server and make one small send.

It has no P-256 precompile, so checking a passkey costs more gas (about 475k for a first send), still under a cent.
INJ to USDC goes through the account's swap address (`service/cctp/injective-in.ts`), so it also needs `injective` in `CCTP_CHAINS`.
Klyro holds that address's key, so the app does not show it to people who have a wallet there; INJ passes through it only during a swap.

## Not covered

- BNB Chain: its USDC has 18 decimals and the wallet code assumes 6, so it needs a decimals change first.
- Tron, TON and Aptos are not EVM. They need their own account code and are not part of this.
