<p align="center">
  <img src="frontend/public/logo/logo-icon-256.png" alt="Klyro" width="96" height="96">
</p>

<h1 align="center">Klyro</h1>

<p align="center">
  <a href="https://klyro.usestakesync.xyz">App</a> ·
  <a href="docs/">Docs</a> ·
  <a href="docs/NETWORKS.md">Testnet / mainnet</a> ·
  <a href="docs/API_CONTRACT.md">API</a> ·
  <a href="sdk/">SDK</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

**A passkey wallet on Stellar that sends dollars to other chains.** You sign in with Face ID, a
fingerprint or a security key. Your account is a Soroban smart contract. Your USDC can leave Stellar
as native USDC on Ethereum, Base, Arbitrum and six more EVM chains over Circle's CCTP. It can also
reach Solana, Sui, Aptos and others through NEAR Intents.

There is no seed phrase to write down, and you never hold XLM for gas. Klyro sponsors account
creation, bridges and cash-outs. For a send, the network fee is a small amount taken in USDC in the same
transaction.

## Why Klyro

Most passkey (fingerprint or face) wallets on Stellar stop at Stellar. Klyro uses Stellar as home base and treats other
chains as places your dollars can go:

- **Native USDC, not wrapped.** Leaving Stellar for an EVM chain is a CCTP burn on Stellar and a mint
  on the destination, so no wrapped token is involved and no liquidity pool can be drained.
- **The contract has the final say.** Daily and per-transfer limits, an address allowlist, an
  emergency lock, session keys and guardian recovery are all enforced by the Soroban account. The
  server can't skip them.
- **You see what you sign.** The server builds and simulates every action and explains it in plain
  words, including balance changes and risk checks. Your fingerprint or face (the passkey) then signs a 32-byte payload, and
  the contract checks it again. The server can pay fees, but it can't change what you signed.
- **One fingerprint or face, more chains.** The same passkey also derives accounts on Starknet and Sui.
- **Built for other apps too.** It has a `/v1` API with OpenAPI, [`@klyro/sdk`](sdk/), signed
  webhooks, app keys with their own sponsor caps, and [`llms.txt`](frontend/public/llms.txt).

## Who it is for

People who earn or hold dollars and spend in naira, and want a wallet as easy as a banking app:
no 12 words to guard, and no second coin to buy before they can pay.

## Built during Stellar Hacks: Full Orbit (from 14 December 2026)

- **Stuck payments:** explicit payment states, payouts healed by checking the chain, no refund after a
  send whose outcome is unknown, and unpaid bills that expire.
- **Cancel:** bills, requests, cash-outs, splits and automations can be cancelled before money moves.
- **One send screen:** pay a Sui or Starknet address from your Stellar USDC, and send BTC from Send.
- **Review and PIN:** clearer wording on the review, and a new wallet PIN entry.
- **Rates:** naira prices and alerts for every supported coin (alerts are checked while the app is open).

The passkey account and factory, its limits, allowlist, lock, session keys and recovery, the CCTP and
NEAR Intents routes, and the SDK were built before the hackathon.

## Status

Klyro is honest about where it stands. **It is not audited.** Read
[`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) before you trust it with money.

| | |
|---|---|
| Account factory, Stellar mainnet | `CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q` |
| Account factory, Stellar testnet | `CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ` |
| Live app | https://klyro.usestakesync.xyz |
| Passkey accounts, review, limits, allowlist, lock, session keys, recovery | Working, enforced on-chain |
| CCTP, Stellar ↔ EVM | Built ([`backend/src/service/cctp/`](backend/src/service/cctp/)); off unless `CCTP_ENABLED=1` |
| NEAR Intents bridge | Built and tested against a stand-in on testnet; mainnet only, off unless `STELLAR_BRIDGE_ENABLED=1`; on in the live app, where small sends have reached Base and Monad |
| Starknet, Sui | Accounts from the same passkey; Starknet factory on Sepolia (`0x46857072f61ee67d6143903f5e5dddd6f13e7c52f7b4972f284036860e36e3c`), not yet used by the app |
| Wallets on Base and Monad | Switched on; **no limits or recovery yet** (contract written, not deployed), and sends not yet tried on chain |
| Bitcoin, Gno.land | Keys made in the browser from the passkey, on devices that support it. Balance, receive and send |
| Solana | Program on devnet (`FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b`) |

The details are in [`docs/STELLAR.md`](docs/STELLAR.md),
[`docs/NETWORKS.md`](docs/NETWORKS.md) (testnet/mainnet flags and funding), and
[`docs/README.md`](docs/README.md), which says which documents are current.

## How a payment works

```mermaid
flowchart LR
  subgraph browser["Browser"]
    direction TB
    pick["You pick an action"]
    sign["Passkey signs<br/>the 32-byte payload"]
  end
  subgraph server["Klyro backend"]
    direction TB
    prepare["prepare<br/>build · simulate · risk checks"]
    submit["submit<br/>check WebAuthn origin · pay fee"]
  end
  subgraph stellar["Stellar"]
    account["Klyro account contract<br/>signature · limits · allowlist · lock"]
  end
  pick --> prepare
  prepare -- "what changes, in plain words" --> sign
  sign --> submit
  submit --> account
  account -. "CCTP burn" .-> evm["Circle attests<br/>USDC minted on the EVM chain"]
```

For payments on Stellar, the browser only talks to the Klyro backend, never to RPCs, price feeds or bridges
directly. (The Gno.land wallet is the exception: it signs in the browser and talks to Gno itself.) A
blocked action is never offered for signing. Even if the server misbehaves, the contract still
refuses anything outside your rules.

## Where your USDC can go

| Route | Chains | How |
|---|---|---|
| Circle CCTP V2 | Ethereum, Base, Arbitrum, OP Mainnet, Polygon, Avalanche, Unichain, Linea, Sonic | Burn on Stellar, mint on the destination. Coming back, Circle's CctpForwarder mints and credits the Klyro account in one call. |
| NEAR Intents 1Click | Solana, Sui, Aptos, Starknet, Bitcoin, TON, Tron, BNB Chain, Monad and the EVM chains above | The account pays a muxed `M…` deposit address, because Soroban transactions can't carry a memo. A worker tracks the order, and failed bridges are refunded. |

CCTP uses 6-decimal units and Stellar USDC has 7, so a burn moves whole 6-decimal units only.

## Solana tokens

A read-only screen at `/solana` (and `/app/solana`) showing every token a Solana address holds, long-tail ones included, with value in naira and dollars, 24-hour change and a 30-day price chart. Added for CoinGecko's Long Tail hackathon.

**Solana:** balances are read from Solana mainnet (`getBalance` and `getTokenAccountsByOwner`, both token programs). A browser wallet can share its address; nothing is signed.

**CoinGecko API** (Pro):

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/tokens/multi/{mints}?include=top_pools` | Price, name, image, pooled liquidity |
| `/simple/price` | 24-hour change of listed coins |
| `/onchain/networks/solana/pools/{pool}/ohlcv/day` | History of unlisted tokens |
| `/coins/{id}/market_chart` | History of listed coins |

**Can I really cash this out?** Open any token for the likely proceeds of selling your whole amount (from pooled liquidity, not price times quantity), in naira, with a verdict and warnings: honeypot, freeze or mint authority, thin or new markets, concentrated holders. Uses `/onchain/networks/solana/tokens/{mint}`, `.../pools` and `.../info`. Code: `backend/src/gateway/solana-sell-check.ts`.

Tokens with little pooled money are shown apart and left out of the total. Set `COINGECKO_API_KEY` on the server. Code: `backend/src/gateway/solana-portfolio.ts`, `frontend/src/pages/app/Solana.tsx`.

## Repo layout

```
frontend/    web app (React 19, Vite, Tailwind 4): landing page, developer docs, wallet under /app
backend/     server (NestJS, Postgres, Redis): sessions, relayer, paymaster, recovery, bridges,
             CCTP, webhooks, app keys. Holds every secret the browser must never see
admin/       admin console: per-chain kill switches, sponsors, users
sdk/         @klyro/sdk: signed-message protocol, passkey helpers, KlyroClient, verifiers
contracts/   stellar/ (Soroban account + factory), starknet/, programs/ (Solana), evm/
docs/        architecture, decisions, security review, test evidence
```

## How to run

The quickest way to try Klyro is the live app: https://klyro.usestakesync.xyz (it runs on mainnet, so use
small amounts). To run it yourself:

You need Node.js 22+, Postgres 16 and Redis 7+. To build the contracts you also need Rust and the
Stellar CLI.

```bash
npm install
cp backend/.env.example backend/.env
createdb klyro_dev && createdb klyro_test
npm run migrate -w backend
npm run server                 # backend on http://127.0.0.1:8787
npm run dev                    # frontend on http://localhost:5180
```

Use Stellar **testnet** while you develop. The frontend proxies `/api` to the backend. It still
runs without the backend, and the features that need the backend show a notice and stay off.

### Commands

| | |
|---|---|
| `npm run dev` | Build the SDK and start the frontend with hot reload |
| `npm run server` | Build the SDK and start the backend, reloading on change |
| `npm run admin` | Start the admin console |
| `npm run build` | Build frontend and admin, typecheck the backend |
| `npm run lint` | oxlint over frontend and admin |
| `npm run map` | Rebuild `docs/CODE_MAP.md` from the code |
| `npm test` | SDK unit tests |
| `npm test -w backend` | Backend tests (need Postgres and Redis) |
| `npm run test:stellar -w backend` | Stellar suite: accounts, CCTP, bridges, fees, identity |

## Contributing

Contributions are welcome.

1. Pick an issue labelled `good first issue` or `help wanted`.
2. Comment to claim it and wait to be assigned.
3. Work on testnet, add tests, and open a pull request that links the issue.

Setup, checks and commit style are in [`CONTRIBUTING.md`](CONTRIBUTING.md). Changes to
`contracts/`, the relayer, the paymaster or recovery get a closer review. Report vulnerabilities
privately, as [`SECURITY.md`](SECURITY.md) describes, and never in a public issue.

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Account | Soroban contract (Rust) | Verifies passkey (secp256r1) signatures and enforces policy on-chain |
| Cross-chain | Circle CCTP V2, NEAR Intents | Native USDC where CCTP reaches, intents for the rest |
| Backend | NestJS, Postgres, Redis | Relayer, paymaster, workers and API in one service |
| Frontend | React 19, Vite, Tailwind 4 | WebAuthn in the browser, fast builds |
| SDK | TypeScript | One protocol shared by the browser, the server and third-party apps |

## Docs

Using an AI coding tool? It should start with [`AGENTS.md`](AGENTS.md).

| | |
|---|---|
| [`CODE_MAP.md`](docs/CODE_MAP.md) | Every source file in one line, and every API route |
| [`STELLAR.md`](docs/STELLAR.md) | Klyro on Stellar: every feature, its state, and how fees work |
| [`API_CONTRACT.md`](docs/API_CONTRACT.md) | Conventions, error codes and the original Solana routes |
| [`ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Components, data flow and storage |
| [`MULTICHAIN_PLAN.md`](docs/MULTICHAIN_PLAN.md) | How a chain becomes an adapter |
| [`SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) | Findings, fixes and trust assumptions |
| [`DECISIONS.md`](docs/DECISIONS.md) | Design decisions and the reasons for them |
| [`DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Deployment, KMS and secret rotation |

## License

[MIT](./LICENSE).
