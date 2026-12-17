# Decisions

> **History.** This describes the original Solana version of Klyro, not the live product, which runs on Stellar mainnet. Current documents are listed in [README.md](README.md).

| # | Decision | Why |
| --- | --- | --- |
| D1 | Write the Klyro program in `contracts/` (Anchor 1.2.2). | The PRD and repo said it did not exist, and no teammate branch existed. The relayer cannot be verified without it. If someone else owns the program, this is the reference to reconcile against. |
| D2 | A binary, versioned signed-action format (`KLYRO_V1`), rebuilt on-chain from instruction arguments and account keys. Replaces the frontend's JSON `planMessage`. | A program cannot cheaply parse JSON, and the JSON used truncated, display-only values that did not bind accounts. Rebuilding on-chain means the relayer cannot substitute anything. |
| D3 | Chain domain baked in at build time (`--features localnet` / default devnet / `mainnet`). | A program cannot read the genesis hash; a per-build constant stops cross-network replay of the same PDA. |
| D4 | Per-account nonce for replay, not the WebAuthn counter. | Synced passkeys report counter 0. The nonce also makes relayer retries provably at-most-once. |
| D5 | Typed instructions only, with no generic `execute`. | "Do not expose unrestricted execution merely to simplify relaying." |
| D6 | Registration needs the new key's assertion over a create message that embeds a server challenge (bootstrap flow); no session is needed or granted until the account is read back on-chain. | Resolves the PRD's "session required to register" circularity and prevents front-running account creation. |
| D7 | Lookup = `POST /v1/accounts/lookup` with a discoverable assertion, and it also signs in. `GET` returns `assertion_required`. | The PRD requires proof of possession; one passkey prompt instead of two. |
| D8 | Credential ids are not unique in the registry. | They are not covered by signatures, so uniqueness would enable squatting. |
| D9 | Challenges are stored in Postgres, not Redis. | Single use must survive a Redis restart or snapshot rollback. Deviation from the PRD's `challenge:<nonce>` Redis key. |
| D10 | Opaque, hashed bearer tokens, not JWTs. | Instant revocation, with a DB lookup affordable at 50 rps. |
| D11 | Durable idempotency in `relay_jobs` unique constraints; no Redis `idem:` cache. | Redis must not be the source of truth for financial idempotency. A cache adds nothing at this scale. |
| D12 | Sponsored accounts with a full sponsor budget fall back to a **user-signed vault fee**, paid by the program to the fee payer. | The PRD's "fees from vault" cannot use a PDA as fee payer; this is explicit, signed and program-capped. |
| D13 | The recipient token account must already exist. | The paymaster does not pay rent for recipients (an abuse vector). |
| D14 | Commitment `confirmed` for API `confirmed`. | The PRD's 15-s target; finalized would add ~13 s. |
| D15 | A modular monolith: one process, workers in-process (`WORKERS=1`). | The PRD allows one deployable; simplest for the hackathon. |
| D16 | The existing root routes (`/health`, `/assistant/chat`, naira/email stubs, MOCK flows) are kept unchanged at the root; new API under `/v1`. Part 2: `/assistant/chat` now requires a session, and the MOCK relay, email and guardian flows were removed (D29). | Frontend compatibility. |
| D17 | ~~Only a development key-file paymaster signer.~~ Superseded by D25. | — |
| D18 | New error codes added (see `API_CONTRACT.md`). `veil_rate_limited` kept. | The PRD says clients default on unknown codes. |
| D19 | The account's PDA seed is the creating key's hash and is stored on the account. | Matches the frontend's existing derivation `["smart_account", sha256(key)]` and survives signer rotation. |
| D20 | Browser-key signers are restricted: no signer, policy or guardian changes; capped transfers. Upgrade path = guardian recovery to a passkey. | Closes restricted-signer escalation (SR-7). Kind is self-declared, so a timelocked "upgrade" would still be the attacker's path. |
| D21 | Guardians are Solana Ed25519 keys approving a human-readable text message via the Ed25519 precompile; approvals are bound to request and epoch. | Works with existing wallets (`signMessage`); no transaction choreography with the guardian. |
| D22 | One recovery PDA per (account, new key); executing one or changing guardians bumps the epoch, voiding the rest. Execution is permissionless. | Concurrent requests cannot block each other; the backend needs no authority to finish a valid recovery. |
| D23 | Recovery replaces ALL signers and leaves policy and guardians untouched. | The lost or stolen key is out; recovery cannot loosen limits. |
| D24 | Local, devnet and mainnet minimum timelocks of 5 s, 600 s and 86,400 s (build feature). | Demos run on localnet; real networks get real delays. |
| D25 | AWS KMS (`ECC_NIST_EDWARDS25519`, `ED25519_SHA_512`, `RAW`) for paymaster and email-guardian keys; every signature is verified locally. | The only provider whose pure-Ed25519 support was confirmed in its own API docs during this work. GCP `EC_SIGN_ED25519` is a candidate (unconfirmed). |
| D26 | Resend over HTTPS for email (no SDK); Console provider in development only; in-memory provider in tests. | Smallest dependency; production refuses the console provider. |
| D27 | The assistant prompt and tools are server-side; only contacts named in the message are disclosed. | Prompt injection and privacy. |
| D28 | Naira: provider-agnostic orders plus a fixture adapter; no Linq adapter. | Linq docs and Solana USDC support could not be verified; do not invent a contract. |
| D29 | Removed the MOCK relay, email and guardian simulations. | They reported fake success in financial flows. |
| D30 | Local stack on dedicated ports (8929/8930/9929/8935, Redis 6391) and ledger. | Isolation from Fuse on the same machine. |
