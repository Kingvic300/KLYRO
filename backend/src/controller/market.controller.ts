/** Public prices, naira rates, price history, balances of any address, and Solana token data. */
import { Controller, Get, Inject, Param, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { ZQuery } from '../decorators/params.decorator'
import { RateLimit } from '../guards/auth.guards'
import { id } from '../gateway/market'
import { MarketService, balancesQuery, historyQuery, pricesQuery, searchQuery, solanaHistoryQuery, solanaQuery, sellQuery } from '../service/market.service'

@Controller('v1/market')
@UseGuards(RateLimit('mkt', 120, 60))
export class MarketController {
  constructor(@Inject(MarketService) private readonly market: MarketService) {}

  @Get('ngn')
  ngn() {
    return this.market.ngn()
  }

  @Get('ngn/history')
  ngnHistory(@ZQuery(historyQuery) q: z.infer<typeof historyQuery>) {
    return this.market.ngnHistory(q)
  }

  @Get('prices')
  prices(@ZQuery(pricesQuery) q: z.infer<typeof pricesQuery>) {
    return this.market.prices(q)
  }

  @Get('history/:id')
  history(@Param('id') coin: string, @ZQuery(historyQuery) q: z.infer<typeof historyQuery>) {
    return this.market.history(id.parse(coin), q)
  }

  @Get('search')
  search(@ZQuery(searchQuery) q: z.infer<typeof searchQuery>) {
    return this.market.search(q)
  }

  @Get('balances')
  balances(@ZQuery(balancesQuery) q: z.infer<typeof balancesQuery>) {
    return this.market.balances(q)
  }

  @Get('solana')
  solana(@ZQuery(solanaQuery) q: z.infer<typeof solanaQuery>) {
    return this.market.solana(q)
  }

  @Get('solana/history')
  solanaHistory(@ZQuery(solanaHistoryQuery) q: z.infer<typeof solanaHistoryQuery>) {
    return this.market.solanaHistory(q)
  }

  @Get('coingecko')
  coingecko() {
    return this.market.coingecko()
  }

  @Get('coingecko/sample')
  coingeckoSample() {
    return this.market.sample()
  }

  @Get('solana/sell-check')
  solanaSellCheck(@ZQuery(sellQuery) q: z.infer<typeof sellQuery>) {
    return this.market.solanaSellCheck(q)
  }

  @Get('chains/health')
  health() {
    return this.market.health()
  }
}
