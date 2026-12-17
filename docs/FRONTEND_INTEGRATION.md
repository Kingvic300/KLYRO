# Frontend integration (done)

> **History.** This describes the original Solana version of Klyro, not the live product, which runs on Stellar mainnet. Current documents are listed in [README.md](README.md).

Minimal changes; no redesign. Verified by `npm run e2e -w frontend` (Playwright Chromium with a CDP virtual WebAuthn authenticator — browser automation, not physical hardware).

| File | Before | Now | Endpoint(s) |
| --- | --- | --- | --- |
| `src/lib/backend.ts` (new) | — | Wraps `@klyro/sdk` `KlyroClient`; session in `sessionStorage`; signs KLYRO_V1; relay, poll, local queue; contacts, activity, names, recovery | `/v1/*` |
| `src/lib/plan.ts` | Display JSON only | Each plan carries `action(me)` → KLYRO_V1 action (transfer, policy, guardians, signer, cancel recovery). Sessions, staking and the fee toggle have none. | — |
| `src/components/Approval.tsx` | Signed JSON, "queued for relayer" | Signs KLYRO_V1, keeps the 7 local checks, relays, waits for confirmation, shows the tx. Plans without an action say "signed on this device only, not executed". | `POST /v1/relay`, `GET /v1/relay/:id` |
| `src/pages/app/Onboard.tsx` | Address derived locally | Creates the account on-chain (second passkey prompt); "I already have a passkey" does discoverable lookup on any device | `/v1/auth/challenge`, `POST /v1/accounts`, `POST /v1/accounts/lookup` |
| `src/pages/app/LockScreen.tsx` | Local challenge | The same prompt signs the server challenge (sign-in) | `POST /v1/auth/session` |
| `src/pages/app/Contacts.tsx` | Browser only | Synced; version-checked deletes | `/v1/contacts` |
| `src/pages/app/Activity.tsx` | Local log + raw signatures | Indexer feed (deduplicated) | `GET /v1/activity` |
| `src/pages/Recover.tsx`, `src/pages/app/Recovery.tsx` | Request code, local drill | Real request (new key signs), status polling, guardian approval with wallet `signMessage`, owner cancel with passkey | `/v1/recovery/*` |
| `src/lib/api.ts`, Settings | Unauthenticated email stubs, dev code in response | Session-bound email and email-guardian routes | `/v1/auth/email/*`, `/v1/guardians/email` |
| `src/lib/solana.ts` | Placeholder program id, Jupiter / mainnet RPC directly | Real program id; USDC mint from `/v1/protocol`; server price and names; balances at `confirmed` | `/v1/price/sol`, `/v1/names/:name` |
| `.env.development`, `vite.config.ts` | — | Local validator RPC 8929; configurable proxy target and port | — |

**Error handling.** Errors surface as `KlyroApiError` `{ code, message, status }`. `restricted_signer`, `nonce_mismatch`, `sponsor_cap_reached` and `signature_mismatch` are shown verbatim in the approval sheet.

**Security notes.**
- Session tokens live in `sessionStorage` (cleared when the tab closes). XSS could still read them, but a session cannot move funds.
- Every money action needs a fresh passkey signature that the program verifies.
