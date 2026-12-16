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

Ids: `ethereum`, `arbitrum`, `optimism`, `polygon`, `avalanche`.

## Not covered

- BNB Chain: its USDC has 18 decimals and the wallet code assumes 6, so it needs a decimals change first.
- Tron, TON and Aptos are not EVM. They need their own account code and are not part of this.
