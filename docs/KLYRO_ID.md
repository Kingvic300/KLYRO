# Klyro ID

`victor@klyro` is one name people pay on every network the wallet runs on. It grew out of the @username, and `victor`, `@victor` and `victor@klyro` all mean the same thing.

## Parts

| Part | Where |
|---|---|
| Spelling, reserved and offensive names, premium words, prices | `backend/src/service/ids/names.ts` |
| Who holds a name: claim, change, give up, holds, audit | `backend/src/service/ids/registry.ts`, table `stellar_usernames` |
| The address on each network | `backend/src/service/ids/networks.ts` |
| Renting a premium name | `usernames.service.ts`, `stellar/usernames.ts`, table `username_orders` |
| Routes | `universal-id.controller.ts`, `usernames.controller.ts` |
| App | `pages/app/KlyroId.tsx`, `components/KlyroId.tsx`, `components/PayId.tsx`, `lib/ids.ts` |

There is no separate table of addresses. Klyro already records each wallet's accounts, and a second copy would go stale: a Sui address changes when a device or guardian does. No address is ever derived from a name.

## Rules

- **Free:** five characters or more, not a listed word. One for each wallet, no end date. Two free picks in any 30 days.
- **Premium:** three or four characters, or a word in `PREMIUM_WORDS`. Rented for 1 to 3 years, renews at the price it was bought at, 7 days of grace. It gives the name and nothing else.
- **Changing:** the old name pays its owner for 90 days and nobody else can take it. **Giving up:** it stops at once, and only that wallet can take it back for 90 days.
- **Look-alikes** (`0`/`o`, `1`/`l`, underscores) of a held name are refused, and so are names that pose as Klyro, a bank or an exchange.
- Changing, giving up and showing another network need a passkey check from the last five minutes (`service/auth/confirmed.ts`, code `confirm_identity`).
- Every change is a row in `username_events`, which is append-only.
- Staff can suspend a name: `POST /v1/admin/ids/:name/status` with `{ status, reason }` (permission `review`). There is no button for it in the admin app yet.

## Who can see what

- Anyone: that a name exists, its Stellar address, which networks it takes, and the verified business behind it.
- A signed-in Klyro wallet: the address on one network at a time, only for networks the owner switched on, at most 120 lookups an hour.
- Names from before 2026-12-22 answer for Stellar only until their owner switches the others on.

- Anyone with the payment link, once the owner opens it (`link_open`, off by default, a passkey check to switch on): the same addresses, one network at a time.

## Paying from outside Klyro

`/pay/<name>` is a public page (`pages/PayName.tsx`, `pay-link.service.ts`). No sign-in, no Klyro account.

- **Direct:** the owner's own address on a network the ID takes. Stellar always; the others once the link is open.
- **Converted:** any other coin NEAR Intents carries gets a one-time address, and the owner receives USDC on Stellar. The USDC passes through Klyro's paymaster, and the page says so. These orders carry `via_link` and stay out of the owner's lists until money moves.
- **Stellar from other wallets** goes to Klyro's deposit account with the wallet's memo, then on to the wallet. The page says so, and also offers the C address.
- **QR codes** hold a bare address on EVM networks. A token request (EIP-681) starts with the token's contract, and a wallet that can't read it may send there.
- **USDT** is listed where Klyro's wallet holds it (`EvmNet.usdt`, and Solana), with its contract. Optimism has two tokens called USDT: the bridge delivers the older one, so Send does not offer it to an ID there.
- **Wallet links:** MetaMask and Slush, whose makers document them. Phantom and Trust Wallet have none we could confirm, so people scan or copy.
- A payment request's id is 12 characters, so a 12-character name is linked as `/pay/@name`.

### Other naming systems

| System | State |
|---|---|
| Stellar federation (SEP-2) | On: `name*klyro.usestakesync.xyz`, from `/.well-known/stellar.toml` and `GET /v1/federation` |
| SuiNS | Not built. Needs a `.sui` name Klyro owns and one on-chain subname for each person, updated when their Sui address changes |
| ENS | Not built. Needs an `.eth` name Klyro owns, a resolver contract on Ethereum and a signed lookup server |

## Networks

An ID offers a network only when Klyro runs a wallet there that can also spend, so nothing sent gets stuck.

| Network | In an ID when | To add it |
|---|---|---|
| Stellar | Always | |
| Base, Monad | Listed in `EVM_WALLET_NETWORKS` | |
| Ethereum, Arbitrum, Optimism, Polygon, Avalanche | Listed in `EVM_WALLET_NETWORKS` | Fund the paymaster on that chain first: [EVM_MORE_CHAINS.md](EVM_MORE_CHAINS.md) |
| Sui, Starknet | Configured on the server, and the wallet has an account there | |
| Bitcoin, Gno.land | Switched on, and the person has made the address on their device | |
| Solana (USDC, USDT and SOL) | `SOL_WALLETS_ENABLED` is on, and the person has made the address on their phone | The person pays Solana's fee with their own SOL. The program in `contracts/programs/klyro` is not used |

A new network is one entry in `idNetworks()`: its assets, how to read the wallet's address, and how to check the format.

## Business IDs

A business is not a kind of ID. An ID whose wallet is a verified merchant shows the business name and badge. Requests, invoices and analytics can attach to the wallet or to the ID's own `id` column, which stays the same when the name changes.
