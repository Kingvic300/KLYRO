# Market data (CoinGecko and GeckoTerminal)

Code: `backend/src/market-data/`. Migration: `075_market_assets.sql`. Frontend: `frontend/src/pages/app/Market.tsx` (route `/app/market`).

## Rules the code keeps
- A price is a **reference**, never an executable quote. Swaps show their own quote.
- An asset is its **network and address**. A ticker is only a label; a CoinGecko id is set by hand in `registry.ts`, never matched by symbol.
- A missing price is `null` ("No price"), never `0`. Unpriced holdings are listed but left out of totals.
- If a provider fails, the last good copy (kept 7 days) is returned with `stale: true` and its original timestamp.
- Money is added and multiplied as decimal strings on `bigint` (`money.ts`), not floats.
- Keys stay on the server. The browser only calls Klyro's API.

## Configuration
| Variable | Meaning |
|---|---|
| `COINGECKO_API_KEY` | Pro/Analyst key. Unset: the public CoinGecko API is used (heavily rate limited). |
| `COINGECKO_API_BASE_URL` | Override the Pro base URL (default `https://pro-api.coingecko.com/api/v3`). |
| `PRICE_API_URL` | Public CoinGecko base, also the fallback if the key stops working. |
| `GECKOTERMINAL_API_BASE_URL` | Default `https://api.geckoterminal.com/api/v2` (free, about 30 calls a minute). |

## Endpoints (all `GET`, public, rate limited, validated)
- `/v1/market/listings?page&perPage&order`, `/trending`, `/gainers`, `/losers`, `/overview`, `/status`
- `/v1/market/coins/:coinId`, `/v1/market/coins/:coinId/history?period=1h|24h|7d|30d|90d|1y|all`
- `/v1/market/valuation?chain&address` (real on-chain balances at CoinGecko prices)
- `/v1/assets`, `/assets/search`, `/assets/:assetId`, `/assets/:assetId/market-data`, `/assets/:assetId/history` (asset id is `network:address`, e.g. `base:0x8335…`)
- `/v1/networks`, `/networks/:network/tokens/:address/price`, `/pools`, `/networks/:network/new-pools`, `/networks/:network/pools/:pool/ohlcv`

## Coverage and limits
- GeckoTerminal lists Stellar, Sui, Starknet, Solana, Ethereum, Base, Arbitrum, Optimism, Polygon, Avalanche, BNB, Monad, Tron and Aptos (checked 2026-12-16). Bitcoin has no pools. `/v1/networks` re-checks the live list; an unlisted network answers `no_onchain_data`.
- Gainers and losers are computed from the 250 largest coins (the dedicated endpoint needs a paid plan).
- CoinGecko's `/onchain/*` needs a key; Klyro uses GeckoTerminal's own API for pools instead.
- Cache times: prices 25 s, listings and trending 3 min, history 2 to 10 min, metadata 12 h, on-chain 30 s to 5 min.

## Tests
`backend/test/market-data.test.ts` mocks every upstream (no network): money maths, retry, dedupe, circuit breaker, key handling, parsing, registry, stale fallback, valuation, validation.
