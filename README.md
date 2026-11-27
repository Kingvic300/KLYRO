# Klyro

A passkey smart wallet for Solana. People sign in with Face ID, a fingerprint, a security key, or a PIN-locked browser key. There is no seed phrase. Every money action shows a readable review and needs the passkey or PIN again.

> **Status: devnet preview.** The Klyro on-chain program is not deployed yet. Balances, the devnet airdrop and passkey signing are real. Approvals are fully verified and signed, but they are not executed on-chain. Do not send real mainnet funds to a Klyro vault address: no deployed program can move them out yet.

## What's in this repo

| Path | What it is |
| --- | --- |
| `src/` | The web app (React 19, Vite, Tailwind 4): landing page, developer docs and the wallet under `/app`. |
| `packages/sdk/` | `@klyro/sdk`, the developer SDK: passkey accounts, transaction preparation with risk checks, and server-side approval verification. See [its README](packages/sdk/README.md). |
| `server/` | The Klyro server (Hono). It holds every secret the browser must never see: the Groq key for the assistant, the Linq key for naira, and the email provider key. |
| `docs/Klyro-backend-PRD.pdf` | Backend product requirements, including sponsored onboarding and rent recovery. |

## Wallet features

- **Accounts:** create or sign in with a passkey, or with a PIN-locked browser key where no platform authenticator exists. Back up and restore, or recover with guardians.
- **Money:** send, receive, tokens, activity, contacts, `.sol` names, and swap quotes from Jupiter (mainnet routes, look-up only).
- **Naira (through Linq):** buy USDC with a bank transfer, cash out to any Nigerian bank, and pay airtime, data, electricity and cable bills.
- **Controls:** daily and per-transfer limits, session keys for apps, fee sponsorship and recovery settings.
- **Security:** the wallet locks when the browser closes, when the sign-in expires (15 minutes, 1 hour or 8 hours) and after idle time. Five wrong PINs start a lockout that doubles each time, up to 1 hour.
- **Assistant:** optional chat helper that prepares transactions for review (needs `GROQ_API_KEY`).

## Run it locally

Requirements: Node.js 20 or newer.

```sh
npm install
cp server/.env.example server/.env   # then edit it, see below
npm run server                        # Klyro server on http://127.0.0.1:8787
npm run dev                           # web app on http://localhost:5180
```

The Vite dev server proxies `/api` to the Klyro server (`VITE_KLYRO_API=/api` in `.env.development`). The app also runs without the server; features that need it show a notice and stay off.

### Test mode

Set `MOCK=1` in `server/.env` to try every flow that needs mainnet or a paid provider:

- **Naira:** the server answers every Linq route with pretend rates, customers, NIN checks, bank details and orders. A buy order moves from pending to paid to completed in about a minute.
- **Email:** no email is sent. The code shows in the app and in the server log.
- **Relay and email guardian:** approvals are verified, then answered with a simulated signature.

The Buy, Cash out and Bills pages show a "Test mode" banner while this is on. **No real money moves in test mode.** Do not transfer naira or send USDC to any account or address shown there. Test mode turns off for naira as soon as `LINQ_API_KEY` is set.

### Server settings (`server/.env`)

| Variable | Purpose |
| --- | --- |
| `PORT`, `HOST` | Where the server listens. Default `127.0.0.1:8787`. |
| `CORS_ALLOWED_ORIGINS` | Comma-separated origins allowed to call the server. Others get `403 origin_not_allowed`. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Turns on the assistant. |
| `LINQ_API_KEY` | Linq B2B key for naira. Linq has no sandbox, so every call with a real key moves real money. Not wired yet. |
| `EMAIL_API_KEY` | Email provider key for verification codes. Not wired yet. |
| `MOCK` | `1` turns on test mode. |

Never commit `server/.env`. It is in `.gitignore`.

## Scripts

| Command | Does |
| --- | --- |
| `npm run dev` | Web app with hot reload. |
| `npm run server` | Klyro server with reload on change. `npm run server:start` runs it once. |
| `npm run build` | Builds the SDK, typechecks, and builds the app into `dist/`. |
| `npm run test:sdk` | Builds and tests the SDK. |
| `npm run lint` | Oxlint. |

## Server API

Every error is `{ error, code }`, so the client can switch on `code`.

| Route | Does |
| --- | --- |
| `GET /health` | Which features this deployment has keys for, and which ones are simulated. |
| `POST /assistant/chat` | Groq chat completion with Klyro's tools. Rate limited to 20 requests per minute per IP. |
| `/ngn/*`, `/offramp/*` | Linq naira rails: rates, customers and NIN, buy orders, cash-out quotes and orders, bills. |
| `/auth/email/*`, `/guardians/email` | Email codes and the email guardian. |
| `POST /relay` | Relays a verified approval (test mode only for now). |

## Logo

`public/logo/` holds the keyhole mark as SVG and as PNG at 16, 32, 48, 64, 128, 180, 192, 256, 512 and 1024 px. `logo.png` is the 512 px copy of each set.

| File | Use on |
| --- | --- |
| `logo*.png`, `logo.svg` | Light backgrounds: dark keyhole, transparent background. |
| `logo-dark*.png`, `logo-dark.svg` | Dark backgrounds: white keyhole, transparent background. |
| `logo-icon*.png`, `logo-icon.svg` | App and social icons: dark keyhole on a yellow rounded tile. |

## License

No license yet. All rights reserved.
