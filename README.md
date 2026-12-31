<p align="center">
  <img src="frontend/public/logo/logo-icon-256.png" alt="Klyro" width="88" height="88">
</p>

<h1 align="center">Klyro</h1>

<p align="center"><b>Get paid in any coin. Spend it in naira.</b></p>

<p align="center">
  <a href="https://github.com/Kingvic300/KLYRO/actions/workflows/tests.yml"><img src="https://github.com/Kingvic300/KLYRO/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="https://klyro.usestakesync.xyz/status"><img src="https://img.shields.io/badge/status-live_page-ff5b2e.svg" alt="Status page"></a>
  <a href="https://stellar.expert/explorer/public/contract/CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q"><img src="https://img.shields.io/badge/Stellar-mainnet-1d1d1b.svg" alt="On Stellar mainnet"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1d1d1b.svg" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://klyro.usestakesync.xyz"><b>Open the app</b></a> ·
  <a href="#check-it-yourself">Check it yourself</a> ·
  <a href="#every-network">Networks</a> ·
  <a href="https://klyro.usestakesync.xyz/docs">API docs</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="https://klyro.usestakesync.xyz/changelog">Changelog</a>
</p>

[![Klyro's home page: Get paid in any coin. Spend it in naira.](docs/images/landing.webp)](https://klyro.usestakesync.xyz)

A client in Berlin wants to pay you in Bitcoin. You want naira in your bank. Klyro is the one app in between: they open
your link and pay from the wallet they already have, you hold dollars that only you control, and you cash out to a
Nigerian bank when you want to.

There are no 12 words to write down and no second coin to buy for fees. You approve with your fingerprint or face.

> [!IMPORTANT]
> Klyro runs on Stellar mainnet with real money, and **no outside firm has audited it**. Keep amounts small, and read
> [our own review of the contracts](docs/CONTRACT_AUDIT.md), open findings included.

| | |
|---|---|
| ![Payment link: pay ada@klyro in Bitcoin, and Ada gets USDC](docs/images/pay.webp) | ![Cash out: choose a balance and a Nigerian bank](docs/images/cashout.webp) |
| **Get paid.** One link, any coin. No Klyro account needed to pay it | **Cash out.** From USDC or another coin, to a Nigerian bank |
| ![Security: emergency lock, spending limits and approved addresses](docs/images/security.webp) | ![Transparency: contracts, fee payer and payment totals](docs/images/transparency.webp) |
| **Set the rules.** The account contract holds everyone to them, Klyro too | **See the books.** Totals anyone can check, failures included |

<sub>Taken on 30 December 2026. Ada and Ada's balance are samples; the figures on the last screen are the live ones.</sub>

## What you can do

| | | Where it stands |
|---|---|---|
| **Get paid** | A name, `you@klyro`, and a link that takes coins from 14 networks and gives you USDC | Live |
| **Cash out** | To a Nigerian bank, from USDC, XLM or a coin on another network | Live |
| **Buy** | Dollars and other coins with a naira bank transfer | Live |
| **Send** | To a name, a phone number, an address, or a claim link for someone with no account | Live |
| **Move between networks** | USDC over Circle's CCTP, other coins through NEAR Intents | Live |
| **Payday** | Each payment shared out as you set: keep, people, bank | Live |
| **Protect it** | Limits, approved addresses, an emergency lock, guardians | Live, [on the Stellar account only](#what-is-not-done) |
| **Build on it** | [Klyro Connect](#build-on-it): accounts and naira payments for your own app | Live, with a key |

Something not working? The [status page](https://klyro.usestakesync.xyz/status) checks Stellar, naira payments, coin
swaps and Circle every minute.

## How it works

```mermaid
flowchart LR
    Payer(["Someone pays you<br/>BTC, ETH, USDT…"]) -- "your link" --> Swap["NEAR Intents<br/>turns it into USDC"]
    Swap --> Account
    You(["You: fingerprint or face"]) -- "approve" --> Server["Klyro server<br/>explains it, pays the fee"]
    Server --> Account
    subgraph Stellar
        Account["Your account, a contract<br/>limits · approved addresses · lock"]
    end
    Account -- "cash out" --> Bank["Nigerian bank<br/>through Linq"]
    Account -- "Circle CCTP" --> Chains["USDC on Base, Ethereum,<br/>Arbitrum and more"]
```

**Your account is a contract, and it has the last word.** It checks your passkey's signature on chain, then your limits,
your approved addresses and your lock.

**You see it before you sign it.** Klyro's server builds each payment, tries it out on Stellar and tells you in plain
words what will change. Your passkey then signs that exact payment.

**What the server can and can't do:**

| It can | It can't |
|---|---|
| Refuse a payment it thinks is risky | Move your money without your passkey, or a key you gave a budget |
| Pay the network fee, and take it back in USDC | Change a payment after you approve it |
| Be offline | Go past the rules in your account |

Two paths do pass through Klyro. A coin converted by your link reaches Klyro as USDC first and is then paid to you, and a
cash-out goes to the bank through a licensed partner. The app says so on those screens.

## Check it yourself

Don't take our word for it. Nothing here needs an account, a key or money.

**1. Make the contract say no.** About a minute, on testnet, with Node.js 22 or newer:

```bash
npm install && npm run build -w sdk && npm run prove -w backend
```

It creates accounts, tries to break their rules, and prints a link for every transaction. From our run on 30 December 2026:

| Tried | The contract | Set up by |
|---|---|---|
| Send 2.5 XLM with a limit of 2 | Refused, `PerTxLimit` | [the limit](https://stellar.expert/explorer/testnet/tx/46e04aae0a94b7cd61cd62d0db977722f8ac1e08c9902333dd77f57d0e4f0580) |
| Pay someone who isn't on the approved list | Refused, `NotAllowlisted` | [the list](https://stellar.expert/explorer/testnet/tx/59dd4acfe995adb2e70b1ba553248bc67d44cc5cd977da6ab0820d24ae4939ee) |
| Pay while locked, even with the owner's passkey | Refused, `Locked` | [the lock](https://stellar.expert/explorer/testnet/tx/6c9fa8e847b1627e620f91820b43b777c621a51820671127fb800e7494572ca4) |
| Spend past a session key's budget | Refused, `SessionLimit` | [the key](https://stellar.expert/explorer/testnet/tx/f85aa2d1d6d78fc207d28c623277e25ffe74656943c26f637b0b28fd158dee9d) |
| Change the account's code before 24 hours | Refused, `UpgradeNotReady` | [the announcement](https://stellar.expert/explorer/testnet/tx/6ba51664a60e0ff5de1c97d80986e130f99707b0ec26d0f0813e709e2bbf5d3d) |

The command fails if any refusal is missing, or happens for another reason. The 24-hour rule is on testnet only so far.

**2. Ask mainnet.** Nothing to install:

```bash
curl https://api.klyro.usestakesync.xyz/v1/stellar/transparency   # contracts, wallets, payments, naira orders
curl https://api.klyro.usestakesync.xyz/v1/status                 # what is working right now
```

**3. Follow real dollars across networks.** 1.45 USDC
[left Stellar for Base](https://stellar.expert/explorer/public/tx/72de4cdbc32f0f05854a92472e096b95bc449ee6816a82a2304a9e2458ec8e3b)
on 14 December 2026, [attested by Circle](https://iris-api.circle.com/v2/messages/27?transactionHash=72de4cdbc32f0f05854a92472e096b95bc449ee6816a82a2304a9e2458ec8e3b).

**4. Use it.** [Open the app](https://klyro.usestakesync.xyz), make an account with your fingerprint or face, take a free
name under **Klyro ID**, and open its link in a private window. That part is free. Paying uses real money.

## What is not done

- **No outside audit.** Small so far, too: 18 wallets and 36 payments in 30 days, on 30 December 2026.
- **Mainnet runs an earlier version of the account contract.** The 24-hour wait on code changes, and a fix that stops one
  guardian restarting a recovery, are on testnet.
- **Raising a limit takes effect at once.** Whoever holds your unlocked device can do it.
- **Limits, lock and approved addresses cover your Stellar account only.** Money you hold on Base, Monad, Injective, Sui,
  Solana, Bitcoin or Gno.land has none of them.
- **Swaps depend on others.** Coins go through NEAR Intents, which can pause one or set a minimum. Klyro then hides the
  coin or shows the minimum.

## Every network

**20 networks in the app.** *Hold* means you have your own address there. *Bring in* and *send to* work without one: the
coin is converted on the way.

| Network | Hold | Bring in | Send to |
|---|---|---|---|
| **Stellar** | USDC, XLM | USDC, XLM | USDC, XLM |
| Base | USDC, ETH | USDC, ETH | USDC, ETH |
| Monad | USDC, MON | USDC, MON | USDC, MON |
| Injective | USDC, INJ | USDC, INJ | USDC, INJ |
| Sui | USDC, SUI | USDC, SUI | USDC, SUI |
| Solana | USDC, SOL | USDC, USDT, SOL | USDC, USDT, SOL, STRK |
| Bitcoin | BTC | BTC | BTC |
| Gno.land | GNOT | GNOT | GNOT |
| Ethereum | – | USDC, USDT, ETH | USDC, USDT, ETH |
| Arbitrum | – | USDC, ETH | USDC, ETH |
| Optimism | – | USDC, USDT, ETH | USDC, USDT, ETH |
| Polygon | – | USDC, USDT, POL | USDC, USDT |
| Avalanche | – | USDC, USDT, AVAX | USDC, USDT |
| BNB Chain | – | USDC, USDT, BNB | USDC, USDT |
| Tron | – | USDT, TRX | USDT |
| Aptos | – | USDC, USDT, APT | USDC, USDT, ETH, SOL |
| Starknet | – | STRK | STRK, SOL |
| Unichain | – | – | USDC |
| Linea | – | – | USDC |
| Sonic | – | – | USDC |

**14 more through the [bridge API](#build-on-it),** for moving USDC between any two wallets: Arc, Codex, Cronos, EDGE,
HyperEVM, Ink, Morph, Pharos, Plasma, Plume, Sei, World Chain, XDC and X Layer.

This is what the live server offered on 30 December 2026. It changes, so ask it:
[`/v1/stellar/receive/options`](https://api.klyro.usestakesync.xyz/v1/stellar/receive/options),
[`/v1/stellar/bridge/options`](https://api.klyro.usestakesync.xyz/v1/stellar/bridge/options) and
[`/v1/bridge/routes`](https://api.klyro.usestakesync.xyz/v1/bridge/routes). That day USDT on TON was off, and bringing
coins in from Tron had a $100 minimum.

**What protects the money you hold:**

| Network | Your account there | Protected by |
|---|---|---|
| **Stellar** | A contract, home for your dollars | Limits, approved addresses, lock, guardians |
| Base, Monad, Injective | A smart wallet opened by the same passkey | Your passkey, and a recovery code |
| Sui | An address from the same passkey | Your passkey, and a recovery code |
| Solana, Bitcoin, Gno.land | Keys made in your browser from the passkey, on devices that support it | Your passkey, and a recovery code |

## Build on it

**Klyro Connect** lets your app use Klyro accounts, take naira, and pay Nigerian banks. Start with the
[docs](https://klyro.usestakesync.xyz/docs) and [ask for a key](https://klyro.usestakesync.xyz/developers/apply).

**Send any listed coin as it is,** such as MON to MON or USDT to USDT, on 12 networks. `POST /v1/connect/transfers` hands
back an unsigned transaction for the sender's own wallet, and `GET /v1/connect/transfers/:chain/:txHash` says who was paid.
To be paid that way, `POST /v1/connect/receives` checks the payment and sends a webhook. Klyro holds nothing and adds no fee. See [Transfers](https://klyro.usestakesync.xyz/docs/transfers).

**The USDC bridge needs no key.** It prices a move and hands back unsigned transactions for any wallet:

```bash
curl -X POST https://api.klyro.usestakesync.xyz/v1/bridge/quote \
  -H 'content-type: application/json' -d '{"from":"base","to":"stellar","amount":"10"}'
```

**For AI agents,** the same bridge and a few lookups are an MCP server at `https://api.klyro.usestakesync.xyz/mcp`. No tool
there can sign or send. [`llms.txt`](frontend/public/llms.txt) has the whole API in one file.

Client code: [TypeScript](sdk/), and [Python, Java, Go, PHP, Ruby and .NET](sdks/). Use them from this repo: the
TypeScript one is not on npm.

## Built for Stellar Hacks: Full Orbit

Everything here was committed after the window opened on 14 December 2026. The full list, with what isn't finished, is in
[docs/FULL_ORBIT.md](docs/FULL_ORBIT.md).

| What | Where | Commit |
|---|---|---|
| **Klyro ID and its payment link.** One name, paid from any wallet; also a Stellar federation address | Mainnet | `c2052eb` `9a0a42f` |
| **Payday.** People are paid by keys the contract holds to one person, one coin, a total and an end date | Mainnet | `eeea68e` |
| **Cash out any coin,** in the app and by API | Mainnet | `66c1875` |
| **Buy XLM with naira,** swapped on Soroswap | Mainnet | `3280850` |
| **Send guards.** Look-alike addresses refused, and exchange addresses with a missing memo | Mainnet | `7d39de1` `1b91c1b` |
| **Cancel** a bill, request, cash-out, split or automation before money moves | Mainnet | `b60ed27` |
| **Public transparency page** | Mainnet | `413162c` |
| **Safer account contract.** Code changes wait 24 hours and can be cancelled | Testnet | `0bc2d14` |

<details>
<summary><b>What Klyro had before 14 December</b>, not part of the entry</summary>

<br>

The passkey account and factory, with limits, approved addresses, lock, session keys and recovery; the CCTP and NEAR
Intents routes; payment states and the healing of stuck payouts; and the SDK.

</details>

## Run it

You need Node.js 22+, Postgres 16 and Redis 7+. Building the contracts also takes Rust and the Stellar CLI. Develop on
Stellar **testnet**.

```bash
npm install
cp backend/.env.example backend/.env
createdb klyro_dev && createdb klyro_test
npm run migrate -w backend
npm run server                 # API on http://127.0.0.1:8787
npm run dev                    # app on http://localhost:5180
```

The app opens without the server too: what needs it shows a notice and stays off. Which setting turns on what is in
[docs/NETWORKS.md](docs/NETWORKS.md).

<details>
<summary><b>Tests and other commands</b></summary>

<br>

| | |
|---|---|
| `npm test` | SDK |
| `npm run test:stellar -w backend` | Accounts, bridges, fees, naira. Needs Postgres and Redis |
| `npm test -w backend` | Everything, with a local Solana validator |
| `npm run prove -w backend` | The contract's rules, on testnet |
| `npm run build` · `npm run lint` | Build and check the app and admin |
| `npm run admin` | Staff console |
| `npm run map` | Rebuild [docs/CODE_MAP.md](docs/CODE_MAP.md) |

</details>

## Find your way around

```
frontend/    the app and public site       React 19, Vite, Tailwind 4
backend/     API and workers               NestJS, Postgres, Redis
contracts/   stellar/ is the live one      Rust, Soroban
sdk/ sdks/   client libraries              TypeScript and six more
admin/       staff console                 React
docs/        how it works, and why
```

| Read | For |
|---|---|
| [CODE_MAP.md](docs/CODE_MAP.md) | Every file in one line, and every API route |
| [STELLAR.md](docs/STELLAR.md) | Each feature on Stellar, and how fees work |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | The parts, and how data moves |
| [CONTRACT_AUDIT.md](docs/CONTRACT_AUDIT.md) | Our own review of the contracts |
| [DECISIONS.md](docs/DECISIONS.md) | Why it is built this way |
| [docs/README.md](docs/README.md) | Which documents are current, and which are history |
| [AGENTS.md](AGENTS.md) | Working on Klyro with an AI coding tool |

<details>
<summary><b>Contract addresses</b></summary>

<br>

| | |
|---|---|
| Account factory, mainnet | [`CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q`](https://stellar.expert/explorer/public/contract/CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q) |
| Account code, mainnet (WASM hash) | `71ea402639c38ae4fd9584cfaedb2365c32f3b69850fafd9069a85e1fca2644e` |
| Account factory, testnet | [`CBQ4SR526PUSYCHQFKDPDEGNUSEVJA7O6OGY3LJ2RPOYDBJEBC6XB4MM`](https://stellar.expert/explorer/testnet/contract/CBQ4SR526PUSYCHQFKDPDEGNUSEVJA7O6OGY3LJ2RPOYDBJEBC6XB4MM) |
| Fee payer, mainnet | [`GCPX2AGLVOZE3LLQMK2INQRB3TOFBXNY6F75MYGCWUPCNLESQOJ6WPPV`](https://stellar.expert/explorer/public/account/GCPX2AGLVOZE3LLQMK2INQRB3TOFBXNY6F75MYGCWUPCNLESQOJ6WPPV) |

</details>

<details>
<summary><b>Solana tokens</b>, built for CoinGecko's Long Tail hackathon</summary>

<br>

[`/solana`](https://klyro.usestakesync.xyz/solana) shows every token a Solana address holds, in naira and dollars, and asks
of each one: **can I really cash this out?** It works out what selling all of it would bring from the money in its pools,
not price times amount, and warns about honeypots, freeze and mint authority, thin markets and concentrated holders. It
reads only; nothing is signed.

| CoinGecko endpoint | Used for |
|---|---|
| `/onchain/networks/solana/tokens/multi/{mints}?include=top_pools` | Price, name, image, pooled money |
| `/onchain/networks/solana/tokens/{mint}`, `.../pools`, `.../info` | The cash-out check |
| `/onchain/networks/solana/pools/{pool}/ohlcv/day` | History of unlisted tokens |
| `/simple/price`, `/coins/{id}/market_chart` | Listed coins: 24-hour change and history |

Code: [`solana-portfolio.ts`](backend/src/gateway/solana-portfolio.ts),
[`solana-sell-check.ts`](backend/src/gateway/solana-sell-check.ts), [`Solana.tsx`](frontend/src/pages/app/Solana.tsx).
Needs `COINGECKO_API_KEY`.

</details>

## Contributing

Pick an issue labelled `good first issue` or `help wanted`, comment to claim it, and open a pull request with tests.
[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and commit style. Found a security problem? Tell us privately, as
[SECURITY.md](SECURITY.md) describes, never in a public issue.

## License

[MIT](LICENSE)
