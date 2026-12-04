<p align="center">
  <img src="frontend/public/logo/logo-icon-256.png" alt="Klyro" width="112" height="112" />
</p>

<h1 align="center">Klyro</h1>

<p align="center">A passkey smart wallet for Stellar and Solana. No seed phrase, and no gas token needed: fees are free for 3 transactions a day, then paid in USDC.</p>

---

People sign in with Face ID, a fingerprint, a security key or a PIN-locked browser key. Every money action shows a readable review and is signed again with the passkey or PIN. The Klyro program on Solana checks that signature itself, so the server can relay and pay fees but cannot change what was signed. Guardians can recover a lost account after a timelock.

> **Status: program deployed on Solana devnet** at [`FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b`](https://explorer.solana.com/address/FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b?cluster=devnet). Passkey accounts, sponsored (gasless) payments, session keys, fee modes, guardian recovery, the email guardian, the assistant, the SDK and the web app are tested end to end against `solana-test-validator`, including a browser test with a virtual passkey. The backend is not hosted yet. Naira rails are disabled. Not audited: do not send real mainnet funds to a Klyro vault address. See [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md) and [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md).

## Stellar first

Klyro launches on **Stellar**. The passkey account is a Soroban contract (`contracts/stellar/`). Its factory is deployed on mainnet at `CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q` and on testnet at `CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ`. The contract is not audited, and the mainnet fee account is not funded for launch yet. It enforces spending limits, an address allowlist, an emergency lock, session keys, batching and guardian recovery itself. The account is created on Stellar at its first transaction, once it holds money, and Klyro pays for that. Klyro also pays the fees of 3 transactions a day, cash-outs and bridges; past that, the user pays in USDC. On top of it, the app has:

- a review of every action, built from the server's simulation, with risk checks;
- KYC tiers like Nigerian banks: NIN, then BVN, then address and ID;
- a Pay screen (scan, amount, passkey), payment links, receipts and recurring payments;
- a portfolio with net worth, P&L, spending insights and a watchlist;
- watch-only balances on other networks;
- a developer API with signed webhooks.

What works, what doesn't, and how to run it: [`docs/STELLAR.md`](docs/STELLAR.md).

## Program ID

| Network | Program ID | Explorer |
| --- | --- | --- |
| Devnet | `FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b` | [View on Solana Explorer](https://explorer.solana.com/address/FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b?cluster=devnet) |
| Mainnet | Not deployed | |

Upgrade authority on devnet: `9MgBxuW5htGtMkjep14R5DNBMULGePTC5ccxiML9Bucv`. The same ID is set in `contracts/programs/klyro/src/lib.rs` (`declare_id!`), `contracts/Anchor.toml`, `backend/.env.example` (`DEVNET_PROGRAM_ID`) and `frontend/.env.development` (`VITE_KLYRO_PROGRAM_ID`).

## How it fits together

```
browser (frontend/)  --passkey-signed KLYRO_V1 action-->  backend/  --transaction-->  Solana: Klyro program (contracts/)
        \________________ @klyro/sdk (sdk/) is shared by all three ________________/
```

1. The browser builds a `KLYRO_V1` message (account, recipient, amount, nonce, expiry, network) and signs it with the passkey.
2. The backend checks it, simulates it, adds the secp256r1 verification instruction, pays the fee from the paymaster and sends it.
3. The program rebuilds the message from the transaction and accepts it only if the passkey signed exactly that.

## Repository layout

| Folder | What it is |
| --- | --- |
| [`frontend/`](frontend/README.md) | The web app (React 19, Vite, Tailwind 4): landing page, developer docs and the wallet under `/app`. |
| [`backend/`](backend/README.md) | The Klyro server (NestJS, Postgres, Redis): sessions, account registry, relayer, paymaster, recovery, email, assistant, app keys. Holds every secret the browser must never see. |
| [`contracts/`](contracts/README.md) | The Klyro Solana program (Anchor 1.2): passkey smart accounts verified with the secp256r1 precompile, spending limits and guardian recovery. |
| [`sdk/`](sdk/README.md) | `@klyro/sdk`: the `KLYRO_V1` protocol, instruction builders, passkey helpers and `KlyroClient` for the backend API. |
| [`docs/`](docs/) | Design and evidence, listed below. |

The root is an npm workspace (`sdk`, `frontend`, `backend`), so one `npm install` sets up everything.

## Quick start

Requirements: Node.js 22+, Postgres 16, Redis 7+, the Solana CLI (Agave 3.x) and Anchor 1.2 / `cargo build-sbf`.

```sh
npm install
cp backend/.env.example backend/.env
createdb klyro_dev && createdb klyro_test
npm run localnet -w backend    # local validator + program + funded dev paymaster
npm run migrate -w backend
npm run server                 # backend on http://127.0.0.1:8787
npm run dev                    # frontend on http://localhost:5180
```

The frontend proxies `/api` to the backend. It also runs without the backend; features that need it show a notice and stay off.

The local stack uses its own ports so it can run beside other projects: validator RPC 8929 (websocket 8930, faucet 9929, gossip 8935), Redis 6391, API 8787, web 5180. The ledger lives in `backend/.localnet/`, and development keys in `backend/.keys/` (git-ignored).

## Tests and demo

```sh
npm test -w backend            # 110 tests: program, auth, relayer, paymaster, recovery, email, assistant, SDK client, naira fixtures, KMS adapter
npm test                       # SDK unit tests
npm run demo -w backend        # walkthrough A–K over the real API → docs/evidence/final-demo.json
npm run e2e -w frontend        # the real UI in Chromium with a virtual passkey → docs/evidence/browser-e2e.json
```

Backend tests need Postgres and Redis running; they start the local validator and deploy the program if needed. What each demo step shows is in [`docs/HACKATHON_DEMO.md`](docs/HACKATHON_DEMO.md), and the latest results in [`docs/TEST_RESULTS.md`](docs/TEST_RESULTS.md).

## Scripts (run from the root)

| Command | Does |
| --- | --- |
| `npm run dev` | Builds the SDK, then starts the frontend with hot reload. |
| `npm run server` | Builds the SDK, then starts the backend with reload on change. |
| `npm run build` | Builds the SDK and the frontend (into `frontend/dist/`), and typechecks the backend. |
| `npm test` | Tests the SDK. |
| `npm run lint` | Lints the frontend. |

Run a script in one package with `-w`, for example `npm run preview -w frontend`.

## Features

| Feature | State |
| --- | --- |
| Passkey or PIN-locked browser-key accounts, no seed phrase | Working. Browser keys are capped and cannot change signers, limits or guardians. |
| Sign in on a new device with a synced passkey | Working (tested with a copied virtual credential, not real cross-device sync). |
| Send SOL and USDC with no SOL for fees (sponsored) | Working; falls back to a signed fee from the vault when the sponsor budget runs out. |
| Daily and per-transfer limits | Working, enforced by the program. |
| Guardian recovery with a timelock, owner cancellation and email alerts | Working on-chain; the email guardian's key is held by the server (AWS KMS in production). |
| Activity, contacts sync, `.sol` names, Jupiter prices | Working. |
| Assistant (Groq) | Working with a session; it only proposes actions, the user still signs. |
| SDK and app keys for other apps | Working, with per-app sponsor caps. |
| Naira buy, cash out and bills (Linq) | **Disabled.** The infrastructure is built, but Linq's API and Solana USDC support could not be verified. A simulated mode is available for UI work. |
| Session keys and fee mode (sponsored, vault or auto) | Working, enforced by the program. Session keys have their own limits, expiry and optional fixed recipient; recovery voids them. |
| Staking | **Not in the program yet.** The app labels it as signed locally, not executed. |

## Docs

| File | What |
| --- | --- |
| [`API_CONTRACT.md`](docs/API_CONTRACT.md) | Every `/v1` route, error codes and the `KLYRO_V1` signed-message format. The live OpenAPI is at `GET /v1/openapi.json`. |
| [`ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Components, data flow and storage. |
| [`SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) | Findings, fixes and remaining trust assumptions. |
| [`DECISIONS.md`](docs/DECISIONS.md) | Design decisions and why. |
| [`DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Devnet deployment, AWS KMS setup and secret rotation. |
| [`FRONTEND_INTEGRATION.md`](docs/FRONTEND_INTEGRATION.md) | How the app talks to the backend and program. |
| [`TEST_RESULTS.md`](docs/TEST_RESULTS.md), [`HACKATHON_DEMO.md`](docs/HACKATHON_DEMO.md) | Test counts, environments and demo evidence. |
| [`IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md) | What is done, what is not, and why. |
| `Klyro-backend-PRD.pdf` | The original backend requirements. |

## Logo

`frontend/public/logo/` holds the keyhole mark as SVG and as PNG at 16 to 1024 px.

| Files | Use on |
| --- | --- |
| `logo*.png`, `logo.svg` | Light backgrounds: dark keyhole, transparent background. |
| `logo-dark*.png`, `logo-dark.svg` | Dark backgrounds: white keyhole, transparent background. |
| `logo-icon*.png`, `logo-icon.svg` | App icons, favicon and social images: dark keyhole on a yellow tile. |

## License

No license yet. All rights reserved. The SDK's `package.json` declares MIT for when it is published.
