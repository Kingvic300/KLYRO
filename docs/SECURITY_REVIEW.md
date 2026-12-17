# Klyro security review (Parts 1 and 2)

> **Scope: the original Solana program and first backend.** For the Stellar and EVM contracts see [CONTRACT_AUDIT.md](CONTRACT_AUDIT.md). Neither is an outside audit.

**Scope:**
- the Klyro program (`contracts/programs/klyro`)
- the shared protocol (`sdk/src/protocol.ts`)
- the SDK client
- the backend (`backend/src`)
- the frontend integration

This is an adversarial review by the implementer. **It is not an external audit, and Klyro is not production-ready.** The PRD requires an external audit of the program, relayer and auth before mainnet; that requirement stands.

**Attacker models:**
- a malicious frontend or SDK client;
- a stolen session token, a stolen browser key with its PIN, or a stolen app key;
- a compromised paymaster or email-guardian key;
- a malicious guardian or a hostile recovery initiator;
- forged or replayed assertions and approvals;
- concurrent relays, reservations or recoveries;
- an unreliable RPC, Redis or DB;
- prompt injection;
- forged webhooks.

## The guarantee

**The backend can refuse an action but cannot make one happen that a registered signer did not sign.** On-chain, every state change needs one of the following:

- **(a) a P-256 passkey assertion**, verified by the secp256r1 precompile in the immediately preceding instruction. Its challenge must equal `sha256(KLYRO_V1 message)`, where the message is rebuilt on-chain from the instruction's own arguments and accounts. It binds:
  - op, chain id, program id, account and signer key;
  - nonce, expiry and vault fee;
  - the full payload: recipient, amount, mint, token program, policy, guardian set, threshold, timelock, new signer and epoch.
- **(b) guardian Ed25519 approvals**, verified by the Ed25519 precompile. Each approval binds the request (account, new key, kind, rpIdHash) and the recovery epoch. Execution also needs the threshold and the elapsed timelock.

There is no generic "execute any instruction" entry point. The program accepts top-level calls only (no CPI).

## Findings and fixes

| ID | Sev. | Component | Finding | Fix | Regression test |
| --- | --- | --- | --- | --- | --- |
| SR-0 | High | Relayer | Several different actions sharing one nonce could each be sponsored; all but one fail on-chain at the paymaster's cost. | One live job per (account, nonce). | `relay.test` › nonce already in flight |
| SR-1 | Med | Accounts | Sponsored account creation wasn't charged to any sponsor budget. | Reserve fee + rent against the sponsor's daily budget; settle to the actual cost. | `security.test` SR-1 |
| SR-2 | Med | Relayer | Land-and-fail loops (vault-fee mode bypassed caps). | Pause relaying after 5 landed failures per day. | `security.test` SR-2 |
| SR-3 | Low | Relayer | A job released by the worker could be resurrected and sent. | Conditional transition in the same DB transaction as the attempt insert. | `security.test` SR-3 |
| SR-4 | Low | Contacts | `checkNames` fan-out had no limit. | Rate limits. | `security.test` SR-4 |
| SR-5 | Med | Registry | Credential-id squatting. | Non-unique ids; every candidate key is tried. | `auth.test` |
| SR-6 | Med | Program | Front-running `create_account` for someone else's key. | The new key's own assertion is required. | `program.test` |
| **SR-7** | **High** | Program | **Restricted-signer escalation:** a browser-key signer (PIN-protected software key) could add a full signer, remove the passkey, raise limits or change guardians, escaping its cap. SOL had no browser cap at all. | `add_signer`, `remove_signer`, `set_policy` and `set_recovery` need a passkey (webauthn) signer; browser signers are capped at 0.5 / 1 SOL and 100 / 200 tokens per transfer / per day; the relayer refuses early (`403 restricted_signer`). | `program.test` › restricted signers; `recovery.test` › refuses management actions from a browser-key signer |
| SR-8 | High | Legacy | `MOCK=1` `/guardians/email` returned a **random key** the user could add on-chain as a real guardian. The mock relay reported fake signatures as success. | Mock relay, email and guardian flows removed; real `/v1` flows replace them. | `data.test` › legacy routes |
| SR-9 | High | Assistant | `/assistant/chat` was unauthenticated, accepted client system prompts and arbitrary tools, and received the full contact book. | Session required (both paths); server-written prompt; client system messages refused; only contacts named in the message; names sanitized and quoted as data; tool allowlist; validated arguments; invalid calls dropped; per-account rate limit; provider errors not echoed. | `part2.test` › assistant (6 tests) |
| SR-10 | Med | Email | A stolen session could change the account email, then use the email guardian. | The address is locked while an email-guardian key exists; the guardian can be forgotten only after it is removed on-chain (passkey-signed). | `recovery.test` › locks the email address |
| SR-11 | Med | Recovery | A guardian approval stuck in `pending` after a crash could never be resubmitted. | Resubmitted after 60 s; the program rejects duplicates. | **No dedicated test** (gap). Duplicate rejection on-chain is tested in `program.test`. |
| SR-12 | Low | Frontend | The approval sheet showed a "Verification failed" toast for every successful relayed action. | Logic fixed. | browser E2E asserts no such toast |
| SR-13 | Low | Frontend | Balances read at `finalized` lagged confirmed deposits; the first read could use the wrong USDC mint. | Read at `confirmed`; wait for `/v1/protocol` before reading. | browser E2E |
| SR-14 | Low | SDK | `KlyroClient` called `fetch` unbound ("Illegal invocation" in browsers). | Bound call. | browser E2E |
| SR-15 | Info | Ops | `@solana/spl-token` (high-severity `bigint-buffer`) was a runtime dependency. | Moved to devDependencies; not used by server code. | `npm audit --omit=dev`: 4 moderate left |

**No known critical or high findings remain open.**

## Controls verified by deliberately breaking them

| Mutation (then reverted) | Detected by |
| --- | --- |
| Program: skip the challenge check (redeployed) | 3 program tests: modified recipient, amount or policy would execute |
| Backend: skip the P-256 signature check | 3 auth tests |
| Backend: drop the per-user sponsor cap | relay cap test |
| Backend: allow refresh-token reuse | refresh replay test |
| Backend: reusable challenges | 2 auth tests |
| Backend: skip the origin check | wrong-origin test |

## Review notes per area

- **Passkey verification and offsets.** Both precompile instruction types must:
  - contain exactly one signature;
  - have all three offsets point into the precompile instruction itself;
  - verify the exact expected key;
  - sign exactly the expected bytes.

  High-S signatures are rejected by the precompile (tested). Origin is checked off-chain; on-chain the rpIdHash is checked, plus the UP and UV flags.
- **Replay.** Per-account nonce. Expiry follows the cluster clock. Approvals are bound to the request and the epoch; `set_recovery` and `execute_recovery` start a new epoch, voiding older requests and approvals (tested). Email codes and challenges are single-use under row locks or atomic updates (tested concurrently).
- **Recovery.**
  - Threshold and timelock live on-chain only; the backend worker just submits a permissionless `execute_recovery` the program allows.
  - Rotation replaces every signer. Policy and guardians are unchanged, so recovery cannot weaken limits; a recovered browser key stays restricted.
  - Cancellation by any current signer is passkey-signed. A cancel link only displays the request.
  - Old sessions die in the same DB transaction, and session auth also requires the signer to still be active.
- **Paymaster.**
  - It signs only transactions the relayer builds: a compute budget, one secp256r1 or Ed25519 verify, and one Klyro instruction.
  - It simulates first, caps the fee and priority fee, and checks that the payer debit is no more than the fee plus an explicit rent allowance (create and initiate only).
  - Caps are Postgres reservations under row locks (tested concurrently). A malicious `SystemProgram.transfer` from the payer is refused (tested).
- **App keys.** Keys are hashed; scopes are `relay`, `sponsor:read` and `sponsor:admin`. Isolation is per sponsor (tested). A revoked key fails closed rather than falling back to the default sponsor. An app key never replaces the user's session or passkey (tested).
- **Network confusion.** `X-Network` picks only server-configured networks. Sessions are bound to their network. The chain id is baked into the program build and signed into every message.
- **OTP.** 6 digits from `crypto.randomInt`; stored as HMAC with a pepper; 10-minute expiry; 5 attempts; 3 sends an hour (Postgres, advisory-locked); bound to purpose, address and recovery request (all tested). The recovery code goes to the owner's verified address; the API answer is identical whether or not an email guardian exists.
- **Webhooks.** Disabled. The provisional HMAC + timestamp scheme, replay table and "completion needs provider confirmation" logic are fixture-tested, but the scheme is **not** Linq's documented one, which could not be obtained.
- **Secrets.** Logs redact tokens, assertions, keys and OTP fields; IPs are HMAC-hashed; the audit log is append-only; `.keys`, `.env` and the program keypair are git-ignored; the secret scan is clean.

## Trust assumptions and remaining limitations

1. **Upgrade authority.** The local deployer key can upgrade the program and change every rule. It must be a multisig, or renounced after audit; it was not changed without authorization.
2. **KMS.** The AWS KMS adapter (pure Ed25519: `ED25519_SHA_512`, `RAW`) is verified against AWS's documentation and SDK enums, and contract-tested against a simulated KMS, including a real local-validator relay signed through it. It was **not tested against a live AWS account.** KMS permissions define who can make the paymaster or email guardian sign. A compromised backend holding `kms:Sign` can cast the email guardian's single vote; it still needs the other guardians and the timelock, and the owner is alerted.
3. **Browser keys.** Their UV flag is app-asserted, not hardware. They are now restricted (SR-7), but anyone holding a PIN-unlocked browser key can spend within the caps.
4. **Kind is self-declared at creation** (no attestation). A user can register a software key as `webauthn`; this weakens only their own cap.
5. **Recovery alerts reach the owner only with a verified email.** Push has no provider (recorded as `skipped`).
6. **Recovery griefing.** Anyone can open requests (rate-limited: 5 per hour per IP, 5 per day per account; requests paid by the paymaster are budgeted). Requests grant nothing without guardians.
7. **The local validator's clock lagged wall time by 43 minutes.** Expiry and timelocks follow the chain clock (correct), but the backend's early expiry check uses wall time.
8. **Naira rails are disabled.** Linq's docs and Solana USDC support are unverified, and there is no legal sign-off.
9. **Live Groq and Resend are unverified** (no keys). Jupiter and SNS were verified live (read-only).
10. **Remaining dependency findings:** 4 moderate, in `@solana/web3.js` v1 transitives (jayson, stream-json, uuid). They are reachable only through responses from the server-configured RPC. The fix is a major upgrade.
11. **No external audit; no production financial readiness claimed.**
