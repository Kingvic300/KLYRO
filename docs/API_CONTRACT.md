# Klyro API contract

> Mostly the original Solana routes. The conventions and error codes apply everywhere. For every current route see [CODE_MAP.md](CODE_MAP.md#api-routes); for Klyro Connect see [llms.txt](../frontend/public/llms.txt).

Machine-readable: `GET /v1/openapi.json` (OpenAPI 3.1; request bodies generated from the same zod schemas the routes use).

Base path `/v1` (the Vite dev server serves it as `/api/v1`). JSON in and out. Every response carries `Cache-Control: no-store` and `X-Request-Id`.

## Conventions

| Item | Rule |
| --- | --- |
| Auth | `Authorization: Bearer <accessToken>` on session routes. `X-Klyro-App-Key` optionally selects a sponsor (else the default `klyro-web` sponsor). |
| Network | `X-Network: devnet \| mainnet` (default `devnet`). It only selects a **server-configured** network; it can never supply an RPC URL, program id or key. Unknown value → `400 invalid_request`; network not enabled → `400 not_configured`. A session is bound to its network (`401` elsewhere). |
| Errors | `{ "error": "<prose>", "code": "<stable_snake_case>" }`, plus `retryAfterSeconds` on 429 and sometimes extra fields. |
| Integers | u64 values (lamports, token base units, nonces) are **decimal strings**. Never floats. |
| Bytes | base64url (unpadded) preferred; standard base64 accepted on input. |
| Origin | Browser requests whose `Origin` is not in `CORS_ALLOWED_ORIGINS` get `403 origin_not_allowed`. |
| Body limit | 64 KiB → `413 invalid_request`. |
| Redis down | Rate-limited routes fail closed: `503 unavailable`. |

### Error codes

Kept from the PRD: `not_configured`, `invalid_request`, `invalid_address`, `unauthorized`, `origin_not_allowed`, `mainnet_only`, `veil_rate_limited` (our limiter; name kept for frontend compatibility), `rate_limited` (a provider's), `idempotency_conflict`, `simulation_failed`, `sponsor_cap_reached`, `signature_mismatch`, `order_not_found`, `rate_out_of_date`, `coin_not_available`, `provider_rejected`, `provider_error`, `provider_timeout`, `provider_unreachable`, `not_found`, `internal_error`.

**Added in Part 1** (clients default on unknown codes, per the PRD): `unavailable` (503, a dependency such as Redis is down), `nonce_mismatch` (409), `action_expired` (400), `paymaster_unavailable` (503), `assertion_required` (400), `edit_conflict` (409).

**Added in Part 2:** `restricted_signer` (403, a browser-key signer tried a management action), `no_guardians` (400), `not_a_guardian` (403), `invalid_code` and `code_expired` (400, email codes), `email_locked` and `guardian_active` (409), `invalid_nin_format`, `customer_not_found`, `customer_not_verified` (naira). Relay job `errorCode` values also include `transaction_failed`, `expired`, `interrupted`, `outcome_unknown`.

## Signed-action format (v1)

The passkey signs a WebAuthn assertion whose `challenge` is `base64url(sha256(message))`:

```
message = "KLYRO_V1" ‖ op u8 ‖ chainId u8 ‖ programId[32] ‖ smartAccount[32] ‖ signer[33]
          ‖ nonce u64le ‖ expiresAt i64le ‖ vaultFee u64le ‖ payload
```

| op | Action | payload |
| --- | --- | --- |
| 1 | create | kind u8 ‖ serverNonce[32] ‖ policy (signer = new key, nonce 0, vaultFee 0) |
| 2 | transfer_sol | recipient[32] ‖ lamports u64 |
| 3 | transfer_token | tokenProgram[32] ‖ mint[32] ‖ recipient[32] ‖ amount u64 ‖ decimals u8 |
| 4 | add_signer | publicKey[33] ‖ kind u8 ‖ rpIdHash[32] |
| 5 | remove_signer | publicKey[33] |
| 6 | set_policy | solPerTx u64 ‖ solDaily u64 ‖ tokenMint[32] ‖ tokenPerTx u64 ‖ tokenDaily u64 |
| 7 | set_recovery | count u8 ‖ guardians[32]×count ‖ threshold u8 ‖ timelockSecs u32le |
| 8 | init_recovery (signed by the NEW key; nonce field = recovery epoch, vaultFee 0) | kind u8 |
| 9 | cancel_recovery | newPublicKey[33] ‖ epoch u32le |

Guardian approval (Ed25519, signed by the guardian's Solana wallet) is UTF-8 text, built by `approvalMessage()`:

```
Klyro recovery approval v1
chain: <id>
program: <hex>
account: <hex>
new signer: <hex 33>
kind: <0|1>
rp: <hex 32>
epoch: <n>
```

Management ops (4, 5, 6, 7) need a passkey (`webauthn`) signer. Browser-key signers may only transfer (capped at 0.5 / 1 SOL and 100 / 200 tokens per transfer / per day) and cancel recoveries.

`chainId`: mainnet 1, devnet 2, localnet 3. `kind`: webauthn 0, browser 1. Encoders live in `@klyro/sdk/protocol` (`encodeCreateMessage`, `encodeActionMessage`, `challengeFor`). Use them; do not re-implement.

## Endpoints

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | none | Features this deployment can serve now (relay true only if RPC, program, paymaster float, DB and Redis are all OK). Existing frontend shape kept. |
| `GET /v1/health/ready` | none | DB, Redis, and per-network RPC, program, paymaster balance. `503` if DB or Redis is down. |
| `GET /v1/protocol` | none | `{ network, programId, chainId, rpId, usdcMint, domain, paymaster }` for building messages. |
| `POST /v1/auth/challenge` | none, 30/min/IP | `{ purpose: "session" \| "register" \| "lookup", credentialId? }` → `{ challengeId, challenge, expiresAt, rpId, network }`. 5-min, single use. |
| `POST /v1/auth/session` | none, 20/min/IP | `{ challengeId, assertion }` → `{ account, signer, session }` |
| `POST /v1/auth/refresh` | none | `{ refreshToken }` → `{ session }`. Rotates; reuse revokes the family. |
| `GET /v1/auth/session` | session | Current session. |
| `POST /v1/auth/logout`, `/v1/auth/logout-all` | session | Revoke this sign-in / every sign-in of the account. |
| `POST /v1/accounts` | none (bootstrap proof), 10/min/IP, 5 creations/IP/day | Create (sponsored) or adopt the smart account and sign in. → `201 { account, signer, signature, session }` |
| `POST /v1/accounts/lookup` | none (assertion), 10/min/IP | New-device sign-in with a discoverable passkey. Same body and response as `/auth/session`. |
| `GET /v1/accounts/lookup` | — | Always `400 assertion_required`. A bare credential id reveals nothing. |
| `GET /v1/accounts/me` | session | On-chain state for signing: `nonce`, `signers[{index, publicKey, kind, credentialId}]`, `policy`, `spent`, `programId`, `chainId`. |
| `POST /v1/relay` | session, 30/min/account | Relay a signed action. `202` new job, `200` idempotent replay. |
| `GET /v1/relay/:id` | session | Job status. |
| `GET /v1/activity?cursor=&limit=` | session | Newest first; `nextCursor`. |
| `GET /v1/contacts?since=&updatedSince=&checkNames=1` | session, 120/min | Live contacts; with `since`/`updatedSince` also tombstones. Returns `cursor`. |
| `PUT /v1/contacts/:uuid` | session | `{ name, address?, solName?, note?, version? }`. Create with no version; update with the version last seen. |
| `DELETE /v1/contacts/:uuid?version=` | session | Soft delete (tombstone). |
| `GET /v1/contacts/export` | session | JSON attachment of live contacts. |
| `DELETE /v1/contacts?confirm=all` | session | Delete all (tombstones kept for sync). |
| `GET /v1/names/:name` | session, 60/min | `.sol` owner, 1-h cache, `stale` flag. |
| `GET /v1/price/sol` | none, 120/min/IP | `{ price, currency: "USD", source, retrievedAt, ageSeconds, fresh, stale }`. 60-s cache; never fabricated. |
| `GET /v1/recovery/state?account=` | none | `{ epoch, guardians, threshold, timelockSecs, programId, chainId, rpId }` |
| `POST /v1/recovery` | none, 5/h/IP, 5/day/account | `{ account, newSigner: { publicKey, kind, credentialId }, expiresAt, assertion }` (assertion by the NEW key over the init message) → recovery view |
| `GET /v1/recovery/:id` | none (unguessable id) | `{ id, status, approvals, threshold, executableAt, guardians[{index,address,approved}], approvalMessage: {text, base64}, signatures }` |
| `GET /v1/recovery` | session | the account's requests |
| `POST /v1/recovery/:id/approve` | guardian signature | `{ guardian, signature }` (Ed25519 over `approvalMessage`) |
| `POST /v1/recovery/:id/email/start`, `/email/approve` | none, rate-limited | email guardian: sends a code to the owner's verified address; `{ code }` approves |
| `POST /v1/recovery/:id/cancel` | session | a relay body whose action is `cancel_recovery` for this request |
| `GET /v1/recovery/cancel-link/:token` | none | read-only view (cancelling still needs the passkey) |
| `GET/DELETE /v1/auth/email`, `POST /v1/auth/email/start`, `POST /v1/auth/email/verify` | session | 6-digit codes: 10 min, 5 attempts, 3/hour |
| `POST/DELETE /v1/guardians/email` | session | create the KMS email-guardian key; add it on-chain with `set_recovery` |
| `GET/PUT /v1/notifications/preferences` | session | `{ emailAlerts, pushAlerts, dailySummary }` |
| `GET /v1/account/export`, `DELETE /v1/account/data?confirm=delete` | session | privacy |
| `GET /v1/sponsor/usage`, `GET/PUT /v1/sponsor/policy`, `GET/POST /v1/sponsor/keys`, `DELETE /v1/sponsor/keys/:id` | `X-Klyro-App-Key` with scope | per-app isolation |
| `/v1/ngn/*`, `/v1/offramp/*`, `POST /v1/webhooks/linq` | session / HMAC | **disabled**: `mainnet_only`, then `not_configured` |
| `GET /v1/metrics` | Bearer `METRICS_TOKEN` | Prometheus text |
| `GET /v1/openapi.json` | none | OpenAPI 3.1 |

### Shapes

```jsonc
// assertion (from navigator.credentials.get or the browser-key signer)
{ "credentialId": "b64url", "authenticatorData": "b64url", "clientDataJSON": "b64url", "signature": "b64url DER or 64-byte r‖s" }

// session
{ "accessToken": "kat_…", "refreshToken": "krt_…", "accessExpiresAt": "ISO", "refreshExpiresAt": "ISO" }

// POST /v1/accounts
{ "challengeId": "uuid", "publicKey": "b64url 33-byte compressed P-256", "kind": "webauthn|browser",
  "policy": { "solPerTx": "…", "solDaily": "…", "tokenMint": "<network USDC mint>", "tokenPerTx": "…", "tokenDaily": "…" },
  "expiresAt": 1764331000, "assertion": { … } }

// POST /v1/relay
{ "idempotencyKey": "8–128 chars", "nonce": "0", "expiresAt": 1764331000, "vaultFee": "0",
  "action": { "type": "transfer_token", "recipient": "…", "mint": "…", "amount": "25000000", "decimals": 6, "tokenProgram": "Tokenkeg…" },
  "assertion": { … } }
// other actions: { type:"transfer_sol", recipient, lamports } · { type:"add_signer", publicKey, kind, credentialId, rpId? }
//                { type:"remove_signer", publicKey } · { type:"set_policy", policy }
//                { type:"set_recovery", guardians:[base58], threshold, timelockSecs } · { type:"cancel_recovery", newPublicKey, epoch }

// relay job
{ "id": "uuid", "status": "queued|submitted|confirmed|failed", "internalStatus": "…", "uncertain": true?,
  "signature": "…", "slot": "…", "feeMode": "sponsored|vault", "feeLamports": "10000", "feeFinal": true,
  "error": null, "errorCode": null, "attempts": 1, "createdAt": "ISO", "confirmedAt": "ISO" }
```

### Relay status mapping

| Internal | API `status` | Meaning |
| --- | --- | --- |
| received, reserved, signed | queued | Not yet broadcast (a `signed` job's bytes are persisted and will be sent). |
| submitted | submitted | Broadcast, waiting. |
| unknown | submitted, `uncertain: true` | Cannot prove the outcome (the nonce moved but none of our transactions landed). Never reported as failed. |
| confirmed | confirmed | Landed and succeeded at cluster `confirmed` commitment. |
| failed, expired | failed | Simulation failed, it landed and failed (fee charged), or it provably never landed after 3 attempts. |

Relay errors on submit: `400 signature_mismatch` (assertion does not cover this action), `409 nonce_mismatch` (with `expectedNonce`), `400 action_expired`, `400 simulation_failed` (with `logs`), `429 sponsor_cap_reached` (with `cap` and, for user and app caps, `vaultFeeLamports`), `503 paymaster_unavailable`, `409 idempotency_conflict`.

**Vault-fee fallback.** When sponsorship is refused, the client can sign the same action with `vaultFee ≥ vaultFeeLamports`. The program then pays that amount from the vault to the fee payer, and only that amount (the program caps it at 100,000 lamports).

## Payments (one record per payment)

Every cash-out, naira purchase, bill and bridge has one payment record with one status, projected
from its order within about 10 seconds of any change (`src/service/payments`). Each step that moves
money is a leg with its own status, and every status change is kept in `history`.

| Status | Meaning |
| --- | --- |
| `created` | Nothing has moved yet: waiting for the deposit or bank transfer. |
| `processing` | Klyro or the provider is working on it. |
| `source_confirmed` | The first leg is final on its chain. |
| `awaiting_destination` | Left the source, not yet delivered at the destination. |
| `completed` | The **last** leg is confirmed: the bank paid, tokens delivered, bridge delivered. |
| `refunded`, `failed`, `expired` | Final. `failed`/`expired` only when no money was left behind. |
| `requires_attention` | Money may be stuck (a refund is due, a bridge is incomplete, funds arrived for an order that failed). Staff resolve it. |

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/stellar/accounts/:address/payments` | wallet session | `?status=&kind=cash_out\|buy\|bill\|bridge\|cross_chain&cursor=&limit=` → `{ items, nextCursor }`, newest first. |
| `GET /v1/stellar/accounts/:address/payments/:id` | wallet session | `{ payment }` with `legs` and `history`. |
| `GET /v1/connect/payments`, `/v1/connect/payments/:id` | app server key | The same, for payments the app created. |
| `GET /v1/admin/payments`, `/v1/admin/payments/:id` | staff | All accounts; `?status=requires_attention` is the unresolved queue. The detail adds the ledger journals. |

## Cross-chain USDC (Circle CCTP V2, Stellar → EVM chains)

Off unless `CCTP_ENABLED=1` and a Base relayer key (`BASE_RELAYER_KEY`, else `PAYCREST_BASE_SETTLEMENT_KEY`)
is set. Klyro's fee is `CCTP_FEE_BPS` (default 10), limits `CCTP_MIN_USDC`..`CCTP_MAX_USDC`.

Every cross-chain transfer (CCTP, bridge payouts, received BTC/USDT) also carries Klyro's flat
`CROSS_CHAIN_FLAT_FEE_USDC` (default 0.09 USDC; for XLM bridge payouts, its XLM value at the live price), shown before signing.

Destinations, each checked on-chain (contract code, domain, and the token a Stellar burn mints): `ethereum` (0),
`avalanche` (1), `optimism` (2), `arbitrum` (3), `base` (6), `polygon` (7), `unichain` (10), `linea` (11), `sonic` (13), `monad` (15), `injective` (29).
BNB Chain (17) is refused by Stellar's contract. `CCTP_CHAINS` switches each on once its relayer has gas
(one key, the same address on every chain; `CCTP_RPC_URLS` sets RPCs per chain).

1. `POST /v1/stellar/accounts/:address/cross-chain {to, recipient:"0x…", amount}` → `{ transfer, requestId, action }`.
   `fee` is Klyro's `CCTP_FEE_BPS` plus `networkFee`, the destination's mint gas at live prices; a transfer is
   refused when the relayer can't pay that gas. The user signs `action` (USDC to Klyro's paymaster, amount + fee) as a normal payment with `requestId`:
   the account's limits, allowlist and lock apply. Unpaid transfers expire after 30 minutes.
2. When paid, Klyro burns `amount` on Stellar (`deposit_for_burn`, Circle maxFee 0) to mint to `recipient`.
   A burn that surely failed is refunded in full. A burn whose outcome is unknown becomes
   `requires_attention` and is never retried or refunded automatically.
3. A worker waits for Circle's attestation, checks the message's destination, recipient and amount match the
   transfer, then calls `receiveMessage` on Base (after checking the nonce is unused). `completed` only
   once the mint is confirmed on Base. Minting is retried safely; burning never is.

Statuses: `awaiting_payment`, `paid`, `burned`, `attested`, `completed`, `refunded`, `expired`, `requires_attention`.

**Swap on arrival.** With `swap: { minOut }` in step 1, the burn mints to Klyro's relayer instead. The relayer swaps the USDC
through KyberSwap, which pays the network's own coin straight to `recipient`: at least `minOut`, or it reverts. The transfer
stays `attested` meanwhile and `swap.state` says where it is: `swapping`, then `swapped`; or `returning`, `coming_back`,
`refunding`, then `returned`. A swap that can't be made within about 4 minutes goes back over Circle, and `amount` + `fee` is refunded to
who paid (`refunded`). `price_moved` (400): the price fell since the quote; quote again.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/cross-chain/networks` | none | Networks and what a Klyro account can do on each. |
| `GET /v1/cross-chain/swap/quote?to=&amount=` | none | `{ asset, amountOut, minOut, networkFee, fee, total }`: USDC into that network's own coin, every fee included. |
| `GET /v1/cross-chain/fee?to=` | none | `{ networkFee, feeBps }`: the destination's gas in USDC now. |
| `GET /v1/cross-chain/routes?from=&to=` | none | Every route, `protocol` (`cctp` or `near_intents`), `nativeUsdc`, `available` and `reason`, fees, limits. No ETA is invented: `etaSecs` is null where Circle publishes none. |
| `POST /v1/stellar/accounts/:address/cross-chain` | wallet session | Opens a transfer (above). `route_unsupported` 400, `route_unavailable` 503. |
| `GET /v1/stellar/accounts/:address/cross-chain[/:id]` | wallet session | Transfers with stages, explorer links, refund. Each also has a payment record (`kind: cross_chain`) and ledger journals (source `cctp`). |

Outside the code: Circle's terms for relaying, and whether moving USDC across chains for users needs a licence.

## Bitcoin, USDT and other chains (NEAR Intents 1Click, not CCTP)

Needs `STELLAR_BRIDGE_ENABLED=1` (mainnet only: 1Click has no testnet). Prices come from each quote;
1Click currently sets a minimum of about $100 per swap.

**Paying out** (`POST /v1/stellar/accounts/:address/bridge`): USDC or XLM from the account to
BTC on Bitcoin (native, never wrapped), USDT or USDC on Tron, Ethereum, BNB Chain, Polygon, Optimism,
Avalanche, Arbitrum, Base, Solana, TON or Aptos. Bitcoin and Tron recipients are checked by checksum.

**Receiving**, as USDC in the account:

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/stellar/receive/options` | none | `{ available, sources: [{ assetId, chain, chainName, symbol, decimals }], feeBps }`: native BTC, and USDT/USDC on every chain above. |
| `POST /v1/stellar/accounts/:address/receive` | wallet session | `{ sourceAsset, amount, refundTo }` → `{ order, timeEstimateSecs }` with a one-time `deposit.address`. `refundTo` is the sender's own address on the source chain: 1Click refunds a failed swap there. |
| `GET /v1/stellar/accounts/:address/receive[/:id]` | wallet session | Orders; reading one also moves it on. |

1Click delivers to Klyro's paymaster and names the Stellar transaction. Klyro reads that transaction
from Horizon for the USDC actually received, then credits the account that amount less
`STELLAR_BRIDGE_FEE_BPS`, once. One delivery backs one order. A credit whose outcome is unknown goes
to `requires_attention` and is never repeated. Statuses: `awaiting_deposit`, `deposited`, `processing`,
`incomplete`, `received`, `credited`, `refunded` (to the sender), `failed`, `expired`, `requires_attention`.
Each order has a payment record (`kind: receive_crypto`).

### Idempotency-Key (Connect writes)

Any `POST /v1/connect/...` accepts `Idempotency-Key: <8–128 of [A-Za-z0-9._:-]>`. The first request
runs and its response is stored for 24 hours. A retry with the same key, path and body gets the
stored response with `Idempotent-Replayed: true`, without running again. The same key with another
request gets `422 idempotency_conflict`; while the first is still running, `409 idempotency_in_progress`.
A request that fails frees its key. Routes that take `idempotencyKey` in the body still honour it.

## Chains and kill switches (M-3)

`GET /v1/chains` (public) returns one entry per chain and network this deployment runs:

```json
{ "chains": [{ "chain": "sui", "network": "testnet", "name": "Sui", "controller": "native_passkey",
  "capabilities": { "send": "onchain", "limits": "none", "...": "onchain | relayer | none" },
  "verified": { "send": "testnet", "...": "live | testnet | local | unverified" },
  "pqSigning": "none", "enabled": true, "pausedReason": null }] }
```

`relayer` means only Klyro enforces the rule; signing outside Klyro skips it. Word it that way in the UI.

`POST /v1/admin/chains/:chain/:network` (staff) takes `{ "enabled": false, "reason": "..." }` and returns the
updated entry. While a chain is paused, prepare and submit on it answer `503 chain_paused`, and so does a joint
confirmation that includes it.

## Identity and chain accounts (M-2)

`GET /v1/me/accounts` (Stellar session, `Authorization: Bearer`):

```json
{
  "identity": { "id": "uuid", "status": "active", "createdAt": "…" },
  "passkeys": [{ "publicKey": "base64, 33-byte compressed", "alg": -7, "credentialId": "…", "label": "Phone", "status": "active | revoked", "addedAt": "…", "revokedAt": null, "lastUsedAt": "…" }],
  "accounts": [{ "chain": "stellar | starknet | sui | evm", "network": "…", "address": "…", "controller": "native_passkey | programmable_passkey | passkey_assisted | watch_only", "status": "derived | registered | active | suspended | unavailable", "deployedAt": null, "keys": { "active": 1, "revoked": 0 }, "available": true, "lastError": null }]
}
```

`available: false` means this deployment does not run that chain now, or staff paused it. The address stays the user's.
`registered` accounts can receive; `active` means the account exists on-chain.

## Checked signing (M-1, T-1)

Every passkey and session-key signature is checked on the user's device before it is made. All fields
below are additions; no field was removed or changed.

| Endpoint | New fields | What the client does with them |
| --- | --- | --- |
| `POST /v1/stellar/auth/challenge`, `POST /v1/stellar/auth/discover`, `POST /v1/auth/challenge` (`session`, `lookup`) | `nonce` (base64url, 32 bytes) | Signs `sha256("KLYRO_LOGIN_V1" \|\| nonce)` (`@klyro/sdk/login`). `challenge` still holds that same value for older clients. `register` is unchanged. |
| `POST /v1/stellar/prepare` | `entry` (base64 XDR `SorobanAuthorizationEntry`) | Recomputes the payload with `validUntil`, decodes the calls and checks them against the action it sent (`@klyro/sdk/verify/stellar`). |
| `GET /v1/stellar/accounts/:address/approvals/:id` | `action`, `entry` | The phone checks the payload against the action the computer asked for. |
| `POST /v1/wallet/joint` | `parts`, `hashes` | Recomputes `sha256("KLYRO_JOINT_V1" \|\| hashes)` and checks the Stellar part's payload. |
| `POST /v1/sui/prepare` | `txBytes` (base64) | Recomputes the challenge and checks the transfer (`@klyro/sdk/verify/sui`); coin types come from a public Sui node. |

A check that fails throws `PayloadMismatch` (`payload_mismatch` in the app) and nothing is signed.
Extra Stellar transfers are allowed only to Klyro's fee address (pinned in the app for mainnet;
`VITE_STELLAR_FEE_COLLECTOR` or the server's `paymaster` on testnet), at most 1 USDC or 10 XLM plus 1% of
the action's amount per token.

## Frontend integration sequence

1. **New account.** `POST /v1/auth/challenge {purpose:"register"}` → `navigator.credentials.create` (unchanged) → `encodeCreateMessage({…, serverNonce: challenge})` → `navigator.credentials.get` with `challenge = sha256(message)` and `allowCredentials=[new id]` → `POST /v1/accounts`. Store the returned session. Two prompts are needed, because WebAuthn creation does not give a usable assertion over our message.
2. **Sign in, same device.** `POST /v1/auth/challenge {purpose:"session", credentialId}` → get with that challenge → `POST /v1/auth/session`.
3. **New device.** `POST /v1/auth/challenge {purpose:"lookup"}` → discoverable `navigator.credentials.get` (no `allowCredentials`) with that challenge → `POST /v1/accounts/lookup`. This replaces the backup file.
4. **Every money action.** `GET /v1/accounts/me` (nonce, signer index) → `encodeActionMessage(...)` → get with `challenge = sha256(message)` → `POST /v1/relay` → poll `GET /v1/relay/:id`.
5. **Refresh.** Call `POST /v1/auth/refresh` before `accessExpiresAt`. Discard the old pair; a reused refresh token signs every device out.

The frontend now follows this sequence (see `docs/FRONTEND_INTEGRATION.md`).
