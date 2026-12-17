# Hackathon demo

> **History.** This describes the original Solana version of Klyro, not the live product, which runs on Stellar mainnet. Current documents are listed in [README.md](README.md).

Everything runs locally on Klyro's isolated stack. Execution is a **local Solana validator, not devnet**. Evidence files are rewritten on every run.

```sh
npm install
createdb klyro_dev
npm run localnet -w backend        # validator :8929, Redis :6391, program, paymaster
npm run migrate -w backend
npm run demo -w backend            # A–K via the real HTTP API → docs/evidence/final-demo.json
npm run e2e -w frontend            # the real UI in Chromium with a virtual passkey → docs/evidence/browser-e2e.json
```

| # | What it shows | Where | Evidence |
| --- | --- | --- | --- |
| A | Seedless onboarding with a browser passkey (no phrase); account created on-chain, fees sponsored | browser E2E | `browser-e2e.json` › A |
| B | Account verified in the registry; vault funded with dev USDC | demo 1–5 | `final-demo.json` |
| C | 25 USDC paid while the user holds **0 SOL**; the paymaster pays exactly the recorded fee | demo 6–10, browser E2E C | signatures, before/after balances |
| D | Modified amount or recipient and a forged assertion → `signature_mismatch`, balances unchanged | demo 13–14, browser E2E | |
| E | Duplicate request → same job; same signature under a new key → `nonce_mismatch` | demo 12 | |
| F | Guardians: execute with 1/2 approvals → 6036; with 2/2 before the timelock → 6037 (real on-chain simulation); executes after the timelock | demo F | request id, execute signature |
| G | Old passkey: session 401, sign-in 401, relay `signature_mismatch`; the new passkey pays | demo G | |
| H | Second client with the same credential gets the account and synced contacts; a stale-counter copy is rejected as a possible clone | demo 16, browser E2E H | Simulated sync (copied virtual credential), **not** real device sync |
| I | Assistant proposes "pay Recipient 1 USDC" and creates no transaction; the user signs; confirmed | demo I | **Groq simulated** unless `GROQ_API_KEY` is set |
| J | SDK: `KlyroClient.createAccount` → sponsored payment → confirmation, with an app key | demo J | |
| K | Naira: `mainnet_only` refusal; quote from a **synthetic fixture** | demo K | No Linq call, no money |

Talking points:
1. No seed phrase.
2. No SOL needed for fees.
3. The relayer cannot alter a signed payment (show D).
4. Guardians plus timelock recovery, with the old key locked out (F/G).
5. The assistant only proposes (I).
