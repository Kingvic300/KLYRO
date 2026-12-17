# Klyro multichain smart accounts: assessment and plan

> **Written before the work started.** Since then the identity, chain adapters and kill switches were built (`backend/src/chains/`, `backend/src/service/identity.service.ts`). `GET /v1/chains` shows what runs today.

Written 2026-12-10 against `main` at `0dc6e13`. This is the Phase 1 deliverable of the multichain brief: an
assessment of what exists, the target architecture, the risks, and a milestone plan. **Nothing in it is
implemented yet.** Section 15 lists the decisions needed before Milestone 1 starts.

Sources: the code on `main`, `docs/Klyro-Overview.pdf` (9 Dec), `Klyro-Stellar-Costs.pdf` (4 Dec),
`docs/SECURITY_REVIEW.md`, `docs/CROSS_CHAIN_SETTLEMENT_PLAN.md` and `docs/TEST_RESULTS.md`. Items marked
**verify** are claims about other chains that were not checked live during this review. They must be confirmed
on a testnet before anything depends on them.

Contents

1. Existing architecture assessment
2. Unified identity architecture
3. Chain adapter architecture
4. Account provisioning workflow
5. Passkey and cryptographic compatibility matrix
6. Smart account capability matrix
7. Security threat model
8. Financial and regulatory risk assessment
9. Treasury and gas sponsorship architecture
10. Cross-chain reliability assessment
11. Production deployment architecture
12. Database migration plan
13. Implementation roadmap (milestones)
14. Files, contracts and tables affected
15. Decisions needed
16. Post-quantum readiness

---

## 1. Existing architecture assessment

### 1.1 Shape of the system

- **One NestJS process** (`backend/src/app.module.ts`): `controller/` then `service/` then `gateway/`, with
  Postgres as the source of truth and Redis for caches, rate limits and short-lived prepared transactions.
  Workers run in-process (`service/workers.ts`) or through `GET /v1/cron/tick` on serverless hosts.
- **Frontend** (`frontend/`): React 19 and Vite. The wallet under `/app`. It talks only to the backend.
- **Admin** (`admin/`): staff console (ledger trail, merchants, users, payouts).
- **SDK** (`sdk/`): protocol helpers, passkey helpers, API client, Connect popup.
- **Contracts**: Soroban account and factory (`contracts/stellar`), Anchor program (`contracts/programs/klyro`),
  Cairo account and factory (`contracts/starknet`).
- **51 migrations.** A double-entry ledger (`043`), payment intents and legs (`046`), CCTP transfers
  (`047`, `050`), bridge-in orders (`049`).

### 1.2 Feature status

Status words: **Live** = on mainnet and used by the app; **Built** = code complete, not exercised live;
**Testnet / Devnet** = verified only there; **Read-only** = balances only; **Off** = behind a disabled flag;
**Not built**.

| Feature | Status | Evidence and limits |
| --- | --- | --- |
| Stellar account contract (passkeys, limits, allowlist, lock, sessions, guardians, batch, upgrade, joint signature) | Factory deployed on mainnet and testnet. **Not audited.** Mainnet fee account not funded for launch. | `contracts/stellar/account/src/test.rs`; backend `test/stellar` suite |
| Stellar factory | Mainnet and testnet. No admin key: the account WASM hash is fixed at construction. | `contracts/stellar/factory/src/lib.rs` |
| Passkey sign-in, devices (up to 5), sessions | Built and used on Stellar | `service/stellar/wallet.ts`, `stellar_devices` |
| Payments, requests, links, QR, usernames, phones, contacts, receipts | Built on Stellar | Overview §4 |
| Recurring payments and automations | Built on Stellar (session keys) | `stellar_recurring`, `automation_rules` |
| Swaps (Soroswap) | Built, Stellar only | `service/stellar/actions.ts` |
| Bills (VTpass) | **Written from docs, untested live** | Overview §11 |
| Naira on-ramp and cash-out (Linq) | Built behind `LINQ_ENABLED`; **live use needs credentials and legal clearance** | `service/stellar/onramp.ts`, `cashout.ts` |
| Paycrest | In the tree, **Off** (`PAYCREST_ENABLED=0`; account refused) | `gateway/paycrest.ts` |
| CCTP V2, Stellar to 9 EVM chains | Built; only `base` enabled; **no live mainnet transfer yet** | `service/cctp/` |
| NEAR Intents 1Click (bridge out, BTC and USDT receive) | Built; **Off** until `STELLAR_BRIDGE_ENABLED`; about $100 minimum | `service/stellar/bridge.ts`, `bridge-in.ts` |
| Ledger, payment intents, daily reconciliation | Built | migrations `043`, `046` |
| Klyro Connect, app keys, signed webhooks, SDK | Built; no sandbox environment | `service/connect/`, `sdk/` |
| Starknet account | **Not deployed** (needs a Cairo 2.12 build). Backend prepare and submit exist. | `contracts/starknet`, `service/starknet/` |
| Sui | **Devnet only.** Native passkey address (one key, no contract), sponsored gas, dry run, send SUI and USDC. | `service/sui.service.ts`, `gateway/sui.ts` |
| Solana program | **Devnet only**, behind `legacy` flags. Its own account registry (`accounts`, migration `001`). | `contracts/programs/klyro`, `service/relayer` |
| Base and Base Sepolia | **Read-only.** Coinbase Smart Wallet address derived by RPC call, balances shown, `canSend: false`. | `service/evm.service.ts` |
| Ethereum, Arbitrum, Optimism, Polygon, Avalanche, BNB, Bitcoin, Tron, Aptos | **Read-only** (watch-only balances for addresses the user types) | `gateway/chains.ts` |
| Backend hosting | **Not hosted** | Overview §11 |
| CI | Authored, **not run** on a hosted runner | `docs/TEST_RESULTS.md` |

### 1.3 Architectural limitations

1. **The Stellar address is the identity.** Every Stellar table keys on `address`. Starknet links to it with
   `starknet_accounts.wallet` (the Stellar address). Sui and EVM have no rows at all: their addresses are
   recomputed from the passkey key the browser sends. A wallet whose Stellar side failed cannot exist.
2. **Two account registries.** The Solana-era `accounts`, `sessions` and `relay_jobs` tables (migration `001`)
   and the Stellar tables (`003` on) are separate. Sessions, devices and events are duplicated per chain
   (`stellar_events`, `starknet_events`).
3. **No capability model.** The frontend decides what each chain can do from hard-coded checks
   (`canSend: false`, feature flags), so a new chain means edits in many screens.
4. **Chain code is per-service, not per-interface.** `stellar/`, `starknet/`, `sui.service.ts` and
   `evm.service.ts` each implement prepare, submit and balances with different shapes. There is a good seed for
   cross-chain signing (`gateway/joint.ts`, `KLYRO_JOINT_V1`) but it covers Stellar and Starknet only.
5. **Sui accounts are bound to one passkey.** A native Sui passkey address is derived from one public key. A
   second device, or recovery to a new passkey, produces a different Sui address. Funds at the old address
   become unreachable if that passkey is lost. The Sui path also enforces limits only in the relayer
   (`gateway/sui.ts` says so), so a user who signs directly bypasses them.
6. **EVM cannot send.** The address is a Coinbase Smart Wallet (ERC-4337, EntryPoint v0.6) derived with an RPC
   call per network. No bundler or paymaster is configured.
7. **The client signs opaque challenges.** See §7, finding T-1. This is the most important finding in this
   document.
8. **Workers are not safe to run twice** everywhere. 28 places use row locks, advisory locks or
   `requires_attention` states, but there is no worker leader election or per-worker heartbeat. Running two
   worker processes needs an audit of every tick first.

### 1.4 What is worth keeping

- The **server-cannot-alter-what-you-signed** model: every chain account checks the passkey assertion itself.
- The **joint signature** (`KLYRO_JOINT_V1`): one prompt authorizes one action per account, and each account
  checks only its own hash. This is the right primitive for device and recovery fan-out across chains.
- The **payment intents, legs and ledger**: they already express multi-step, multi-chain money movement.
- The **CCTP safety rules** (claim before burn, never re-burn, check message before mint, check nonce used).
- The modular monolith. Nothing below needs a new service except, later, a separate worker process.

---

## 2. Unified identity architecture

### 2.1 Model

```
Klyro identity (uuid)                          one per person; never derived from a chain address
 ├── passkeys          credential id, P-256 public key, rp id, label, status (active | revoked)
 ├── recovery config   guardians, email guardian, threshold, timelock (per chain, mirrored)
 ├── security state    locked? suspended? risk flags
 └── chain accounts    one row per (chain, network)
      ├── controller   native_passkey | programmable_passkey | passkey_assisted | watch_only
      ├── address      derived (counterfactual) or deployed
      ├── keys         which passkeys this chain account currently trusts
      └── lifecycle    derived → registered → deployed → active | suspended | unavailable
```

- **The identity is a database id, not a key or an address.** Passkeys and chain accounts can rotate without
  changing it. The existing Stellar address stays the public handle in URLs, receipts and APIs.
- **Each chain account trusts its own key set.** Klyro tracks which passkeys each chain account trusts. They can
  differ during a device change or recovery, and the UI must show it ("this device can't sign on Sui yet").
- **Sign-in proves possession of any active passkey of the identity.** A session belongs to the identity, not
  to a Stellar address. Existing Stellar sessions keep working (see §12).

### 2.2 Device management across chains

Adding or removing a device is a separate on-chain change on every chain account. The plan:

1. The user approves "add device X" once. Klyro builds one key-change action per chain account that supports it
   and signs them with one **joint** assertion (extend `JOINT_ORDER` to every programmable chain).
2. Each chain applies its change independently. The per-chain result is stored. Partial success is a visible
   state ("added on Stellar, Starknet and Base; pending on Solana").
3. Removal follows the same path. On chains where removal fails, Klyro keeps retrying with the same signed
   action until it expires, then asks the user again.

Chains with **native single-key accounts** (Sui today) cannot add a device. See §5 and decision D-3.

### 2.3 Recovery across chains

- Recovery stays **per chain and on-chain** where supported: each account contract enforces its own guardians,
  threshold and timelock. Klyro coordinates; it does not decide.
- One recovery request in the UI fans out to every chain account. Guardians approve per chain. The email
  guardian is a Klyro-held KMS key **on each chain**, so **a threshold of at least 2 is required** whenever the
  email guardian is set. Otherwise Klyro alone could recover every account, which breaks the non-custodial
  claim.
- A chain without on-chain recovery (native Sui, standard accounts) is listed as **not recoverable** before the
  user puts money there.
- Emergency lock fans out the same way. The owner or any guardian can lock each chain account; only the owner's
  passkey unlocks.

### 2.4 Account discovery and restoration

- Today: `/v1/stellar/auth/discover` (discoverable credential, then registry lookup by public key).
- Target: the same assertion resolves `passkeys.public_key` to the identity, then returns every chain account.
  If the database is lost, every programmable address is re-derivable from the original passkey and rp id
  (Stellar factory salt, Starknet factory salt, CBSW `getAddress`, Solana PDA). Later devices are found on-chain
  (Stellar `passkeys()` and equivalents) by scanning accounts already known for the identity.

---

## 3. Chain adapter architecture

### 3.1 Interface

New folder `backend/src/chains/`, wrapping existing services. Nothing is rewritten in the first pass.

```ts
type Capability =
  | 'derive' | 'deploy' | 'send' | 'simulate' | 'sponsor' | 'tokens'
  | 'multi_device' | 'recovery' | 'limits' | 'allowlist' | 'lock' | 'sessions' | 'batch' | 'joint_sign'

interface CapabilityProfile {
  chain: string; network: string
  controller: 'native_passkey' | 'programmable_passkey' | 'passkey_assisted' | 'watch_only'
  capabilities: Partial<Record<Capability, 'onchain' | 'relayer' | 'none'>>   // where the rule is enforced
  verified: Partial<Record<Capability, 'live' | 'testnet' | 'local' | 'unverified'>>
  enabled: boolean            // operator switch (kill switch, §13)
}

interface ChainAdapter {
  profile(): CapabilityProfile
  deriveAddress(keys: PasskeyKey): Promise<string>                  // offline where possible
  deploymentStatus(address: string): Promise<'not_deployed' | 'deployed'>
  balances(address: string): Promise<Holding[]>
  prepare(action: Action, account: ChainAccount): Promise<Prepared> // build + simulate + summary + risks
  signingHash(prepared: Prepared): Uint8Array                       // 32 bytes, for joint signing
  submit(prepared: Prepared, assertion: Assertion): Promise<Submitted>
  status(ref: Submitted): Promise<TxState>                          // chain-specific state machine
  estimateFee(prepared: Prepared): Promise<FeeQuote>                // native units and USDC
}
```

- `capabilities` says **where** a rule is enforced. `onchain` means the account contract enforces it.
  `relayer` means only Klyro's relayer enforces it, so a user signing outside Klyro bypasses it. The UI must
  word these differently.
- `verified` records how far each capability was tested. It feeds the capability test matrix (§13, M-9).
- `GET /v1/chains` returns the profiles. The frontend shows only what a profile allows. A feature
  (recurring payments, automations, cash-out) declares the capabilities it needs and is hidden elsewhere.

### 3.2 Adapter mapping

| Adapter | Wraps | First change |
| --- | --- | --- |
| `stellar` | `service/stellar/actions.ts`, `core.ts`, `net.ts` | none; register profile |
| `starknet` | `service/starknet/*` | deploy contracts on Sepolia first |
| `sui` | `service/sui.service.ts`, `gateway/sui.ts` | profile says `multi_device: none`, `limits: relayer` |
| `evm` | `gateway/evm.ts`, `gateway/base.ts` | offline CREATE2 derivation; then 4337 send (M-7) |
| `solana` | `service/relayer`, `contracts/programs/klyro` | move off `legacy` flags; mainnet only after audit |
| `watch` | `gateway/chains.ts` | `controller: watch_only`, balances only |

### 3.3 Plugin rule for new chains

A new chain is a new adapter file, a profile, a row in a `chains` config, and its own tests. It never touches
other adapters. It ships as `watch_only` until a signing path is verified on a testnet.

---

## 4. Account provisioning workflow

```
sign-up (one passkey prompt)
  1. verify the WebAuthn registration (origin, rp id, challenge)            identity created
  2. insert identity + passkey                                              one DB transaction
  3. for each enabled adapter, deriveAddress(passkey)  (offline, no RPC)    chain_accounts: derived
  4. mark derived accounts registered                                       chain_accounts: registered
  5. show every address at once; the user can receive anywhere
  6. on first outgoing action per chain: deploy in the same sponsored tx    chain_accounts: deployed
     (Stellar and Starknet already do this; EVM 4337 initCode does it; Solana create_account)
  7. after the chain confirms the deploy                                     chain_accounts: active
```

- **Steps 1 and 2 must succeed. Every later step is per chain and independent.** A failed derivation writes
  `unavailable` with the error for that chain only, and a worker retries.
- **Derivation is offline** for Stellar (factory salt = `sha256(passkey || rpIdHash)`, address from the factory
  contract id), Starknet (factory salt from the key and rp id), Sui (passkey public key), EVM (CREATE2 from the
  CBSW factory and init code hash, replacing today's `eth_call`), and Solana (PDA). No RPC outage can block
  sign-up.
- **Lazy deployment.** Nothing is deployed at sign-up. Deployment costs only arise when a chain is used. Stellar
  mainnet account creation costs up to 0.75 XLM (measured, `Klyro-Stellar-Costs.pdf`).
- **Suspended and unavailable.** `suspended` is set by a Klyro operator (kill switch) or a risk rule.
  `unavailable` is set when the adapter is disabled or failing. Neither affects other chains.

---

## 5. Passkey and cryptographic compatibility matrix

A WebAuthn passkey signs `sha256(authenticatorData || sha256(clientDataJSON))` with P-256 (ES256). A chain can
use it only if it can verify P-256 and parse or tolerate the WebAuthn wrapping.

| Chain | P-256 verification | WebAuthn wrapping | Klyro today | Category |
| --- | --- | --- | --- | --- |
| Stellar (Soroban) | `secp256r1_verify` host function | parsed in the account contract | Live | Programmable passkey account |
| Starknet | `secp256r1` syscall | parsed in Cairo (`webauthn.cairo`) | Not deployed | Programmable passkey account |
| Solana | secp256r1 precompile (SIMD-0075). **Verify mainnet activation.** | parsed in the program | Devnet | Programmable passkey account |
| Sui | native signature scheme `0x06` (passkey) | native | Devnet | Native passkey account, **one key per address** |
| Sui (multisig) | passkey as a multisig member. **Verify support and wallet tooling.** | native | Not built | Native multi-key account (candidate fix for D-3) |
| Base, Optimism, Arbitrum, Polygon | RIP-7212 `P256VERIFY` precompile. **Verify per chain with an eth_call before enabling.** | parsed by the smart wallet (CBSW WebAuthn library) | Read-only | Programmable passkey account (ERC-4337) |
| Ethereum L1 | EIP-7951 `P256VERIFY` (Fusaka). **Verify.** Without it, a Solidity fallback costs far more gas. | same | Read-only | Programmable; expensive on L1 |
| Avalanche C-Chain, Unichain, Linea, Sonic, BNB | **Verify precompile per chain**; Solidity fallback otherwise | same | Read-only | Programmable if CBSW factory exists there. **Verify factory deployment.** |
| Monad, Sei EVM, Rootstock, Hedera EVM | **Research**: precompile, CBSW factory and bundler availability unknown | — | Not built | Watch-only until verified |
| Bitcoin, Litecoin | no (secp256k1 ECDSA and Schnorr only) | — | Read-only | Watch-only |
| Cardano | no P-256 builtin in Plutus. **Verify.** | — | Not built | Watch-only |
| XRP Ledger | no (secp256k1 and Ed25519 only) | — | Not built | Watch-only |
| NEAR | no native P-256 account keys. **Verify.** | — | used as a bridge (1Click) | Watch-only; bridge route |
| TON | **Research**: whether TVM exposes P-256 verification | — | Not built | Watch-only until verified |
| Cosmos SDK chains, Injective | the SDK has a secp256r1 key type, but transactions are not WebAuthn-wrapped. **Research.** | — | Not built | Watch-only |
| Algorand | AVM has `ecdsa_verify Secp256r1`. A logic-signature or app account could verify passkeys. **Research effort is high.** | would need parsing in TEAL | Not built | Candidate programmable, later |
| Stacks | **Research** Clarity secp256r1 support | — | Not built | Watch-only until verified |
| Tron, Aptos | Tron: no. Aptos: has WebAuthn single-key accounts. **Verify.** | — | Read-only | Watch-only (Aptos: candidate native) |

**Category 3 (standard account with passkey-assisted signing)** would mean Klyro or an MPC provider holds a
secp256k1 key released by a passkey check. That makes Klyro custodial on those chains. This plan does not
propose it. Bitcoin and USDT reach users through 1Click deposit addresses instead, which is already built.

### 5.1 Domain separation per chain

Each chain hashes something different into the 32-byte WebAuthn challenge:

| Chain | Challenge | Binds network | Binds account |
| --- | --- | --- | --- |
| Stellar | Soroban auth payload hash | network id | contract address, nonce |
| Starknet | `poseidon('KLYRO_SN_V1', chain_id, account, nonce, expires_at, hash(calls))` | chain id | yes |
| Solana | `sha256(KLYRO_V1 message)` | chain id built into the program | yes |
| Sui | `blake2b(intent || tx bytes)` | chain id in tx data | sender |
| EVM (CBSW) | `replaySafeHash(userOpHash)` | chain id | wallet address |
| Joint | `sha256('KLYRO_JOINT_V1' || hashes...)` | through each hash | through each hash |
| **Sign-in (today)** | **a random 32-byte server value** | **none** | **none** |

On-chain, these cannot collide without a hash collision. The gap is the last row: see T-1.

---

## 6. Smart account capability matrix

Target state after the milestones in §13. `on` = enforced by the account on-chain. `relay` = enforced only by
Klyro's relayer. `—` = not available.

| Capability | Stellar | Starknet | Solana | EVM (CBSW) | Sui (native) |
| --- | --- | --- | --- | --- | --- |
| Address before deployment | on | on | on | on | on (no deploy) |
| Passkey signing | on | on | on | on | on |
| Several devices | on (5) | on (5) | on (5) | on (owners) | — (D-3) |
| Guardian recovery with timelock | on | on | on | — (CBSW has none) | — |
| Spending limits | on | on | on | relay | relay |
| Approved addresses | on | on | — (verify) | relay | relay |
| Emergency lock | on | on | — (verify) | relay | relay |
| Session keys | on | on | — (no instruction) | — | — |
| Batching | on (10) | on (10) | — | on (`executeBatch`) | on (PTB) |
| Sponsored fees | paymaster | relayer pays | paymaster | 4337 paymaster | gas sponsor |
| Joint signature | on | on | needs work | needs work | — |
| Upgrade | owner-approved | owner-approved | program authority (**needs multisig**) | owner-approved | n/a |

Consequences:

- **Recurring payments and automations require `sessions: on`**: Stellar and Starknet only.
- **Cash-out, bills, swaps and CCTP stay on Stellar** until their adapters exist elsewhere. Users fund them by
  moving USDC to Stellar (CCTP inbound needs EVM send, M-7).
- **EVM and Sui limits are relayer-only.** The UI must say "Klyro checks these limits when you send through
  Klyro" and must not present them as account rules.

---

## 7. Security threat model

Attackers considered: compromised backend; compromised frontend hosting; XSS; stolen session; stolen device;
malicious guardian; malicious app with a Connect key; compromised provider; compromised RPC; insider with admin
access.

### 7.1 Findings from this review

| ID | Severity | Finding | Proposed fix |
| --- | --- | --- | --- |
| **T-1** | **High** | **Blind challenges.** The frontend signs whatever challenge the backend returns from `prepare` and from `/auth/challenge` and `/auth/discover` (`frontend/src/lib/stellar.ts`). A compromised backend can return a payment's payload hash as a "sign-in" challenge, or show one summary while sending another payload. The account contract checks only that the signature covers its payload, so it accepts. The contract rules still apply (limits, allowlist, lock), but within them the backend can move funds. This contradicts "the server cannot make you sign something else". With one passkey on many chains the exposure multiplies. | (a) Sign-in challenge = `sha256('KLYRO_LOGIN_V1' || server_nonce || origin)`, computed by the client; the server verifies the same. A login assertion then can never equal a chain payload. (b) Each adapter's `prepare` returns the raw transaction. The client SDK decodes it, rebuilds the summary from the decoded bytes, recomputes the challenge, and refuses to sign on mismatch. Start with Stellar (XDR) and Sui (BCS), then Starknet and EVM. This is Milestone M-1. |
| T-2 | High | **Single-key Sui addresses.** Device loss means loss of Sui funds. There is no recovery path. | Decision D-3. Until decided, cap Sui balances in the UI and warn before receiving. |
| T-3 | High | **Program upgrade authority** (Solana) and **treasury keys** are single keys. | Multisig (Squads on Solana; Stellar multisig signers on the paymaster and deployer accounts; Safe for EVM relayer funds). |
| T-4 | Med | **Email guardian on every chain.** If the email guardian is the only guardian with a threshold of 1, Klyro can recover every chain account. | Enforce threshold ≥ 2 when the email guardian is set, on-chain where possible and in the API everywhere. |
| T-5 | Med | **Relayer-only rules on EVM and Sui.** A user can sign outside Klyro; an attacker holding the passkey can too. | Label them as relayer rules (§6). For EVM, evaluate a modular account with on-chain policy (D-2). |
| T-6 | Med | **Device fan-out partial failure.** A removed (stolen) device may remain trusted on one chain. | Per-chain key sets in `chain_account_keys`; security page shows every mismatch; lock fans out first, before removal. |
| T-7 | Med | **Workers running twice.** Not every tick is proven idempotent under concurrent workers. | Audit each tick; `FOR UPDATE SKIP LOCKED` claims; one leader per tick via advisory lock; heartbeat table. |
| T-8 | Low | `contracts/starknet/.snfoundry_cache` files are tracked in git. | Ignore them. |

The previous review's findings (SR-0 to SR-15, Solana era) are not repeated here. They still apply to the
Solana adapter.

### 7.2 Controls to keep or add

- WebAuthn: origin and rp id checked off-chain; UP and UV flags and rp id hash checked on-chain; challenges are
  single-use in Postgres (`D9`); expiry 5 minutes.
- Replay: per-account nonce (Stellar uses Soroban nonces; Starknet and Solana have their own).
- Signature domain separation: §5.1 plus T-1.
- Session keys: one token, one optional recipient, a total, an expiry ≤ 30 days; voided by lock and recovery.
- **What never needs the user**: reading balances, deriving addresses, relaying an already-signed action,
  executing a recovery whose timelock passed, minting an attested CCTP message, refunds of failed provider
  orders. **What always needs the passkey**: every transfer, approval, settings change, device change, session
  key creation, recovery cancellation and unlock.
- Klyro servers never hold passkey private keys. Session-key secrets for recurring payments are encrypted at
  rest (`session_secret_enc`) and must move to KMS envelope encryption before launch.

### 7.3 Audit readiness checklist (Stellar first)

1. Freeze the account WASM; tag the commit; record the WASM hash deployed on mainnet.
2. Write a specification: every entry point, who may call it, every error, every storage key and TTL.
3. List invariants: limits can't be bypassed through `execute`, nested calls, `approve`, `burn`, or
   `transfer_from` paths; lock blocks every outgoing call; recovery replaces every key and voids sessions;
   joint signature authorizes only this account's payload.
4. Property tests for each invariant; coverage report.
5. Threat model (this section) and known issues list.
6. Deployment and upgrade runbook; key custody (multisig) documented.
7. Repeat for Starknet, Solana and any EVM module before mainnet.

---

## 8. Financial and regulatory risk assessment

**This section lists questions for qualified Nigerian legal and compliance advisers. It draws no legal
conclusions.** Financial flows must stay disabled in production until advisers have reviewed the operating
model.

| Activity | Why it needs assessment |
| --- | --- |
| Naira on-ramp and cash-out through Linq | Whether Klyro is acting as a virtual asset service provider, a payment service, or an agent of a licensed partner. Which party does KYC and transaction monitoring. |
| Holding USDC briefly (cash-out, CCTP route A, bridge out, bill payments, refunds) | Klyro's paymaster holds customer funds between payment and burn or payout. This may count as custody. Fund segregation and safeguarding expectations. |
| Cross-chain transfers for users and for Connect apps | Whether relaying and settlement for third parties is a regulated activity. |
| Naira settlement through Paycrest (dormant) | Same questions; the provider's own licensing. |
| KYC and AML | NIN checked by Linq only. Who is responsible for sanctions screening, transaction monitoring and suspicious activity reporting. Record retention. |
| Bills (VTpass) | Whether reselling airtime and bills for USDC needs any authorization. |
| Circle CCTP | Circle's terms for relaying CCTP messages. |
| Data protection | Nigeria Data Protection Act obligations for emails, phone numbers, contacts and IP hashes. |

Bodies the advisers will likely consider: SEC Nigeria, CBN, NFIU, and the Nigeria Data Protection Commission.
Deliverable: `docs/COMPLIANCE_REQUIREMENTS.md` (M-11), written with the advisers' input, listing each activity,
its owner (Klyro or partner), and its status.

---

## 9. Treasury and gas sponsorship architecture

### 9.1 What Klyro operates today

- Stellar paymaster `GCPX2AGL…OJ6WPPV`: pays fees, receives payments to Klyro, burns for CCTP, receives 1Click
  deliveries. Needs XLM and holds USDC.
- Stellar deposit account `GCYLOY36…25BI67`.
- EVM relayer `0xf6CC…4015`: same address on every EVM chain; mints CCTP. Needs native gas per chain.
- Sui sponsor key (`SUI_SPONSOR_SECRET`), Starknet relayer, Solana paymaster.

### 9.2 Treasury module (`backend/src/service/treasury/`)

- `treasury_wallets`: chain, network, address, role (paymaster, relayer, sponsor, deposit, settlement),
  asset, `warn_below`, `stop_below`, `daily_spend_cap`.
- Worker every 5 minutes: read balances through each adapter; write `treasury_snapshots`.
- Liabilities from existing tables: pending refunds, open CCTP transfers in `paid`/`burned`/`attested`,
  bridge-in `received` not yet credited, cash-outs paid but not settled, fees owed (`027`).
- Rules:
  - Below `warn_below`: alert (email and admin banner).
  - Below `stop_below`: the adapter reports `sponsor: none`. Prepare refuses sponsored actions with a clear
    message. CCTP already refuses when the relayer can't pay gas; this generalizes it.
  - Per-chain daily spend cap from `sponsorship_spend`.
- Daily report: balances, spend by chain and action, sponsorship cost against fee revenue, liabilities against
  USDC held.

### 9.3 Sponsorship policy

Replace the single `STELLAR_SPONSORED_PER_DAY` with `sponsorship_policies` rows (chain, network):
free actions per user per day, max sponsored fee per action, daily budget per chain, and conditions (new
accounts, risk score). The Solana-era `sponsor` budgets (`service/sponsor/sponsor.ts`) already implement
reservations under row locks; the policy table reuses that code.

Cost basis: record the **actual fee charged** per transaction (Stellar `feeCharged`, Sui `gasUsed`, Starknet
`actual_fee`, EVM `actualGasCost`) in `sponsorship_spend`, with the USD price at the time. Stellar's measured
figures: about 0.0012 XLM per payment and up to 0.75 XLM per new mainnet account (`Klyro-Stellar-Costs.pdf`).
Other chains: measure on testnet and early mainnet; do not assume.

### 9.4 Gas abstraction per chain

| Chain | Mechanism | Status |
| --- | --- | --- |
| Stellar | paymaster is the transaction source; user pays USDC fee in the same batch | Built |
| Sui | gas owner = sponsor (`setGasOwner`) | Built (devnet) |
| Starknet | relayer submits `execute_signed` and pays; AVNU paymaster (`gateway/avnu.ts`) is a candidate | Built, not deployed |
| Solana | paymaster as fee payer; vault-fee fallback (`D12`) | Built (devnet) |
| EVM | ERC-4337 paymaster (verifying paymaster, or ERC-20 paymaster for USDC) via a bundler provider | Not built (M-7) |

Users see fees in USDC where the chain's sponsorship is on. Where it is off, the review screen says the user
pays the network fee in the native token.

---

## 10. Cross-chain reliability assessment

### 10.1 CCTP (Stellar to EVM)

| Requirement | State | Gap |
| --- | --- | --- |
| Validate source burn | Burn tx recorded; unknown outcome goes to `requires_attention`, never retried | none in code |
| Validate attestation | Message checked against amount, recipient, destination domain | none in code |
| Validate destination mint | `completed` only after the mint confirms; nonce-used check before minting | none in code |
| No duplicate burn | claim before burn | none in code |
| No duplicate mint | destination nonce check; chain rejects reuse | none in code |
| Relayer gas | refused when the relayer can't pay | becomes a treasury rule (§9) |
| Reconciliation | daily ledger reconciliation | add on-chain check of every `completed` mint and every `refunded` refund |
| **Live proof** | **none** | one small mainnet transfer per enabled chain (M-10) |
| Custody window | Klyro holds USDC between payment and burn | regulatory question (§8) |

### 10.2 NEAR Intents 1Click

| Requirement | State | Gap |
| --- | --- | --- |
| Deposit tracking | per-order status from 1Click | check the origin transaction on its chain where Klyro can read it |
| Credit only real receipts | Stellar delivery tx checked for USDC actually received; `dest_tx` unique | none in code |
| Refunds | 1Click refunds to the sender's `refund_to` (bridge-in); refunds to Klyro are paid to the user once (bridge out) | test against a real refund |
| Timeouts | deadlines and `requires_attention` | alert on age |
| Minimums | about $100 refused by 1Click | the quote screen must refuse before payment (verify) |
| **Live proof** | **none** | one transfer each way (M-10) |

### 10.3 Provider integrations

| Provider | Webhook signature | Idempotency | Settlement proof | Live tested |
| --- | --- | --- | --- | --- |
| Linq | `/v1/webhooks/linq` (check the scheme against Linq's docs) | per order | Linq status plus reconciliation read-back | No |
| Paycrest | HMAC | per order | — | No (dormant) |
| Circle CCTP | none (polling Iris) | message nonce | mint on destination | No |
| NEAR 1Click | none (polling) | `dest_tx` unique | Stellar delivery tx | No |
| Soroswap | n/a | Stellar tx | on-chain result | Verify |
| VTpass | per their docs | request id | VTpass status | No |

Rule kept everywhere: **a provider's acceptance never completes an order**. Completion needs the on-chain
transaction or the provider's final paid status, confirmed by reconciliation.

Additions: a `provider_calls` audit table (request, response code, latency, redacted body hash) and a provider
health view in admin (§13).

---

## 11. Production deployment architecture

```
Vercel (frontend, admin)  ──HTTPS──▶  API (NestJS, 2+ instances, stateless)
                                         │
                       ┌─────────────────┼────────────────────────┐
                 Postgres 16 (managed,   Redis (managed;          Worker (1 instance first; leader
                 PITR backups, replica)  cache + rate limits)     election before scaling)
                                         │
                      KMS (paymaster, relayer, email guardian, session-key envelope keys)
                      RPC: 2 providers per chain, failover in each adapter
                      Logs (JSON, redacted) · metrics (Prometheus format, utils/metrics.ts) · errors (Sentry or similar)
```

- **Separate the worker from the API.** Set `WORKERS=0` on API instances. The `/v1/cron/tick` path stays for
  development only.
- **Backups:** point-in-time recovery; a restore drill before launch; recovery point and time targets written
  down.
- **Migrations:** forward-only, run as a release step before new code; each one reviewed for locking on large
  tables.
- **RPC failover:** each adapter gets an ordered list of endpoints with health checks.
- **Admin access:** staff roles already exist (`016_admin`, staff audit interceptor). Add MFA (passkey) for staff
  and a role for kill switches.
- **Fault isolation:** a chain adapter error is caught at the adapter boundary and marks that chain
  `unavailable`. It never fails `/me` or the portfolio.
- Hosting candidates (decision D-5): Fly.io, Render or Railway for the API and worker; managed Postgres with PITR.

---

## 12. Database migration plan

All additive. No existing column is renamed or dropped. Every existing API keeps its shape.

| Migration | Change |
| --- | --- |
| `052_identities.sql` | `identities` (id uuid, created_at, status, locked_at). `identity_passkeys` (identity_id, public_key, credential_id, rp_id, label, status, added_at, revoked_at). Add nullable `identity_id` to `stellar_accounts`, `starknet_accounts`, `accounts` (Solana). Backfill: one identity per `stellar_accounts` row; passkeys from `stellar_devices`; Starknet linked through `wallet`. |
| `053_chain_accounts.sql` | `chain_accounts` (identity_id, chain, network, address, controller, status, deployed_at, last_error, unique (identity_id, chain, network)). `chain_account_keys` (chain_account_id, public_key, status, tx_hash). Backfill Stellar and Starknet rows; Sui and EVM rows derived from the first passkey. |
| `054_chain_registry.sql` | `chains` (chain, network, enabled, suspended_reason, updated_by) for kill switches. |
| `055_treasury.sql` | `treasury_wallets`, `treasury_snapshots`, `sponsorship_policies`, `sponsorship_spend`. |
| `056_provider_calls.sql` | `provider_calls`; `worker_heartbeats`. |
| later | extend `contacts_chain_check` and `payment_intents` checks per new chain, as `048` and `049` did. |

Sessions: add nullable `identity_id` to the Stellar session table; new sessions set it; old ones resolve through
`stellar_accounts.identity_id`. Each migration is tested on a copy of production data before release.

---

## 13. Implementation roadmap (milestones)

Each milestone is independently testable and shippable. Order follows risk first, then the brief's chain
priority.

| # | Milestone | Scope | Done when |
| --- | --- | --- | --- |
| **M-1** | **Close T-1 (blind challenges)** | Login domain separation (client and server). Client-side decode and challenge recomputation for Stellar and Sui in `sdk/` and `frontend/src/lib/stellar.ts`. | Tests: a substituted payload, and a payload passed as a login challenge, are both refused by the client. |
| M-2 | Identity and chain account registry | Migrations 052–054; `IdentityService`; `/v1/me/accounts`; backfill; sign-up writes identity and derived accounts; no UI change yet | Backfill on a production copy; every existing test passes; new registry tests |
| M-3 | Adapter interface and capability profiles | `backend/src/chains/` wrapping existing services; `GET /v1/chains`; offline EVM CREATE2 derivation | Each adapter's contract tests; derivation equals the on-chain factory result (live read) |
| M-4 | Unified wallet UI | Accounts list with lifecycle states; capability-driven screens; features hidden where unsupported | Browser E2E with virtual authenticator |
| M-5 | Starknet on Sepolia | Cairo 2.12 build; deploy factory; extend joint signing; device fan-out | Sepolia transactions recorded in `docs/evidence` |
| M-6 | Sui decision D-3 implemented on testnet | multisig or Move account; migration path for existing native addresses | Testnet recovery executed |
| M-7 | EVM send on Base Sepolia | bundler and paymaster provider; CBSW userOps; then CCTP inbound (Base to Stellar) | Sepolia userOp and CCTP inbound recorded |
| M-8 | Treasury and sponsorship | §9 tables, worker, alerts, policies, admin pages, kill switches | Low-balance test stops sponsorship on one chain only |
| M-9 | Capability test matrix | generated from adapter `verified` fields and test tags; published in `docs/` | Matrix shows test evidence per cell |
| M-10 | Live proofs | one small mainnet CCTP transfer per enabled chain; one 1Click each way; Linq sandbox; VTpass sandbox | tx hashes in `docs/evidence` |
| M-11 | Production infrastructure | hosting, PITR, KMS for all keys, multisigs, logs, error tracking, alerting, worker leader election | restore drill; failover drill |
| M-12 | Audit preparation | §7.3 checklist for Stellar; external audit booked | auditor engaged |
| M-13 | Solana | off `legacy` flags as an adapter; mainnet only after audit and secp256r1 verification | devnet E2E through the adapter |
| M-14 | Compliance document | §8 with advisers | signed off by advisers |

### M-1 status (2026-12-10): done

- **Sign-in:** the passkey signs `sha256("KLYRO_LOGIN_V1" || nonce)`, computed on the device, for Stellar
  sign-in, Stellar discover, and the Solana `session` and `lookup` challenges.
- **Stellar payloads:** `@klyro/sdk/verify/stellar` recomputes the payload from the authorization entry and
  checks every call against the action the device sent: recipient, amount, asset, swap pair and minimum,
  every settings argument, no settings change smuggled into a payment, fees only to Klyro's address and
  capped. It runs before passkey signing, wallet PIN and tap-to-pay session signing, payment-link claims,
  and phone approvals.
- **Sui:** `@klyro/sdk/verify/sui` recomputes the challenge and checks sender, sponsor-paid gas, the command
  shape, the recipient and the amount, and the coin type against Mysten's public full node.
- **Tests:** `backend/test/stellar/client-verify.test.ts` (13) and `client-verify-sui.test.ts` (6) build
  payloads with this backend's own builders and stellar-sdk's `authorizeEntry`. Seventeen deliberate breaks
  of the checks were each caught. Full Stellar suite: 161 passed, 34 skipped (they need live keys or
  networks). Solana suite: 285 passed, 34 skipped, plus one stale test fixed (`serverless.test.ts` worker
  list).

Remaining limits:

1. **Starknet payloads are not checked on the device.** Starknet is not deployed. Joint changes started
   from a computer and approved on a phone are refused, because the phone has no Stellar part to check.
   Both are planned for M-5.
2. **The review screen still shows the server's preview text.** The checker returns the decoded outflows and
   fees, but the screen does not show them yet. The check refuses any mismatch with the action the device
   sent, so the summary can mislead only about details the action does not fix (the swap router).
3. **Phone approvals check against the action the computer filed through the server.** A compromised
   server could file a different action. The phone shows what it signs only through the server's preview.
4. **Testnet fee address** comes from `VITE_STELLAR_FEE_COLLECTOR`, else from the server. On mainnet it is
   pinned in the app.
5. **Not tested in a real browser.** The bundle builds (two lazy chunks of about 32 KB gzipped each) and
   the bundled checker runs without Node's `Buffer`. The browser E2E was not run.
6. **Older app versions** keep signing the server's `challenge` until they reload. The frontend ships with
   the backend, so this lasts until the next page load.

### M-2 status (2026-12-10): done

- **Tables:** `identities`, `identity_passkeys` (with `alg`, COSE -7 today, for §16), `chain_accounts` (lifecycle
  `derived → registered → active`, plus `suspended` and `unavailable`) and `chain_account_keys`. Migrations
  `052_identities.sql` and `053_chain_accounts.sql` are additive. The only change to an existing table is a
  nullable `stellar_accounts.identity_id`.
- **Backfill:** one identity per existing Stellar account, keeping its creation time. Passkeys come from
  `stellar_devices` (removed devices are `revoked`), and Stellar and Starknet chain accounts come with their keys.
- **Kept in step by triggers** on `stellar_accounts`, `stellar_devices` and `starknet_accounts`. Sign-up,
  device add and remove, recovery and account deletion all update the identity without changes to those
  code paths. Deleting the account deletes the identity and everything under it.
- **Service:** `service/identity.service.ts` provisions the Sui account (native address of the creating
  passkey) at sign-up and on read, each chain on its own so a failure never blocks sign-up. It checks
  Stellar deployment on-chain, at most once a minute per account.
- **API:** `GET /v1/me/accounts` (signed in) returns the identity, its passkeys and every chain account with
  status, key counts and whether this deployment runs that chain. Nothing existing changed.
- **Tests:** `backend/test/stellar/identity.test.ts` (7) runs the migrations up to 051 on a separate database,
  writes data the way the app did, then checks the backfill, the triggers, Sui provisioning, the endpoint and
  deletion. Four deliberate breaks of the triggers were each caught. Stellar suite: 168 passed, 34 skipped.

Deviations from §12, and what is left:

1. **`chains` (kill switches) moved to M-3**, where the adapters read it. Nothing would read it in M-2. Done in M-3.
2. **EVM rows moved to M-3.** Today's EVM address takes an RPC call. M-3 derives it offline (CREATE2). Done in M-3.
3. **Solana legacy accounts are not linked** (`accounts.identity_id` not added). They are a separate devnet
   registry; they join at M-13.
4. **Sessions still map to the Stellar address.** The identity is one join away (`stellar_accounts.identity_id`).
   Moving sessions to the identity waits until a chain other than Stellar can sign in on its own.
5. **Starknet keys after creation are not tracked.** Only the creating key is recorded for Starknet. Key
   changes on Starknet are recorded when device fan-out lands (M-5).
6. **No UI yet.** M-4 builds the accounts screen on this endpoint.

### M-3 status (2026-12-10): done

- **Adapters:** `backend/src/chains/` registers one adapter per chain and network this deployment runs:
  Stellar, Starknet, Sui, EVM (Base and Base Sepolia), the legacy Solana program, and watch-only chains
  (Bitcoin, Tron, Aptos, BNB, Arbitrum, Polygon, Optimism, Avalanche). Each has a profile:
  - **controller:** what controls the account;
  - **capabilities:** `onchain`, `relayer` or `none` for each rule;
  - **verified:** `live`, `testnet`, `local` or `unverified` for each capability;
  - **`pqSigning: none`** (§16).

  Profiles state today's facts, not the §6 target. For example, Sui has no second device, recovery or limits
  (`none`), and EVM cannot send (`send: none`). An adapter also gives offline derivation, deployment checks and
  balances, wrapping the existing code.
- **Offline derivation:**
  - **EVM:** CREATE2 over the factory's init-code hash. The factory and the hash are the same on Base, Base
    Sepolia, Ethereum, Arbitrum, Optimism, Polygon, Avalanche and BNB (read 2026-12-10).
  - **Stellar:** the factory's contract-id preimage.

  Both equal the factories' own answers (`getAddress`, `address_of` on mainnet) for random keys. The live test
  runs with `EVM_LIVE=1`.
- **Kill switches:** `054_chain_registry.sql` adds `chains`. Staff set a switch with
  `POST /v1/admin/chains/:chain/:network {enabled, reason}`, and the audit log records it. A paused chain
  refuses every prepare and submit: Stellar (passkey, wallet PIN), Starknet (passkey, session key), Sui, and
  joint confirmations. A joint confirmation is checked whole before any part is consumed, so a paused second
  chain never leaves the first sent alone. Reads keep working. Switches are cached for 10 s per instance.
- **API:** `GET /v1/chains` returns every profile with `enabled` and `pausedReason`. In `GET /v1/me/accounts`,
  `available` is now false for a paused chain.
- **Identity:** provisioning and deployment checks go through adapters. Every identity gets EVM rows
  (`derived` until code is deployed at the address, then `active`).
- **Tests:**
  - `test/stellar/adapters.test.ts`: 7 tests, plus 1 live test.
  - `identity.test.ts`: now 9 tests. EVM reads go to a stub, never to a public RPC.
  - Eight deliberate breaks were each caught: the Sui check removed, the joint check removed, the switch
    ignored, the switch cache never cleared, the CREATE2 prefix changed, the Stellar salt changed, EVM never
    refreshed, and a pause not shown.
  - Stellar suite: 177 passed, 35 skipped.

Deviations and what is left:

1. **Prepare and submit stay in each chain's service.** The adapter interface does not yet have `prepare`,
   `submit`, `status` or `estimateFee` (§3.1). Adding them before they wrap working code would be placeholders.
   They come with M-7 (EVM send), which is the first new send path.
2. **The pause checks on Stellar and Starknet have no direct tests.** The Sui and joint checks are tested; the
   Stellar and Starknet checks are the same one-line call, but this deployment's tests do not configure those
   chains' send paths.
3. **The Solana relayer (`/v1/relay`) is not paused by the switch.** It is the legacy devnet path (D-7), and it
   rejoins at M-13.
4. **Existing sign-up still derives the Stellar address over RPC.** Switching it to the offline formula is a
   behaviour change. It waits for a release in which the two are compared in production logs.
5. **Starknet derivation is offline but not checked against a deployed factory**, because none is deployed yet.
6. **Profiles are code, not data.** Changing what a chain can do is a code change with tests, by design. Only
   the on/off switch is data.

### M-4 status (2026-12-10): done

- **Accounts list:** `/app/networks` opens with "Your accounts on every network"
  (`frontend/src/components/ChainAccounts.tsx`), drawn from `GET /v1/me/accounts` and `GET /v1/chains`. Each
  chain account shows:
  - its address and lifecycle (Address ready, Ready to receive, Active, Paused by Klyro, Not running here,
    Suspended, Unavailable);
  - what controls it and its key count;
  - "Receive only" where the chain cannot send;
  - "What protects this account", grouped by where each rule holds: enforced by the account itself, checked by
    Klyro only when you send through Klyro, or not available on this network.

  The list asks for the server sign-in only when the person taps "Show my accounts", so opening the page never
  prompts for a passkey.
- **Capability-driven screens:** `frontend/src/lib/capabilities.ts` holds the profiles and the wording.
  - **Sui panel:** it hides its send form when Sui cannot send or is paused, and says why. Its protection text
    now comes from the profile.
  - **Base panel:** it takes its send wording from the profile.
- **Fixed a false claim.** The Sui panel said "Limits, lock and allowlist apply on Sui only to transactions Klyro
  sponsors". `sui.service` checks none of them, and now the panel says so.
- **Paused chains fail fast.** The API client no longer retries a `503 chain_paused` for about 20 seconds; it
  shows the reason at once.
- **Browser E2E:** `frontend/e2e/accounts.e2e.ts` (`npm run e2e:accounts -w frontend`).
  - **Setup:** the real frontend and backend, Postgres and Redis, Stellar testnet (the wallet is created by the
    testnet factory) and Sui testnet. It runs in Playwright Chromium with Chrome's virtual WebAuthn
    authenticator.
  - **Checks:**
    - the rows and their lifecycle;
    - the protection wording on Stellar and Sui;
    - that the Sui panel's old claim is gone;
    - that a staff pause shows as "Paused by Klyro" and removes the Sui send form;
    - that resuming brings the form back.
  - **Result:** passed. Screenshots and `evidence.json` are in `docs/evidence/accounts-ui/`.

Limits:

1. **The E2E runs as a phone** (mobile Chromium). On a computer Klyro asks for a phone passkey over hybrid
   transport, which a virtual authenticator cannot provide. The desktop layout of this panel was not driven by
   the test.
2. **A virtual authenticator is not hardware.** No physical device or synced passkey was tested.
3. **Only `/app/networks` is driven by profiles.** Pay to a Starknet address, Receive on Starknet and the
   Stellar-only features (cash-out, bills, automations) still decide from their own configuration. A paused
   chain still refuses there (`503 chain_paused`, shown as an error), but the form is not hidden in advance.
4. **The new Stellar account showed "Ready to receive"** within the first minute. Its on-chain status is checked
   at most once a minute, so it turns Active on a later visit.
5. **No new UI to add devices per chain.** Device fan-out comes in M-5.

Phases 6 and 7 of the brief (more chains, public launch) start after M-11, M-12 and M-14. New chains start as
`watch_only` adapters and are promoted only with testnet evidence.

---

## 14. Files, contracts and tables affected

| Area | Files |
| --- | --- |
| Identity | new `backend/src/service/identity/`; `service/stellar/wallet.ts` (sign-up, discover); `service/auth/challenges.ts`; `controller/accounts.controller.ts` |
| Adapters | new `backend/src/chains/{types,registry,stellar,starknet,sui,evm,solana,watch}.ts`; wraps `service/stellar/*`, `service/starknet/*`, `service/sui.service.ts`, `service/evm.service.ts`, `gateway/{evm,base,sui,starknet,chains,joint}.ts` |
| Treasury | new `backend/src/service/treasury/`; `service/workers.ts`; `service/sponsor/sponsor.ts` |
| Client signing | `sdk/src/` (decoders, challenge recomputation); `frontend/src/lib/stellar.ts`, `frontend/src/lib/passkey.ts` |
| UI | `frontend/src/pages/app/{Portfolio,Security,ReceiveStellar,CrossChain,AppShell}.tsx`; `components/StellarReview.tsx` |
| Admin | `admin/src/pages/*` (chains, treasury, providers, kill switches). **Note:** `admin/` has uncommitted user work that must be committed or stashed by the user first. |
| Contracts | `contracts/starknet` (Cairo 2.12 build, deploy); possibly a Sui Move package (D-3); none for EVM if CBSW is kept (D-2); Stellar unchanged until audit findings |
| Tables | new: `identities`, `identity_passkeys`, `chain_accounts`, `chain_account_keys`, `chains`, `treasury_wallets`, `treasury_snapshots`, `sponsorship_policies`, `sponsorship_spend`, `provider_calls`, `worker_heartbeats`. Altered (nullable column only): `stellar_accounts`, `starknet_accounts`, `accounts`, Stellar sessions |
| APIs | new: `GET /v1/chains`, `GET /v1/me/accounts`, treasury and kill-switch admin routes. Changed: sign-in challenge format (versioned; old clients get the old format until a cut-off date) |

---

## 15. Decisions needed

| # | Decision | Recommendation |
| --- | --- | --- |
| D-1 | Start with M-1 (blind challenges) before the identity work? | Yes. It is a security gap on mainnet today. |
| D-2 | EVM account: keep Coinbase Smart Wallet (addresses already shown to users; no on-chain limits or recovery), or move to a modular account (Kernel or Safe with a passkey validator; on-chain policies; **new addresses**)? | Keep CBSW for M-7 with relayer-enforced limits, clearly labelled. Revisit after Stellar's audit. |
| D-3 | Sui: keep native single-key addresses, or move to a multisig or Move account that supports several devices and recovery (new addresses, sweep from the old one)? | Move to multi-key before mainnet. Until then, keep Sui on testnet. |
| D-4 | Which EVM chains first for sending? | Base only (CCTP's enabled chain), then Arbitrum and Optimism. |
| D-5 | Hosting provider and region for API, worker and Postgres. | Your choice; requirements in §11. |
| D-6 | Bundler and paymaster provider for EVM (Coinbase CDP, Pimlico, Alchemy). | Pick by sponsored-gas pricing and EntryPoint v0.6 support. |
| D-7 | Solana: keep as a priority chain or pause until the others ship? | Pause after M-3 wraps it; resume at M-13. |

| D-8 | Post-quantum: build crypto agility now (§16), and PQ signing only when authenticators and chains support it? | Yes. Do not claim post-quantum security before then. |

---

## 16. Post-quantum readiness

### 16.1 Where Klyro stands

Every signature Klyro relies on uses elliptic curves: P-256 passkeys, Ed25519 (Stellar, Solana, Sui sponsor,
session keys, guardians), secp256k1 (EVM relayer) and the Stark curve (Starknet sessions). A large enough
quantum computer running Shor's algorithm breaks all of them. **Klyro is not post-quantum secure today, and no
part of this plan can make it so on its own.** Two outside pieces are missing:

1. **Authenticators.** Passkeys on phones, laptops and security keys sign with ES256 (P-256). COSE algorithm
   identifiers for ML-DSA (FIPS 204) are being drafted, but shipping platform authenticators do not offer them.
   **Verify** the state of WebAuthn PQ support at each review.
2. **Chains.** None of Klyro's chains verifies ML-DSA, SLH-DSA or Falcon signatures natively today, as far as
   this review found. Proposals exist (for example precompile EIPs on Ethereum, Falcon in Algorand). **Verify**
   per chain before planning on any of them. Verifying a PQ signature in contract code would cost far more than
   P-256, and may not fit Soroban's or Solana's compute limits.

Funds at an address whose public key has never appeared on-chain are safer than those whose key is public.
Klyro's smart accounts publish the passkey public key at deployment, so this does not help them.

### 16.2 What Klyro can do now: crypto agility

The goal is that switching to a PQ algorithm later is a key rotation, not an address change or a rewrite.

| Change | Where | Milestone |
| --- | --- | --- |
| Store an `alg` field (COSE id) on every key: `identity_passkeys`, `chain_account_keys` | migrations 052, 053 | M-2 |
| Version every challenge domain (`KLYRO_LOGIN_V1`, `KLYRO_JOINT_V1`, `KLYRO_SN_V1`) so a V2 can name a new algorithm | backend, SDK, contracts | M-1 |
| Account contracts keep the signer type as an enum (Stellar's `Signature` already is) and stay owner-upgradable, so a PQ signer type can be added by upgrade without moving funds | contracts | audit scope |
| Adapter profiles declare `pq_signing: none | hybrid | native` | `backend/src/chains/` | M-3 |
| Device fan-out (§2.2) is the rotation path: add a PQ key, then remove the P-256 key, per chain | identity service | M-5 on |

### 16.3 What Klyro can do now: data in transit and at rest

"Harvest now, decrypt later" applies to data Klyro stores and sends, even before signatures are at risk.

- **TLS:** serve the API and frontend with hybrid key exchange (X25519MLKEM768), which current browsers and
  some CDNs and load balancers already support. **Verify** with the chosen host (D-5).
- **Secrets at rest:** session-key secrets, provider credentials and backups use symmetric encryption (AES-256),
  which is not broken by Shor's algorithm. Keep 256-bit keys. KMS envelope encryption (§7.2) covers this.
- **Provider and webhook signatures:** HMAC-SHA256 is symmetric and stays acceptable.

### 16.4 Later, when the pieces exist

1. **Hybrid signing:** an account requires both a P-256 passkey signature and a PQ signature for each action,
   once a PQ authenticator or a PQ software key in secure hardware is available.
2. **Per-chain migration:** each chain account adds a PQ signer by upgrade (or the chain's native mechanism)
   and retires the elliptic-curve key. Chains that cannot verify PQ signatures stay marked as such.
3. **Operator keys first:** the paymaster, relayer, guardian and upgrade keys are under Klyro's control, so they
   can move to PQ (or hybrid) schemes as soon as each chain accepts them, before user passkeys can.

Until then, the product must not describe Klyro as quantum-resistant or quantum-safe.

---

After approval, Milestone M-1 starts. Each milestone report will list what changed, files, decisions, database
changes, security implications, tests run and their actual results, and remaining limits.
