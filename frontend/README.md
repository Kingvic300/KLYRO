<img src="public/logo/logo-icon-128.png" alt="" width="56" height="56" />

# Klyro frontend

The Klyro web app: the landing page, the developer docs with a live SDK playground, and the wallet under `/app`. Built with React 19, Vite 8, Tailwind CSS 4, Motion and React Router.

## Run

From the repository root:

```sh
npm install
npm run dev          # builds the SDK, then serves http://localhost:5180
```

Or inside this folder, once the SDK is built (`npm run build -w sdk`):

| Command | Does |
| --- | --- |
| `npm run dev` | Dev server on port 5180 with hot reload. |
| `npm run build` | Typechecks and builds into `dist/`. |
| `npm run preview` | Serves the built `dist/`. |
| `npm run lint` | Oxlint over `src/`. |
| `npm run e2e` | Browser test: the real app in Chromium with a virtual passkey, against the backend and local validator. |

## Settings

Vite reads these at build time. `.env.development` sets the API path for local work.

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_KLYRO_API` | unset (`/api` in development) | Base URL of the [backend](../backend/README.md). Unset means no backend: naira, email and the assistant stay off. |
| `VITE_SOLANA_RPC` | `https://api.devnet.solana.com` | Solana RPC endpoint. `.env.development` points it at the local validator on 8929. |
| `VITE_KLYRO_PROGRAM_ID` | `9cYdxP2Qy7uSAd8cxmf5xKNVaV4yc1SDVLjDrTnndVbG` | The [program](../contracts/README.md) ID used to derive smart account and vault addresses. The backend's `/v1/protocol` is the source of truth at runtime. |
| `KLYRO_API_TARGET`, `KLYRO_WEB_PORT` | `http://127.0.0.1:8787`, `5180` | Dev server only: where `/api` is proxied, and the port. |

In development, Vite proxies `/api` to `http://127.0.0.1:8787` (see `vite.config.ts`).

## Deploy (Vercel)

Set the project's Root Directory to `frontend`. `vercel.json` here runs `npm run build`, whose `prebuild` step compiles `../sdk` first, and serves `dist/` with a rewrite so links like `/app/buy` load the app. A root-level `vercel.json` covers deploying from the repository root instead. Set `VITE_KLYRO_API` to the backend's URL to turn on naira, email and the assistant.

## Layout

| Path | What it holds |
| --- | --- |
| `src/pages/Landing.tsx`, `src/pages/Developers.tsx` | Public pages. |
| `src/pages/app/` | Wallet pages: Overview, Send, Receive, Tokens, Swap, Activity, Naira (Buy, Cash out, Bills), Earn, dApps, Names, Contacts, Recovery, Sessions, Controls, Settings, Assistant, plus onboarding and the lock screen. |
| `src/components/` | Shared UI: the approval sheet, command palette, notices, toasts, PIN field, logo. |
| `src/lib/store.ts` | Wallet state in `localStorage`, sign-in expiry and locking. |
| `src/lib/passkey.ts` | WebAuthn passkeys and PIN-wrapped browser keys. |
| `src/lib/plan.ts` | Builds readable transaction plans (instructions, risks, limits) for the approval sheet. |
| `src/lib/solana.ts` | RPC calls, address derivation, prices, Jupiter quotes. |
| `src/lib/api.ts` | Client for the backend. Every error is `{ error, code }`. |
| `public/logo/` | Logo files in every size. `favicon.svg`, `favicon.ico`, `apple-touch-icon.png` and `site.webmanifest` use the yellow icon. |

## Security notes

- No secret ships in this bundle. Anything that needs a key (Linq, Groq, email) goes through the backend.
- The wallet always opens locked in a new browser session, and the sign-in expires after 15 minutes, 1 hour or 8 hours (set in Settings).
- Every transfer, guardian change, session key and limit change needs the passkey or PIN again.
