import { Controller, Get, Inject, Param, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { ZQuery } from '../decorators/params.decorator'
import { ApiError } from '../exception/errors'
import { RateLimit } from '../guards/auth.guards'
import { CHAIN_IDS, type ChainId } from '../gateway/market'
import { MarketDataService } from './market-data.service'
import { PERIODS, type Period } from './types'

const page = z.object({ page: z.coerce.number().int().min(1).max(50).default(1), perPage: z.coerce.number().int().min(1).max(100).default(50), order: z.enum(['market_cap_desc', 'volume_desc']).default('market_cap_desc') })
const moversQ = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) })
const assetsQ = z.object({ network: z.string().regex(/^[a-z0-9_-]{1,24}$/).optional(), verification: z.enum(['verified', 'unverified', 'unsupported']).optional(), q: z.string().min(1).max(40).optional(), limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(10_000).default(0) })
const histQ = z.object({ period: z.enum(PERIODS as [Period, ...Period[]]).default('7d') })
const ohlcvQ = z.object({ timeframe: z.enum(['day', 'hour', 'minute']).default('hour'), aggregate: z.coerce.number().int().min(1).max(30).default(1), limit: z.coerce.number().int().min(1).max(500).default(100) })
const valQ = z.object({ chain: z.enum([...(CHAIN_IDS as [ChainId, ...ChainId[]]), 'evm']), address: z.string().min(10).max(80) })
const coinId = { parse: (s: string) => (/^[a-z0-9][a-z0-9-]{0,79}$/.test(s) ? s : (() => { throw new ApiError(400, 'bad_coin', 'That is not a coin id.') })()) }
const ASSET = /^[a-z0-9_-]{2,24}:[A-Za-z0-9_:.-]{1,160}$/
const assetParam = { parse: (s: string) => (ASSET.test(s) ? s : (() => { throw new ApiError(400, 'bad_asset', 'That is not an asset id.') })()) }

/** Market data for the app. Public and read-only; every answer says its source and age, and the keys stay on the server. */
@Controller('v1')
@UseGuards(RateLimit('mkd', 90, 60))
export class MarketDataController {
  constructor(@Inject(MarketDataService) private readonly md: MarketDataService) {}

  @Get('market/listings')
  listings(@ZQuery(page) q: z.infer<typeof page>) {
    return this.md.listings(q)
  }
  @Get('market/trending')
  trending() {
    return this.md.trending()
  }
  @Get('market/gainers')
  gainers(@ZQuery(moversQ) q: z.infer<typeof moversQ>) {
    return this.md.movers('gainers', q.limit)
  }
  @Get('market/losers')
  losers(@ZQuery(moversQ) q: z.infer<typeof moversQ>) {
    return this.md.movers('losers', q.limit)
  }
  @Get('market/overview')
  overview() {
    return this.md.overview()
  }
  @Get('market/status')
  status() {
    return this.md.status()
  }
  @Get('market/coins/:coinId')
  coin(@Param('coinId') id: string) {
    return this.md.coin(coinId.parse(id))
  }
  @Get('market/coins/:coinId/history')
  coinHistory(@Param('coinId') id: string, @ZQuery(histQ) q: z.infer<typeof histQ>) {
    return this.md.coinHistory(coinId.parse(id), q.period)
  }
  @Get('market/valuation')
  valuation(@ZQuery(valQ) q: z.infer<typeof valQ>) {
    return this.md.valuation(q.chain, q.address)
  }

  @Get('assets')
  assets(@ZQuery(assetsQ) q: z.infer<typeof assetsQ>) {
    return this.md.assets(q).then((data) => ({ data }))
  }
  @Get('assets/search')
  search(@ZQuery(assetsQ) q: z.infer<typeof assetsQ>) {
    return this.md.assets(q).then((data) => ({ data }))
  }
  @Get('assets/:assetId')
  asset(@Param('assetId') id: string) {
    return this.md.asset(assetParam.parse(id))
  }
  @Get('assets/:assetId/market-data')
  assetMarket(@Param('assetId') id: string) {
    return this.md.assetMarket(assetParam.parse(id))
  }
  @Get('assets/:assetId/history')
  history(@Param('assetId') id: string, @ZQuery(histQ) q: z.infer<typeof histQ>) {
    return this.md.history(assetParam.parse(id), q.period)
  }

  @Get('networks')
  networks() {
    return this.md.networks()
  }
  @Get('networks/:networkId/tokens/:address/price')
  tokenPrice(@Param('networkId') n: string, @Param('address') a: string) {
    return this.md.tokenPrice(n, a)
  }
  @Get('networks/:networkId/tokens/:address/pools')
  tokenPools(@Param('networkId') n: string, @Param('address') a: string) {
    return this.md.tokenPools(n, a)
  }
  @Get('networks/:networkId/new-pools')
  newPools(@Param('networkId') n: string) {
    return this.md.newPools(n)
  }
  @Get('networks/:networkId/pools/:pool/ohlcv')
  ohlcv(@Param('networkId') n: string, @Param('pool') p: string, @ZQuery(ohlcvQ) q: z.infer<typeof ohlcvQ>) {
    return this.md.ohlcv(n, p, q)
  }
}
