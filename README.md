<p align="center">
  <img src="frontend/public/logo/logo-icon-256.png" alt="Klyro" width="96" height="96">
</p>

<h1 align="center">Klyro</h1>

<p align="center">
  <a href="https://klyro.usestakesync.xyz">App</a> ·
  <a href="docs/">Docs</a> ·
  <a href="docs/API_CONTRACT.md">API</a> ·
  <a href="sdk/">SDK</a> ·
  <a href="docs/STELLAR.md">Stellar</a>
</p>

**A passkey smart wallet on Stellar Soroban.** No seed phrase and no gas token: sign in with Face ID,
a fingerprint or a security key, and Klyro pays the fees for account creation, cash-outs, bridges and
3 transactions a day. Past that, fees are paid in USDC.

**Move native USDC off Stellar** to Ethereum, Base, Arbitrum, OP Mainnet, Polygon, Avalanche,
Unichain, Linea and Sonic over Circle's CCTP. That means one asset, no wrapped token and no pool.
Other chains, Solana, Sui and Aptos among them, are reached through NEAR Intents.

For developers: a [`/v1` API](docs/API_CONTRACT.md) with an OpenAPI spec at `GET /v1/openapi.json`,
[`@klyro/sdk`](sdk/), signed webhooks, app keys with their own sponsor caps, and
[`llms.txt`](frontend/public/llms.txt) for assistants.

The account is a Soroban contract (`contracts/stellar/`), and it enforces its own rules: daily and
per-transfer limits, an address allowlist, an emergency lock, session keys, batching and guardian
recovery with a timelock. The server builds, simulates and explains every action. Then the passkey
signs it, and the contract checks the signature and the rules again. The server can relay and pay
fees, but it cannot change what the user signed.

## Status

| | |
|---|---|
| Account factory | **Live on Stellar mainnet**: `CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q` |
| Account factory (testnet) | `CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ` |
| CCTP (Stellar ↔ EVM) | Stellar's TokenMessengerMinter and CctpForwarder, domain 27 ([`backend/src/service/cctp/`](backend/src/service/cctp/)) |
| Other chains | Starknet and Sui accounts from the same passkey; Solana program on devnet; EVM watch-only |
| Audit | **Not audited.** See [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) |

What works, what doesn't and why is in [`docs/STELLAR.md`](docs/STELLAR.md) and
[`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md).

## How a payment works

```mermaid
flowchart LR
  subgraph browser["Browser"]
    direction TB
    user["User picks an action"]
    passkey["Passkey signs<br/>the 32-byte payload"]
  end
  subgraph backend["Klyro backend"]
    direction TB
    prepare["/v1/stellar/prepare<br/>build + simulate + risk checks"]
    submit["/v1/stellar/submit<br/>checks WebAuthn origin"]
  end
  subgraph stellar["Stellar"]
    direction TB
    account["klyro-account contract<br/>checks signature, limits, allowlist"]
  end
  user --> prepare
  prepare -- "summary, balance changes, risks" --> passkey
  passkey --> submit
  submit -- "paymaster-paid tx" --> account
  account -. "CCTP burn" .-> evm["Circle attests,<br/>USDC minted on the EVM chain"]
```

The browser only talks to the Klyro backend. It never calls price APIs, other chains' RPCs or the
contract directly. Two properties hold:

- **A blocked action is never offered for signing.** The server maps each action to the only
  invocation it can be, simulates it and checks it against the account's rules first.
- **The contract has the final say.** Limits, the allowlist, the lock and session-key bounds are
  enforced on-chain for every signer, whatever the server does.

## Bridging

Stellar to the EVM chains goes over CCTP V2. The paymaster approves the TokenMessengerMinter and calls
`deposit_for_burn`. Once Circle attests, USDC is minted on the destination. Coming back, the burn
names Circle's CctpForwarder on Stellar as the recipient, and its hook names the Klyro account, so
`mint_and_forward` mints and credits the account in one call. CCTP carries 6-decimal units and
Stellar USDC has 7, so a burn takes whole 6-decimal units only.

Other destinations use NEAR Intents 1Click. The account pays a muxed `M…` address, because Soroban
transactions can't carry a memo. A worker follows the order, and a failed bridge is refunded. 1Click
is mainnet only, so this route is off on testnet.

## Repo layout

```
frontend/    web app (React 19, Vite, Tailwind 4): landing page, developer docs, wallet under /app
backend/     Klyro server (NestJS, Postgres, Redis): sessions, relayer, paymaster, recovery,
             bridges, CCTP, webhooks, app keys. Holds every secret the browser must never see
admin/       admin console: chain kill switches, sponsors, users
sdk/         @klyro/sdk: signed-message protocol, passkey helpers, KlyroClient, verifiers
contracts/   stellar/ (Soroban account + factory), starknet/, programs/ (Solana), evm/
docs/        design, decisions, security review, evidence
```

## Getting started

Requirements: Node.js 22+, Postgres 16, Redis 7+, and Rust with the Stellar CLI to build the contracts.

```bash
npm install
cp backend/.env.example backend/.env
createdb klyro_dev && createdb klyro_test
npm run migrate -w backend
npm run server                 # backend on http://127.0.0.1:8787
npm run dev                    # frontend on http://localhost:5180
```

The frontend proxies `/api` to the backend. Without the backend it still runs, and the features that
need it show a notice and stay off.

### Commands

| | |
|---|---|
| `npm run dev` | Build the SDK, start the frontend with hot reload |
| `npm run server` | Build the SDK, start the backend with reload on change |
| `npm run admin` | Start the admin console |
| `npm run build` | Build frontend and admin, typecheck the backend |
| `npm test` | SDK unit tests |
| `npm test -w backend` / `npm run test:stellar -w backend` | Backend tests / Stellar tests (need Postgres and Redis) |
| `npm run lint` | oxlint over frontend and admin |

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Account | Soroban contract (Rust) | Passkey (secp256r1) checks and policy enforced on-chain |
| Cross-chain | Circle CCTP V2, NEAR Intents | Native USDC where CCTP reaches; intents for the rest |
| Backend | NestJS, Postgres, Redis | Relayer, paymaster, workers and the API in one service |
| Frontend | React 19, Vite, Tailwind 4 | Fast builds, WebAuthn in the browser |
| SDK | TypeScript | One protocol shared by browser, server and third-party apps |

## Docs

| | |
|---|---|
| [`STELLAR.md`](docs/STELLAR.md) | Klyro on Stellar: features, state, fees |
| [`API_CONTRACT.md`](docs/API_CONTRACT.md) | Every `/v1` route, error codes and the signed-message format |
| [`ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Components, data flow and storage |
| [`MULTICHAIN_PLAN.md`](docs/MULTICHAIN_PLAN.md) | How a chain becomes an adapter |
| [`SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) | Findings, fixes and trust assumptions |
| [`DECISIONS.md`](docs/DECISIONS.md) | Design decisions and why |
| [`DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Deployment, KMS and secret rotation |

## Contributing

Issues and pull requests are welcome. Start with [`CONTRIBUTING.md`](CONTRIBUTING.md). Report
vulnerabilities privately, as [`SECURITY.md`](SECURITY.md) describes.

## License

[MIT](./LICENSE).
