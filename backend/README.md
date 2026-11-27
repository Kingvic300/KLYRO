<img src="../frontend/public/logo/logo-icon-128.png" alt="" width="56" height="56" />

# Klyro backend

The Klyro server. It holds every secret the browser must never see: the Groq key for the assistant, the Linq key for naira, and the email provider key. Built with Hono on Node.js, and run with `tsx`.

## Run

```sh
cp .env.example .env    # then edit it
```

From the repository root, `npm run server` builds the SDK and starts this server with reload on change. Inside this folder:

| Command | Does |
| --- | --- |
| `npm run dev` | Starts on `http://127.0.0.1:8787` and reloads on change. |
| `npm start` | Starts once, without reload. |
| `npm run typecheck` | Typechecks the server. |

## Settings (`.env`)

| Variable | Purpose |
| --- | --- |
| `PORT`, `HOST` | Where the server listens. Default `127.0.0.1:8787`. |
| `CORS_ALLOWED_ORIGINS` | Comma-separated origins allowed to call the server. Others get `403 origin_not_allowed`. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Turns on the assistant. |
| `LINQ_API_KEY` | Linq B2B key for naira. Linq has no sandbox, so every call with a real key moves real money. Not wired yet. |
| `EMAIL_API_KEY` | Email provider key for verification codes. Not wired yet. |
| `MOCK` | `1` turns on test mode (below). |

Never commit `.env`. It is in `.gitignore`.

## Test mode

With `MOCK=1`, the server simulates every flow that needs mainnet or a paid provider. **No real money moves.**

- **Naira:** every Linq route answers with fixed test rates (₦1,500 per USDC to buy, ₦1,480 to cash out), pretend customers, NIN checks, bank details and orders. A buy order moves from pending to paid to completed in about a minute. Naira test mode turns off as soon as `LINQ_API_KEY` is set.
- **Email:** no email is sent. The response carries the code as `devCode`, and the server log prints it.
- **Relay:** each approval is verified with `@klyro/sdk/server`, then answered with a simulated signature.
- **Email guardian:** returns a random guardian key.

`GET /health` reports which features are simulated, and the frontend shows a "Test mode" banner on the naira pages.

## API

Every error is `{ error, code }`, so clients can switch on `code`. Requests from origins not in `CORS_ALLOWED_ORIGINS` are refused before any handler runs.

| Route | Does |
| --- | --- |
| `GET /health` | Which features have keys, which are simulated, and the assistant model. |
| `POST /assistant/chat` | Groq chat completion with Klyro's tools. 20 requests per minute per IP. Returns only the message and tool calls. |
| `GET /ngn/onramp/rate` | Naira buy rate, fee and limits. |
| `POST /ngn/customers`, `POST /ngn/customers/verify` | Creates the customer record, then checks the 11-digit NIN. |
| `POST /ngn/onramp/orders`, `GET /ngn/onramp/orders/:id` | Creates a buy order with bank details, then reports its status. |
| `GET /offramp/quote`, `POST /offramp/banks/verify`, `POST /offramp/orders` | Cash-out quote, bank account name check, and cash-out order. |
| `GET /ngn/bills/catalog`, `POST /ngn/bills/orders` | Bill products by category, and paying a bill. |
| `POST /auth/email/start`, `POST /auth/email/verify` | Sends and checks a 6-digit email code. |
| `POST /guardians/email` | Creates the server-held email guardian key. |
| `POST /relay` | Verifies and relays a signed approval. |

Without keys and without `MOCK=1`, the naira, email and guardian routes answer `503 not_configured`.

## Files

| File | What it holds |
| --- | --- |
| `index.ts` | App setup, CORS and origin check, rate limit, health, assistant, and route fallbacks. |
| `mock-naira.ts` | Test-mode handlers for naira, relay, email codes and the email guardian. |

The full backend plan (relayer, account indexer, sessions, naira reconciliation, rent recovery) is in [`docs/Klyro-backend-PRD.pdf`](../docs/Klyro-backend-PRD.pdf).
