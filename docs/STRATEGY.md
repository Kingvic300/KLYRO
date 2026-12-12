# Klyro strategy: audit, positioning and roadmap

December 2026. Written before any major change, as the master prompt asks. Every claim about Klyro comes from the code or the live API (`api.klyro.usestakesync.xyz/health`, `/v1/chains`). Every claim about other companies comes from the linked source. Anything not confirmed is marked **Unconfirmed**.

## 1. The short version

**Klyro should be the dollar account a Nigerian earner actually owns.**

- Get paid in USDC from any chain a client uses.
- Hold it in a passkey wallet that only you control, with limits and guardians.
- Cash out to a Nigerian bank, or pay bills, when you need naira.
- Let rules split each payment as it arrives: savings, spending, tax.

Most of this already exists in the code. The work is to make it reliable on mainnet, cut what doesn't serve it, and say it clearly.

**What to defer:**
- **Investments.** No legal route yet for a self-custodial app to distribute securities in Nigeria. Treat it as a later partnership experiment.
- **New chains.** Five or more chains run by a two-person team is the current main risk.

## 2. Deliverable 1: audit of what exists

### What Klyro is today

| Area | State in code | Live state |
|---|---|---|
| Passkey smart account on Stellar (Soroban) | Built. Covers limits, allowlist, lock, session keys, guardians, batch and joint signing. | Mainnet enabled. The chain registry marks most capabilities "verified: testnet" and only `derive` as "live". |
| Naira in and out (Linq) | Built (`ngn.service.ts`, `NairaAccount`). Fees: 0.2% onramp, 0.5% cash-out. Limits: ₦5M buy, ₦500k cash-out. | `features.linq: true` |
| Paycrest cash-out | Gateway exists (`gateway/paycrest.ts`) | `PAYCREST_ENABLED` defaults to false |
| Bills | Built. Providers are Linq, VTpass or mock. | Linq is the production default when it's enabled |
| Stellar swaps | Built. Fee 0.2%. | `features.swap: false` on `/health`. **Unconfirmed** whether this means swaps are off. |
| Money in from other chains (NEAR Intents) | Built (`stellar/bridge-in.ts`) | `STELLAR_BRIDGE_ENABLED` defaults to false. No mainnet run on record. |
| Money out to EVM chains (Circle CCTP) | Built for 9 chains | `CCTP_ENABLED` defaults to false. Only Base is configured. No mainnet run on record. |
| Automations | Built: `split_incoming`, `sweep_above`, `price_trigger`. Each runs on a session key capped by the account contract. | Live with the account |
| Pay links, requests, split, recipients, statement, receipts | Built | Live |
| Sui | Passkey multisig | Send verified on testnet only. No limits, recovery or lock. |
| Base / EVM | Address derive and balances only | Watch-only in practice |
| Bitcoin, BNB | Watch-only | Balance unverified |
| Starknet | Cairo contracts and 6 tests | Not deployed |
| Solana | Devnet program from the first version | Legacy |
| Developer API, SDK, Connect | Built: API keys, billing, console | Live |

### What should be removed or simplified

1. **13 dead page files, about 2,360 lines.** These are left over from the Solana version, and their routes only redirect: `Earn` (SOL staking), `Dapps`, `Names`, `Tokens`, `Activity`, `Overview`, `Send`, `Receive`, `Controls`, `Sessions`, `Recovery`, `Directory`, `Naira`. Delete them.
2. **CI is red.** 13 of the last 15 `ci` runs failed at "Backend tests". Deploys go out anyway. Make it green and make deploy depend on it (issue #16).
3. **Chain sprawl.** Four chain stacks are in different states (Stellar, Sui, Starknet, Solana), plus watch-only chains. Each one adds signing, fee, recovery and support work. None except Stellar has the safety features that are Klyro's selling point.
4. **Developers in the consumer menu.** The API is a real side business, but a person paying a bill doesn't need it. Move it to the footer and `/console`.
5. **Fee rules that differ by path.** There are about six fee settings (`CCTP_FEE_BPS`, `STELLAR_BRIDGE_FEE_BPS`, `STELLAR_SWAP_FEE_BPS`, the cash-out fee, the onramp fee, the flat cross-chain fee). Show one clear fee line on every review screen. The code mostly does this already; check each flow.
6. **Config drift.** `STELLAR_SPONSORED_PER_DAY` is 0 in `config.ts` but 3 in `.env.example` and the docs (issue #4).

### What I could not audit

- Real usage: users, funded accounts, transaction counts. These are behind admin auth. Pull them from the admin console before choosing between the options below; they decide more than this document does.
- Whether Linq's production volume is real money or a pilot.

## 3. Deliverable 2: positioning

**Primary customer: Nigerian freelancers and remote workers paid in dollars.** They meet a real problem every month: a client pays, and they must turn that into money they can hold safely and spend in naira.

### How they solve it now

| Option | What it costs them |
|---|---|
| Custodial USD apps: [Cleva](https://www.getcleva.com/blog/cleva-vs-grey-vs-raenest-which-usd-account-is-best-for-nigerian-freelancers-in-2026), [Raenest](https://www.raenest.com/blog/best-usd-account-for-nigerian-freelancers-in-2026-raenest-vs-cleva), Grey | Deposit fees around $1 or 0.8%, and conversion around 0.5%. You hold an IOU from the app. |
| Exchanges: Busha, Quidax | Custodial, with trading-first apps. [Yellow Card shut its retail app and went B2B-only from January 2026](https://www.intellinews.com/nigeria-s-yellow-card-to-shut-retail-platform-shift-fully-to-b2b-stablecoin-payments-409617/), which leaves retail users looking for a new home. |
| MetaMask, Trust, Phantom | Self-custody, but with seed phrases, gas tokens and no naira. |

### The gap Klyro can own

A dollar balance that is not an IOU, with no seed phrase, and naira one tap away.

Klyro's real differentiator is that the account contract itself enforces:
- spending limits,
- an allowlist,
- an emergency lock,
- guardian recovery,
- and automation rules capped by session keys.

Custodial apps can't offer "nobody, including us, can move your money past your limits". Seed-phrase wallets can't offer recovery without a seed phrase.

**Promise:** *Your dollars, your rules, naira when you need it.* This maps to the prompt's Control, Movement and Growth:
- **Control:** the contract and guardians.
- **Movement:** receive from any chain, cash out to any Nigerian bank.
- **Growth:** later, a yield product chosen carefully.

### Where I disagree with the prompt

- **Multichain is not the pitch.** It's plumbing for one job: accept USDC from whatever chain the client uses and land it in one balance. Users should never pick a chain unless they want to.
- **Investments are not the pitch either.** See section 5.
- **Charcoal, navy and cyan:** don't switch. Klyro shipped persimmon on purpose to stand apart from Veil, which uses navy and teal on the same Stellar ecosystem. Keep the current palette and apply the prompt's other rules: fewer cards, less noise, plain words.

## 4. Deliverable 3: competitors

| Product | Audience | Strength | Weakness Klyro can use | Klyro can do better at |
|---|---|---|---|---|
| Cleva / Raenest / Grey | Nigerian freelancers | Real US account numbers (ACH, wire); Upwork and Payoneer flows | Custodial; per-deposit fees | Self-custody, contract-enforced limits, cheap USDC receipt |
| Busha / Quidax | Nigerian crypto users | [SEC Approval-in-Principle](https://techcabal.com/?p=151501), naira rails | Custodial exchange; trading-first UX | Everyday money UX; owning your keys |
| Yellow Card | Now B2B only | Licensing progress ([ARIP, Sept 2026](https://thisdaylive.com/2026/09/10/coy-gets-secs-arip-recognition)) | Left retail | Could become a *supplier* (B2B rails), not a rival |
| MetaMask / Trust / Phantom | Global crypto users | Brand, chain coverage | Seed phrases, gas, no naira | Passkeys, sponsored fees, naira |
| Blockchain.com / Bitget (tokenized US stocks via [Ondo in Nigeria](https://techcabal.com/2025/10/20/blockchain-com-tokenised-us-stocks/)) | Nigerian investors | Already selling tokenized stocks | Custodial; regulatory exposure | Don't compete here yet |
| Hisa (formerly [Chaka](https://apps.apple.com/ke/app/hisa/id6760774430)) / Bamboo / Trove | Nigerian investors | SEC licensed; NGX and US stocks | Separate apps | Possible partner later |

**What Klyro should not rebuild:**
- **A US bank account number.** Cleva and Raenest have bank partners for that. Klyro wins on USDC, not ACH.
- **A trading app.** Exchanges already do it.

## 5. Deliverable 4: feature decisions

Key: **Core** = build or harden now · **Supporting** = keep, don't grow · **Experiment** = time-boxed test · **Defer** / **Reject**.

| Feature | Problem it solves | Status | Decision | Success metric |
|---|---|---|---|---|
| Passkey account, limits, guardians, lock | Self-custody without seed phrases | Built | **Core: prove on mainnet** | 100% of mainnet capabilities marked "live" in `/v1/chains` |
| Receive USDC from other chains into one balance (NEAR Intents in) | Clients pay on Base, Solana or Ethereum | Built, off | **Core: enable after a mainnet run** | Inbound completion ≥ 98%, median < 5 min |
| Naira cash-out (Linq, plus Paycrest as a fallback) | Paying rent and bills in naira | Linq live | **Core: add a second provider** | Cash-out success ≥ 98%; time to bank |
| Naira top-up | Starting from naira | Built | **Core** | Completion rate |
| Income split rule (`split_incoming`) | "Each time I'm paid, put 30% aside" | Built | **Core: make it the hero feature** | % of funded accounts with a rule |
| Transaction states and reconciliation | Stuck or failed cross-chain transfers | Partly built | **Core** | Zero unreconciled orders older than 24h |
| Send USDC out to EVM (CCTP) | Paying someone on Base or Ethereum | Built, off | **Supporting: enable after a mainnet run** | Success rate |
| Stellar swap | Rarely needed if USDC is home | Built | **Supporting** | Usage; remove if < 5% of actives |
| Bills: airtime, data, electricity, TV | Weekly naira spending | Built | **Supporting** | Repeat use per month |
| Pay links, requests, split, receipts | Getting paid by people, not just platforms | Built | **Supporting** | Links paid |
| Dollar rate page | Checking the rate | Built | **Merge into Home or cash-out** | n/a |
| USD yield (tokenized T-bill or stablebond on Stellar) | Dollars losing value to inflation, but less than naira | None | **Experiment, after legal advice** | Opt-in rate; a hold of ≥ 30 days |
| Naira money market fund via a licensed partner ([Cowrywise Embed](https://developers.cowrywise.com/reference): mutual funds live, T-bills "coming soon") | Naira savings | None | **Experiment, Phase 4** | Partner signed; first 100 investors |
| NGX and US stocks, ETFs | Long-term investing | None | **Defer**: needs a licensed partner (Hisa/Chaka-type), user KYC, and SEC clarity | n/a |
| Distributing tokenized US stocks ([Ondo](https://techcabal.com/2025/10/20/blockchain-com-tokenised-us-stocks/), [Dinari](https://docs.dinari.com/docs/restrictions)) | Same | None | **Reject for now**: under [ISA 2025 digital assets are securities](https://nairametrics.com/2025/04/04/isa-2025-nigeria-formally-recognizes-cryptocurrency-as-securities-in-new-sec-act-2025/); distributing them likely needs registration. Dinari's support for Nigeria is **Unconfirmed**. | n/a |
| Sui, Starknet, Solana, Bitcoin, Monad, Cardano accounts | Few users ask for a chain; they ask to get paid | Mixed | **Defer.** Keep Sui watch and receive. Pause Starknet and Solana work. Don't start Monad or Cardano. | n/a |
| Merchant payments | Shops taking USDC | Built (`merchants`) | **Defer** promotion until consumer flows are reliable | n/a |
| Developer API, SDK, Connect | Revenue from apps | Built | **Supporting, separate surface** | API revenue |
| Old Solana pages, SOL staking, dapp browser | None | Dead code | **Remove** | n/a |

## 6. Deliverable 5: architecture

**Keep the modular monolith** (one NestJS app, Postgres and Redis). Two people don't need microservices. The boundaries already exist and should be made explicit:

```
identity/auth ─ accounts (Stellar contract) ─ chains/adapters.ts (per-chain signing)
                      │
   money movement:  ledger ─ orders state machine ─ providers
                      │                              ├─ ramps: Linq, Paycrest   (one RampProvider interface)
                      │                              ├─ routes: NEAR Intents, CCTP (one RouteProvider interface)
                      │                              └─ bills: Linq, VTpass      (already switchable)
   automation:  rules → session keys (contract-capped) → workers.ts
   cross-cutting: audit log, idempotency interceptor, webhooks (signed), notify
```

**Changes worth making:**

1. **One order state machine** for every external flow (ramp, route, bill): `quoted → submitted → processing → completed | failed | refunded | needs_attention`, with a reconciliation worker that re-queries the provider for anything not final after N minutes. Today each service has its own status handling. **Unconfirmed** how much they share: check `service/ledger` and `workers.ts` first.
2. **A provider interface per kind**, so adding Paycrest next to Linq doesn't touch the wallet. `BILLS_PROVIDER` already works this way; copy that pattern for ramps and routes.
3. **Chains:** keep `chains/adapters.ts` and its capability registry, which is good design because it reports what is verified. Make the UI read it, so a chain with `limits: none` never looks as safe as Stellar.

### Security and compliance

What's already in place:
- Contract-enforced limits.
- Session keys for automation.
- Signed webhooks.
- An idempotency interceptor.
- A staff audit interceptor.

What's missing:
- An external audit of the Soroban contracts. Required before marketing to people's savings.
- Sanctions screening on cash-out recipients. **Unconfirmed** whether Linq does this.
- A written legal opinion on whether Klyro is a VASP under ISA 2025:
  - The fee-taking swap and ramp routing are the risk.
  - [ARIP](https://www.mondaq.com/nigeria/fin-tech/1726098/how-to-register-and-obtain-license-as-a-virtual-assets-service-provider-vasp-in-nigeria) is the entry route.
  - Older sources cite ₦500M capital, but a 2026 circular may have changed it (**Unconfirmed**).

## 7. Deliverable 6: providers

| Need | Provider | What's confirmed | Unknowns to ask them |
|---|---|---|---|
| Naira in/out | Linq | Integrated, live | Licence, settlement guarantee, volume caps |
| Naira out (backup) | [Paycrest](https://www.rfp.wiki/crypto/stablecoins-on-off-ramps/paycrest) | Gateway in the repo; NGN supported | Stellar USDC support (Klyro bridges to Base for it today), current fees |
| Cross-chain in | NEAR Intents | Integrated; [LI.FI lists NEAR Intents as an inbound Stellar route](https://docs.li.fi/introduction/stellar-ecosystem) | Refund behaviour on mainnet |
| Cross-chain out | Circle CCTP | Integrated; LI.FI lists CCTP as an outbound Stellar route | None, beyond a first mainnet run |
| Aggregator option | [LI.FI](https://docs.li.fi/introduction/stellar-ecosystem) | Supports Stellar (26 chains linked) | Whether one integration could replace two |
| Bills | VTpass, Linq | Both wired | [VTpass commissions are behind login](https://vtpass.com/documentation/understanding-how-vtpass-commission-works/) |
| Naira funds | [Cowrywise Embed](https://developers.cowrywise.com/reference) | SEC-licensed fund manager; API live for mutual funds | Partner terms; whether funding can come from a stablecoin off-ramp |
| Stocks | Hisa (Chaka) | SEC licensed; NGX and US | Whether there's a partner API |

## 8. Deliverable 7: roadmap

Order matters more than dates. Each phase ends only when its acceptance criteria pass.

### Phase 0: clean and prove (now)

- Delete the 13 dead pages.
- Make CI green and gate deploys on it.
- Fix issue #4.
- One recorded mainnet run each of: account deploy, send, limit hit, lock, guardian recovery, NEAR Intents in, CCTP out.
- Read real usage numbers from admin.

**Accept when:** CI is green; `/v1/chains` shows Stellar capabilities as "live"; each run has a transaction hash in `docs/evidence`.

### Phase 1: the earner's account

- Simplify the home screen to: balance, "Get paid" (pay link, plus an address per chain), cash out, and recent activity.
- Turn on inbound bridging.
- Make the income split the first thing offered after the first deposit.
- Build the order state machine and reconciliation.

**Accept when:** a new user can go passkey → receive USDC from Base → auto-split → cash out to a GTBank account, with no manual support.

### Phase 2: naira you can rely on

- Add a second cash-out provider with automatic fallback.
- Add receipts and a reversal flow.

**Accept when:** cash-out success ≥ 98% over 30 days.

### Phase 3: everyday spending

- Bills stay to airtime, data, electricity and TV.
- Add repeat or scheduled bills through existing rules.

### Phase 4: growth, after legal advice

- One yield experiment: either a USD tokenized T-bill on Stellar or a naira fund through a licensed partner. Not both.

### Phase 5: expansion by demand

- More chains, stocks, business accounts.
- Only on usage evidence.

## 9. Metrics

Keep five:

1. **Funded accounts paid at least once in the month.** The north star.
2. **Activation:** % of new accounts that receive money within 7 days.
3. **Flow success rate**, measured separately for receive, cross-chain in, cash-out and bills.
4. **Time to naira:** median minutes from incoming USDC to bank credit.
5. **% of funded accounts with an active rule.** This tests the differentiator.

## 10. Decisions needed from you

1. Agree the primary customer (dollar earners) and pause new chains. Everything else follows from this.
2. Let me start Phase 0. It's mostly deletions, CI fixes and mainnet test runs. The mainnet runs spend real USDC, so you'd fund them.
3. Get a Nigerian fintech lawyer's view on VASP status before Phase 4, and before charging swap and route fees at scale.
