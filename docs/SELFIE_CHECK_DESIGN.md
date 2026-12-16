# Selfie check: design

Status: proposal. Nothing is built. Decisions that need the owner are in section 10.

## 1. Why, in one paragraph
A passkey proves "this device and this person unlocked it". It does not prove "this is the person whose NIN we verified".
Losing a phone, or someone talking support or a guardian into a recovery, is where that gap matters. A live selfie matched to
the person's ID photo, only at the risky moments, closes it without storing anyone's face.

## 2. What this is not
- Not a capture of Face ID or a fingerprint. The phone never gives those out; WebAuthn returns only a signature. The selfie is a separate photo taken in the app.
- Not a login method. Signing in and signing sends stay on the passkey (or PIN wallet).
- Not a replacement for guardians and the recovery timelock. It is one more lock in front of them.

## 3. Where it is asked (triggers)
| Moment | Required? | Why |
|---|---|---|
| Open a recovery (add a new key to an existing wallet) | Yes, always | The highest-value attack: a stranger becoming the owner |
| Raise limits above the default, or lift a PIN-wallet cap without a passkey | Yes | Raises how much can be lost |
| Cash out above a set amount (owner to choose) | Yes | Money leaving to a bank account |
| First naira purchase | No | NIN verification already runs; do not add friction |
| Everyday sends, receives, swaps | Never | Passkey is enough |

## 4. The flow (recovery, the main case)
1. The person starts recovery on the new device (existing screen). They create the new key as today.
2. Before the request is submitted, the app shows "Confirm it's you": one screen, one sentence of why, a consent line, a Start button.
3. The app opens the vendor's capture (camera, a short head-turn or blink "liveness" prompt). The photo goes from the phone straight to the vendor. Klyro's servers never receive the image.
4. The vendor compares the live selfie with the reference photo (the NIN photo, see section 6) and returns match score, liveness result and a reference id.
5. Klyro's server receives the vendor's signed result (webhook) and records only: pass or fail, score band, vendor reference id, time, what it was for.
6. On pass, the server relays the recovery request as today. The owner is alerted on every other device and can cancel, and the guardians and timelock still apply.
7. On fail: three tries in 24 hours, with plain advice (lighting, remove glasses, face the light). After that, "Ask for a manual review" (section 8).

## 5. Making it enforceable
Option A (phase 1): the server refuses to relay the recovery without a recent pass. Simple, but a technical person could bypass Klyro's server and submit on-chain themselves. Guardians and the timelock still hold, so this is a speed bump, not a lock.
Option B (phase 2): Klyro's server holds one guardian key and signs only after a selfie pass. Combined with the account's guardian threshold, the contract itself then needs that pass. This is the version that cannot be bypassed. It needs an audit of the guardian setup before use.

## 6. Reference photo
Use the one source of truth the vendor can match: the photo returned by the NIN lookup. If the NIN source does not return a photo for some people, fall back to a one-time enrolled selfie taken at NIN verification (same vendor, same consent). Decide with the vendor which they support; do not assume.

## 7. Data handling (Nigeria Data Protection Act)
- Collect only for identity verification and fraud prevention; state it on the consent screen and in the privacy page.
- The image stays with the vendor and is deleted by them on their retention schedule (get it in writing; ask for the shortest). Klyro stores no image, no template, no embedding.
- Klyro stores: result, band, vendor reference, timestamp, purpose, account id. Keep 12 months, then delete.
- Explicit, unticked-by-default consent each time. Declining is allowed: the person can use guardians and the timelock instead (slower, no selfie).
- Name a data controller, run a short DPIA before launch, and list the vendor as a processor.

## 8. When it fails
- Retry guidance first. Three attempts per purpose per 24 hours.
- Manual review: the person submits a support request; staff see the vendor's result and the account's history, never the photo. Two staff approve. Log who approved.
- Do not treat a fail as proof of fraud. Never lock the wallet on a fail; only refuse the risky action. The owner's existing devices keep working.
- Match rates are lower for poor cameras and old ID photos. Track fail rates and review them monthly for skew.

## 9. Pieces to build
Backend
- Table `selfie_checks(id, identity_id, purpose, vendor, vendor_ref, status, score_band, created_at, expires_at)`; no images.
- `POST /v1/selfie/start {purpose}` returns a short-lived vendor session; `POST /v1/selfie/webhook` (signature checked) writes the result; `GET /v1/selfie/:id` for the app to poll.
- Gate: recovery open, limit raise and large cash-out call `requireSelfie(purpose)`, which needs a pass under 15 minutes old that has not been used.
- Rate limits per account and per device; alert staff on repeated fails.
- Admin: per-account selfie history, the manual review queue, a feature flag per purpose.
Frontend
- "Confirm it's you" screen, capture hand-off, waiting state, pass, fail with retry, and the manual-review request. Cancel at every step.
Operations
- Vendor contract, webhook secret in the KMS, retention confirmation, a status page check.

## 10. Decisions needed from the owner
1. Which vendor (price, NIN photo support, retention terms, uptime). I can compare them if you want; I have not verified any vendor's claims.
2. Cash-out threshold that triggers a selfie (or none at first).
3. Phase 1 (server gate only) first, then phase 2 (Klyro as a guardian)? Recommended.
4. Who runs manual review, and the target time to answer.
5. Whether declining is allowed (recommended) or the selfie is mandatory for recovery.

## 11. Rollout
1. Vendor sandbox, behind a flag, staff accounts only.
2. Recovery only, 10% of attempts, watch pass rate and support load.
3. All recoveries, then limit raises. Cash-out last, after the thresholds are agreed.
4. Phase 2 guardian design review and audit.

## 12. Measures of success
Recovery fraud attempts blocked, pass rate on first try (aim high, watch for drop-offs), manual review time, share of recoveries completed, no image stored anywhere in Klyro.
