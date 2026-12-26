# Testnet or mainnet

This page shows what works on Stellar testnet and mainnet, and which env flags control it. Defaults below come from `backend/src/configuration/config.ts` (the real runtime defaults). `backend/.env.example` shows a sample local setup and may set different values.

## Networks and feature flags

| Feature | Testnet | Mainnet | Flags (default in `config.ts`) | Notes |
| --- | --- | --- | --- | --- |
| Stellar accounts (passkey smart wallet, send/receive, limits, recovery, session keys) | Yes, when Stellar is configured | Yes, when Stellar is configured | `STELLAR_NETWORK` (`testnet`), `STELLAR_FACTORY_ID` (unset), `STELLAR_PAYMASTER_SECRET` (unset), `STELLAR_RPC_URL` (unset; falls back per network), `STELLAR_USDC_ISSUER` (unset; Circle issuer per network) | Stellar is enabled only when both `STELLAR_FACTORY_ID` and `STELLAR_PAYMASTER_SECRET` are set (`backend/src/service/stellar/net.ts`). Factory IDs: testnet `CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ`, mainnet `CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q`. |
| Sponsored fees (Klyro pays some Stellar fees) | Yes | Yes | `STELLAR_SPONSORED_PER_DAY` (`0`), `STELLAR_SETTINGS_PER_DAY` (`20`), `STELLAR_MAX_FEE_STROOPS` (`10000000`), `STELLAR_CREATE_PER_IP_PER_DAY` (`5`) | Account creation, cash-outs and bridges are handled separately from the daily sponsored-transaction count. `STELLAR_SPONSORED_PER_DAY` is the number of normal account transactions per day Klyro pays; `0` means normal sends pay their own fee. `.env.example` sets `STELLAR_SPONSORED_PER_DAY=3` as a sample. |
| Swaps (XLM/USDC via Soroswap) | Yes, when Stellar is configured | Yes, when Stellar is configured | `STELLAR_SWAP_ROUTER` (unset; Soroswap router per network), `STELLAR_SWAP_FEE_BPS` (`20`) | No separate on/off flag. The swap router defaults per network in `backend/src/service/stellar/net.ts`. |
| Swap or send from a Monad or Base wallet straight to Stellar (Uniswap, then Circle, in one operation) | No: the addresses are mainnet only | Supported by code, off by default | `CCTP_BURN_FROM` (empty; `monad`, `base`), limits `CCTP_MIN_USDC`, `CCTP_MAX_USDC` | Off, or with no fair price there, MON and ETH swaps use NEAR Intents. Monad is free at Circle; Base uses fast finality, at most 0.05%. Klyro pays the Stellar fee of the mint. |
| CCTP (Stellar <-> EVM USDC) | Supported by code, off by default | Supported by code, off by default | `CCTP_ENABLED` (`false`), `CCTP_CHAINS` (`base`), `CCTP_FEE_BPS` (`10`), `CCTP_MIN_USDC` (`1`), `CCTP_MAX_USDC` (`10000`), `CCTP_RPC_URLS` (unset), `BASE_RELAYER_KEY` (unset), `CROSS_CHAIN_FLAT_FEE_USDC` (`0.09`) | Uses Circle Iris for attestations: sandbox on testnet, production on mainnet (`backend/src/service/cctp/cctp.ts`). Needs the relayer key funded for gas on each enabled chain. |
| NEAR Intents bridge (bridge out to other chains) | No for real 1Click (mainnet only) | Yes when enabled | `STELLAR_BRIDGE_ENABLED` (`false`), `STELLAR_BRIDGE_FEE_BPS` (`30`), `ONECLICK_URL` (`https://1click.chaindefuser.com`), `ONECLICK_JWT` (unset), `STELLAR_BRIDGE_REFUND_TO` (unset) | `backend/src/service/stellar/bridge.ts` refuses real 1Click on testnet because 1Click has no testnet. A non-default `ONECLICK_URL` (test double) can be used for testnet testing. |
| Naira rails (buy/cash out, Linq) | Not a live Linq rail; mock mode only for local/dev use | Live only when explicitly configured | `LINQ_ENABLED` (`false`), `LINQ_API_KEY` (unset), `LINQ_WEBHOOK_SECRET` (unset), `LINQ_API_URL` (`https://confidential-brianna-uselinq-52e2b233.koyeb.app`), `STELLAR_ONRAMP_ENABLED` (`true`), `STELLAR_ONRAMP_FEE_BPS` (`20`), `STELLAR_CASHOUT_FEE_BPS` (`50`), `STELLAR_CASHOUT_FEE_MAX_USDC` (`5`), `LINQ_ONRAMP_MIN_NGN` (`1000`), `LINQ_MAX_NGN` (`500000`), `LINQ_ONRAMP_MAX_NGN` (`5000000`), `NAIRA_MOCK` (`false`), `MOCK` (`false`), `BILLS_PROVIDER` (unset; computed: `mock` in development, else `linq` when `LINQ_ENABLED=1` and `LINQ_API_KEY` is set, else `none`) | Linq has no sandbox; live Linq calls move real money. Mock mode is for development only (`NAIRA_MOCK`/`MOCK`, and `BILLS_PROVIDER=mock` is refused in production). |
| Sui (passkey Sui address, sponsored gas) | Yes when configured (default network is testnet) | Yes when configured | `SUI_NETWORK` (`testnet`), `SUI_RPC_URL` (unset), `SUI_SPONSOR_SECRET` (unset), `SUI_FEE_COLLECTOR` (unset) | Sui features require `SUI_SPONSOR_SECRET`. The default Sui network is testnet. |
| GNOT to and from Solana (Gno's official bridge) | No: the bridge has no testnet | Yes when enabled, each way only while the bridge allows it | `GNO_BRIDGE_ENABLED` (`false`), `GNO_RPC_URL` (`https://rpc.gno.land:443`) | Out: the phone signs with the passkey-derived Gno key and reads the bridge's pause flag, fee and limits from Gno right before signing. In: the server builds the bridge's own Solana transfer, simulates it, and the person's Solana wallet signs and pays for it. `backend/src/service/gno-bridge.service.ts` follows both on both chains. Local test: `frontend/e2e/gno-bridge.e2e.ts`. |
| GNOT to USDC on Solana (the bridge, then Jupiter) | No | Quotes always; swaps when enabled, the bridge takes sends and an exchange trades GNOT | `GNO_SWAP_ENABLED` (`false`, also needs `GNO_BRIDGE_ENABLED`), `JUPITER_SWAP_URL` (`https://lite-api.jup.ag/swap/v1`) | The Gno key signs the bridge send, then the person's Solana wallet signs the swap. The server tries that swap on Solana first and refuses one that does not match its quote. Checked 2026-12-18: the bridge had paused sends, and no exchange traded GNOT (`8wNfCVebn4rB5WDLQNnzpnSiY9v9FrG14rLXzETMAxn3`). `backend/src/service/cross-chain-*.service.ts`, `solana-swap.service.ts`, `transaction-status.service.ts`. |
| Buying and selling GNOT with Klyro | No, unless `GNO_RPC_URL` is set to a test node | Yes when the key is set and funded | `GNO_DESK_KEY` (none), `GNO_DESK_SPREAD_BPS` (`200`), `GNO_DESK_MAX_USDC` (`50`), `GNO_DESK_BUDGET_USDC` (`0`: no selling to Klyro) | Trades Klyro's own GNOT against USDC in the paymaster, at CoinGecko's price and a spread. **Klyro carries the price risk.** The key is a Gno account of its own, never the gas station's. The most it can lose is the GNOT it holds plus the budget. Orders that stick are logged and shown in admin under GNOT orders. `backend/src/service/gno-desk.service.ts`. |
| Starknet (passkey Starknet account) | Yes when configured (default network is sepolia) | Yes when configured | `STARKNET_ENABLED` (`false`), `STARKNET_NETWORK` (`sepolia`), `STARKNET_RPC_URL` (unset), `STARKNET_FACTORY` (unset), `STARKNET_ACCOUNT_CLASS` (unset), `STARKNET_RELAYER_ADDRESS` (unset), `STARKNET_RELAYER_KEY` (unset), `STARKNET_USDC` (unset), `STARKNET_SPONSORED_PER_DAY` (`0`), `STARKNET_SETTINGS_PER_DAY` (`20`), `STARKNET_MAX_FEE_FRI` (`20000000000000000000`), `STARKNET_RELAYER_MIN_STRK` (`50`), `STARKNET_SWAP_API` (unset), `STARKNET_SWAP_EXCHANGE` (unset), `STARKNET_SWAP_FEE_BPS` (`20`) | Starknet is off until `STARKNET_ENABLED=true` and the factory/class/relayer values are set. |
| Recovery code (Base, Monad, Bitcoin, Gno) | Yes | Yes | None | The code is made on the device and never sent. On Base and Monad its address becomes an owner of the wallet, for a fee the person pays there. `npx tsx scripts/evm-recovery-check.ts` (in `backend/`) checks it against the live contracts without sending anything. |
| Email recovery (Stellar account) | Yes when configured | Yes when configured | `STELLAR_EMAIL_GUARDIAN_SECRET` (unset: off), and an `EMAIL_PROVIDER` | A separate Stellar account, funded with a few XLM for its fees, that a person can add as a guardian. **Never change or lose this key once people use it:** their wallets name its address, and they would each have to turn email recovery off and on again. Too many tries block an IP from email recovery for 24 hours. |
| Klyro ID (`name@klyro`) | Yes, when Stellar is configured | Yes, when Stellar is configured | `ID_PRICE_3_USDC` (`25`), `ID_PRICE_4_USDC` (`10`), `ID_PRICE_WORD_USDC` (`15`), `USERNAME_YEARLY_USDC` (`0.99`) | No on/off flag. The three prices are for a year of a new premium ID. `USERNAME_YEARLY_USDC` is only what premium names bought before 2026-12-22 renew at. See [KLYRO_ID.md](KLYRO_ID.md). |

## Fund a testnet account with USDC and send a payment

These steps use Stellar testnet. Do not use real mainnet keys or secrets.

1. Set up and run Klyro locally:
   ```bash
   npm install
   cp backend/.env.example backend/.env
   createdb klyro_dev && createdb klyro_test
   npm run migrate -w backend
   npm run server
   npm run dev
   ```
   The backend runs on `http://127.0.0.1:8787` and the frontend on `http://localhost:5180`.
2. In `backend/.env`, keep `STELLAR_NETWORK=testnet`. Set `STELLAR_FACTORY_ID` to the testnet factory (`CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ`) and set `STELLAR_PAYMASTER_SECRET` to a Stellar testnet secret key (S...) you control.
3. Fund the paymaster account with testnet XLM so it can pay fees and account rent. Get the paymaster public key from that secret and fund it with Friendbot: `https://friendbot.stellar.org/?addr=<PAYMASTER_PUBLIC_G_ADDRESS>` (or open it in a browser).
4. Start the backend and frontend, then open `http://localhost:5180`, create a wallet, and sign in with a passkey. Klyro gives the wallet a Stellar smart-account address.
5. In the app, open Receive / Add money and choose the Stellar option. Copy the Stellar deposit address and the memo (or the muxed M address shown there). The deposit must include the memo so Klyro can credit your wallet.
6. Get testnet USDC from Circle's faucet: open https://faucet.circle.com, select "Stellar Testnet", paste the deposit address, and request USDC. For testnet XLM (if you need it), use Friendbot: https://friendbot.stellar.org.
7. Wait for the deposit to be forwarded to your wallet. It appears in your balance and in the "Money in" / history view (the worker forwards matched deposits to the wallet).
8. Send a testnet payment: open Pay/Send, enter a recipient Stellar address (a G... address) and an amount of USDC, review the action, and confirm with your passkey. The backend prepares and simulates the transaction, then submits it after your passkey signs.

If a bridge or CCTP action is missing, check the matching flag in the table above and confirm the required keys are set.

## Related docs

- [STELLAR.md](STELLAR.md) - Stellar feature details and test commands
- [DEPLOYMENT.md](DEPLOYMENT.md) - deployment and operations
- [README.md](../README.md) - project overview
