# Klyro: guide for AI coding agents

Read this first, then open [docs/CODE_MAP.md](docs/CODE_MAP.md): one line per source file, and every API route with the method that serves it. Search the map before searching the code.

## What Klyro is

Klyro makes it easier to manage digital money, send payments, and move between crypto and traditional finance. It is **live on Stellar mainnet with real money**. In copy, previews and videos, lead with what people do with their money, never with passkeys, "seedless", "wallet" or "multichain": those are how it works, not what it is. The headline is "Get paid in any coin. Spend it in naira." It is self-custodial; people sign in with a passkey (no seed phrase). Each account is a Soroban smart contract holding USDC and XLM. People can send, receive, swap, buy USDC with naira, cash out to a Nigerian bank, pay bills, and send to other chains. **Klyro Connect** is the API that lets other apps use Klyro accounts and naira payments.

- App: https://klyro.usestakesync.xyz. API: https://api.klyro.usestakesync.xyz. Admin is a separate app.
- Not audited. Never write that it is.
- `service/assistant/memory.ts` describes the product in plain words. The in-app helper reads it, so it must stay true.

## Two generations of code

Klyro began on Solana, then moved to Stellar. Both are in the repo, and mixing them up is the easiest mistake to make.

| | Current: Stellar | Original: Solana |
|---|---|---|
| Runs in production | Yes | No network configured; routes still exist |
| Contract | `contracts/stellar/` | `contracts/programs/klyro` (devnet) |
| Backend | `service/stellar/`, routes `/v1/stellar/*` | `service/relayer`, `service/recovery`, `service/activity`, `gateway/solana`; routes `/v1/accounts`, `/v1/auth`, `/v1/relay`, `/v1/recovery`, `/v1/activity` |
| Sign-in guard | `StellarAuthGuard` | `NetworkGuard` + `SessionGuard` |
| Frontend | `lib/stellar.ts`, `components/StellarReview.tsx` | `lib/solana.ts`, `lib/plan.ts`, `components/Approval.tsx` |
| SDK | `connect.ts`, `connect-server.ts` | `klyro.ts`, `client.ts`, `prepare.ts` |

New work goes on the Stellar side unless asked otherwise. `/v1/market/solana` and `/app/solana` are current: they only read Solana tokens.

## Layout

| Folder | What it is |
|---|---|
| `frontend/` | Wallet and public site. React 19, Vite, Tailwind 4. Routes are in `src/main.tsx`; wallet pages in `src/pages/app/` |
| `backend/` | API and workers in one process. NestJS on Express, Postgres, Redis |
| `admin/` | Staff console, React |
| `sdk/` | `@klyro/sdk`, used by the frontend and backend too. Build it first. Not on npm |
| `sdks/` | The Connect API for Python, Java, Go, PHP, Ruby and .NET. Methods are generated: edit the table in `sdks/generate.py`. [PUBLISHING.md](sdks/PUBLISHING.md) |
| `contracts/` | `stellar/` (Rust, Soroban), `starknet/` (Cairo), `evm/` (Solidity), `programs/` (Solana); `sui/` (Move) and `gno/` are written and tested but not deployed or used |
| `deploy/` | Canary deploys |
| `docs/` | [docs/README.md](docs/README.md) says which documents are current and which are history |

## How a request travels

`middleware` → `guards` → `controller/*.controller.ts` (routes only) → `service/*.service.ts` (what a route does) → `service/<area>/*.ts` (the rules) → `gateway/` (chains and providers) or `data/` (Postgres, Redis).

- `Ctx` carries `cfg`, `db`, `redis`, `log`, `fetch` and the rest. It is passed as the first argument; there are no globals. Use `ctx.fetch` for providers so tests can replace it. It is `ctx.cfg`, not `ctx.config`.
- Settings are declared and validated in `configuration/config.ts`, and only read through `ctx.cfg`.
- `app.module.ts` lists controllers in match order. Legacy wildcards stay last.
- Background loops (orders, refunds, deposits, webhooks, automations) are in `service/workers.ts`. Some of them move money.

**A Stellar payment:** the browser sends a structured action to `POST /v1/stellar/prepare`. The server builds the single matching contract call (`service/stellar/actions.ts`), simulates it, checks risks (`risk.ts`), and returns a summary and a 32-byte payload. The passkey signs the payload. `POST /v1/stellar/submit` checks the signature and origin, and the paymaster pays the fee. The contract checks everything again. The server can refuse a payment but cannot change or forge one.

**Live balances:** while the app is on screen it holds one connection, `GET /v1/stellar/accounts/:address/live` (server-sent events), and re-reads a balance when told that chain changed. `service/live/feeds.ts` listens to Stellar, Sui, Base, Monad and Solana only for the wallets connected; `lib/live.ts` is the app's side. Polling is the backup.

## Chains

| Chain | Accounts | Code |
|---|---|---|
| Stellar | Smart account with limits, allowlist, lock, recovery, sessions | `service/stellar/` |
| Sui | Address from the same passkey, sponsored gas. No limits | `service/sui/`, `gateway/sui.ts` |
| Base, Monad, Injective, other EVM | Coinbase Smart Wallet owned by the passkeys. No limits or lock; recovered only with the recovery code | `service/evm-wallet.service.ts`, `gateway/evm-wallet.ts` |
| Starknet | Smart account; off in production | `service/starknet/` |
| Bitcoin, Gno.land | Key derived in the browser from the passkey's PRF secret (`prfSecret` in `lib/btc.ts`). Only devices with PRF. These and Solana make themselves: the sign-in prompt also returns the secrets, and an address is registered once two sign-ins agree | `lib/btc.ts`, `lib/gno*.ts`, `lib/autoAsk.ts`, `lib/autoWallets.ts` |
| Solana (SOL, USDC, USDT) | Key derived in the browser from the Bitcoin key, so the same recovery covers it. The person pays the fee in SOL; Klyro fronts nothing. Off unless `SOL_WALLETS_ENABLED` | `lib/sol.ts`, `lib/solTx.ts`, `service/sol-wallet.service.ts`, `gateway/solana-wallet.ts` |
| Others | Balances of watched addresses only | `gateway/chains.ts` |

Between chains: NEAR Intents (`service/stellar/bridge.ts` out, `bridge-in.ts` in) and Circle CCTP (`service/cctp/`). Swaps of USDC into an EVM network's own coin go by Circle to Klyro's relayer there, which swaps through KyberSwap and pays the person's address, with one approval (`service/cctp/swap.ts`, `gateway/kyber.ts`, `components/CircleSwap.tsx`). Injective uses LI.FI instead (`gateway/lifi.ts`); naira purchases reach it by the same road (`service/stellar/buy-injective.ts`), and INJ comes in through an address Klyro derives for each account (`service/cctp/injective-in.ts`). If it can't be done, the USDC goes back over Circle and everything paid, fee included, is refunded on Stellar. A naira purchase whose Injective route is down is tried again for about four minutes, then delivered as USDC on Stellar. Klyro's burns on Stellar go one at a time and try a refused dry run again, since a node can be a ledger behind the approval (`burnFromStellar` in `service/cctp/cctp.ts`). Gno uses only its own bridge to and from Solana (`gateway/gno-bridge.ts` out, `gno-bridge-in.ts` in), off unless `GNO_BRIDGE_ENABLED`. Its guardians can pause each direction. Bridged GNOT had no market on Solana as of 2026-12-17, so Klyro buys and sells GNOT from its own stock (`service/gno-desk.service.ts`), off unless `GNO_DESK_KEY`. GNOT to USDC on Solana (`cross-chain-*.service.ts`, `solana-swap.service.ts`) is off unless `GNO_SWAP_ENABLED`, and refuses while the bridge is paused or nothing trades GNOT.

**Cash out any coin:** a cash-out, in the app or by `POST /v1/connect/naira/payouts` with `from`, can start from any coin NEAR Intents takes in. The coin becomes USDC at the paymaster, the naira is priced then, and Linq pays the bank (`service/stellar/cashout-any.ts`; `cashout_orders.bridge_in_id` ties the two orders, status `converting`). A failed swap returns the coin; after it, the USDC goes to the Klyro account or the app's settlement address. INJ has no such route: it is swapped to USDC first.

**Compliance:** names on naira orders are checked against the UN and Nigerian sanctions lists, and orders are watched for unusual patterns (`service/aml/`, off outside production unless `SANCTIONS_SCREENING`). A close match refuses new naira orders until staff clear it; nothing there may freeze or move money already held. Never show a person, an app or a role without the `aml` permission why an order was refused. Closing an account seals the identity record for five years (`service/aml/closed.ts`).

**Klyro ID** (`name@klyro`): names in `service/ids/names.ts`, who holds one in `service/ids/registry.ts`, the address it stands for on each network in `service/ids/networks.ts`. Its public payment page, `/pay/<name>`, works from any wallet (`service/pay-link.service.ts`). See [docs/KLYRO_ID.md](docs/KLYRO_ID.md).

**Transfers for Connect apps:** `/v1/connect/transfers` (`service/connect/transfers.ts`) sends one coin on its own network, such as MON to MON, on 12 networks. It returns an unsigned transaction for the sender's own wallet, stores nothing and spends nothing. Its status route says who a transaction paid, counting only the coins listed in that file. Its nodes must answer for old and unknown hashes, or "not seen" can't be told from "down". `/v1/connect/receives` (`receives.ts`) builds on it: an app asks to be paid in a listed coin at its own address, names the hash, and hears `receive.paid` once it is final. One payment settles one request (a unique index).

**For developers and AI agents:** `/v1/bridge` (`service/usdc-bridge/`) moves USDC between chains from any wallet, by Circle CCTP and, where Circle has no USDC, NEAR Intents. It returns unsigned transactions, stores nothing and spends nothing. `POST /mcp` (`service/mcp/`) offers it and a few lookups to AI agents; no tool there may ever sign or send. Parts are adapted from Xebra under Apache-2.0: keep the notices.

What is switched on changes. Ask the server, not a document: `/health`, `/v1/chains`, `/v1/stellar/config`, `/v1/stellar/bridge/options`, `/v1/evm/wallet/config`.

## Rules for money

1. Amounts are integers in base units (`bigint`, or decimal strings in JSON). Never floats. USDC has 7 decimals on Stellar and 6 on EVM and Sui.
2. A timeout after sending is **unknown**, not failed. Check the chain before retrying or refunding. Save the hash before broadcasting (`service/stellar/payouts.ts`).
3. Every order has an idempotency key or a unique constraint, and one incoming payment settles one order.
4. Call `assertChainEnabled` (kill switch) and `assertNotLocked` before preparing or submitting on a chain.
5. Show the fee and what will change before the passkey prompt. Never sign something the screen did not show.
6. Secrets stay on the server. Never log keys, NINs, codes or tokens, and never store a NIN.
7. Everything a person can create (bill, request, schedule, link, order) needs a way to cancel it.
8. The ledger, audit and payment event tables are append-only.

## Conventions

- TypeScript, no semicolons, single quotes, 2 spaces. Follow the file you are in.
- Every source file starts with a `/** */` comment saying what it is for. The code map is built from it.
- Errors: throw `bad`, `unauthorized`, `notFound`, `unavailable` or `ApiError` from `exception/errors.ts`. Clients receive `{ error, code }`. Never rename a `code`.
- Validate input with zod through `@BodyReader()`, `@QueryReader()` or `@ZQuery()`.
- Logging is pino: object first, `ctx.log.info({ id }, 'message')`.
- Frontend: reuse `components/ui.tsx`, `TokenLogo`, `Modal` and `Toast`. Show a logo wherever a token or network is named. Device state is `useStore` / `setState` in `lib/store.ts`.
- The frontend calls the Klyro API, not providers. Exceptions: `lib/gno*.ts` (Gno RPC and indexer) and the Solana RPC in `lib/solana.ts`.
- Words on screen are plain and short: say what happened and what to do next.
- Commits follow Conventional Commits, without AI attribution lines.

## Recipes

**Add an API route:** method in the service, route in the controller with its guards and a `RateLimit`, test in `backend/test`, then `npm run map`. A new controller or service is also added to `app.module.ts`.

**Change the database:** add `backend/migrations/NNN_name.sql` with the next number. Only add things: the old release is still serving while it runs, and CI refuses drops, renames and `set not null`. Never edit a migration that has shipped.

**Add a page:** file in `frontend/src/pages/app/`, route in `src/main.tsx`, entry in `pages/app/nav.ts` if it belongs in the menu.

**Add or change a chain:** adapter in `chains/adapters.ts`, gateway code, `TokenLogo`, and `service/assistant/memory.ts` (a test checks this).

**Change the Connect API:** also update `sdk/src/connect-server.ts`, `sdks/generate.py` (then run it), `frontend/public/llms.txt` (then copy it to `llm.txt`), `lib/changelog.ts`, and `docs/CONNECT_NAIRA.md` when naira is involved. Amount and fee changes need 30 days' notice.

**Add a setting:** `configuration/config.ts`, `backend/.env.example`, and `docs/NETWORKS.md` if it switches a feature on. New features that spend Klyro's money are off until configured.

## Commands

```bash
npm install
npm run server                    # API on http://127.0.0.1:8787 (needs Postgres, Redis, backend/.env)
npm run dev                       # app on http://localhost:5180
npm run migrate -w backend
npm run build -w sdk              # first, after any SDK change
npm run typecheck -w backend
npm run build -w frontend         # also typechecks
npm run lint
npm run map                       # rebuild docs/CODE_MAP.md
```

Tests:

```bash
npm test                                                            # SDK
npm run test:stellar -w backend                                     # Stellar suite; e2e.test.ts uses testnet
cd backend && npx vitest run -c vitest.stellar.config.ts test/stellar/<name>.test.ts
npm test -w backend                                                 # everything; also needs a local Solana validator
```

Heavy ones can run on GitHub instead: push a branch called `ci/<anything>` and the `tests`, `ci` (Solana validator) and `sdks` workflows run on it without deploying.

Set `TEST_DATABASE_URL` if Postgres is not on the default local address.

## Before you finish

Run typecheck, build and lint for what you touched, plus the tests of that area. Run `npm run map` if files or routes changed. Say plainly what you did not test.

**Pushing to `main` deploys to production**: safety checks, images, migrations, then the server. Workers start with the new code, so name any effect on money. Keep `backend/dump.rdb` and `contracts/starknet/.snfoundry_cache` out of commits.

## Known gaps

- `/v1/openapi.json` covers the original routes, not `/v1/stellar` or `/v1/connect`. Use the code map for routes and `llms.txt` for Connect.
- EVM and Sui sends have no contract-enforced limits.
- Backup passkeys (`components/DeviceNetworks.tsx`): Stellar takes them at once; EVM owners are synced per network (`/v1/evm/wallet/devices/prepare`); Bitcoin and Gno keys are sealed to the other passkey's PRF secret (`lib/backupPasskey.ts`, `service/passkey-vault.service.ts`) and cannot be taken back from a device; Sui keeps its address through address aliases (`service/sui/keep.ts`), off unless `SUI_KEEP_ADDRESS`, and until then its address changes with the devices.
- Guardians and email recovery (`service/stellar/email-recovery.ts`, off unless `STELLAR_EMAIL_GUARDIAN_SECRET`) move only the Stellar account. Base, Monad, Bitcoin and Gno need the recovery code (`service/recovery-code.service.ts`, `frontend/src/lib/recoveryKey.ts`). Kept whole, it works at once for anyone who holds it. Kept in two halves (the default), the person has one and Klyro the other, and Klyro's goes only to a passkey the Stellar contract accepts now, so that contract's wait covers these networks too. On Sui the code is an address alias (`service/sui/code.ts`), off unless `SUI_KEEP_ADDRESS`.
- The Solana pieces of the docs say "not deployed". That is about the original program, not the product.
