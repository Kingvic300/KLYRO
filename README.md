<p align="center">
  <img src="frontend/public/logo/logo-icon-256.png" alt="Klyro" width="112" height="112" />
</p>

<h1 align="center">Klyro</h1>

<p align="center">A passkey smart wallet for Solana. No seed phrase, no SOL needed for fees.</p>

---

People sign in with Face ID, a fingerprint, a security key, or a PIN-locked browser key. Every money action shows a readable review and needs the passkey or PIN again. Guardians can recover a lost account, apps get limited session keys, and a paymaster can sponsor fees. Nigerian users can buy and cash out USDC in naira.

> **Status: devnet preview.** The Klyro on-chain program is not written or deployed yet. Balances, the devnet airdrop and passkey signing are real. Approvals are fully verified and signed, but they are not executed on-chain. Do not send real mainnet funds to a Klyro vault address: no deployed program can move them out yet.

## Repository layout

| Folder | What it is |
| --- | --- |
| [`frontend/`](frontend/README.md) | The web app (React 19, Vite, Tailwind 4): landing page, developer docs and the wallet under `/app`. |
| [`backend/`](backend/README.md) | The Klyro server (Hono). It holds every secret the browser must never see: the Groq, Linq and email provider keys. |
| [`contracts/`](contracts/README.md) | The Klyro Solana program (Anchor). Not written yet; the README is the spec the app and SDK already build against. |
| [`sdk/`](sdk/README.md) | `@klyro/sdk`, shared by the frontend and backend: passkey accounts, transaction preparation with risk checks, and server-side approval verification. |
| `docs/` | `Klyro-backend-PRD.pdf`, the backend product requirements. |

The root is an npm workspace (`sdk`, `frontend`, `backend`), so one `npm install` sets up everything.

## Quick start

Requirements: Node.js 20 or newer.

```sh
npm install
cp backend/.env.example backend/.env   # set MOCK=1 to try every flow without real money
npm run server                          # backend on http://127.0.0.1:8787
npm run dev                             # frontend on http://localhost:5180
```

The frontend proxies `/api` to the backend. It also runs without the backend; features that need it show a notice and stay off.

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

- **Accounts:** passkey or PIN-locked browser key, backup and restore, guardian recovery with a timelock.
- **Money:** send, receive, tokens, activity, contacts, `.sol` names, and Jupiter swap quotes.
- **Naira (through Linq):** buy USDC by bank transfer, cash out to any Nigerian bank, pay airtime, data, electricity and cable bills.
- **Controls:** daily and per-transfer limits, session keys, fee sponsorship.
- **Security:** locks when the browser closes, when the sign-in expires and after idle time. Wrong PINs start a lockout that doubles each time.
- **Assistant:** optional chat helper that prepares transactions for review.

## Logo

`frontend/public/logo/` holds the keyhole mark as SVG and as PNG at 16 to 1024 px.

| Files | Use on |
| --- | --- |
| `logo*.png`, `logo.svg` | Light backgrounds: dark keyhole, transparent background. |
| `logo-dark*.png`, `logo-dark.svg` | Dark backgrounds: white keyhole, transparent background. |
| `logo-icon*.png`, `logo-icon.svg` | App icons, favicon and social images: dark keyhole on a yellow tile. |

## License

No license yet. All rights reserved. The SDK's `package.json` declares MIT for when it is published.
