/** GNOT on Gno.land to USDC on Solana: the quote, following each swap, and the two transactions the Solana wallet can sign. */
import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { BodyReader, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { CrossChainQuoteService } from '../service/cross-chain-quote.service'
import { CrossChainTransactionService } from '../service/cross-chain-transaction.service'
import { TransactionStatusService } from '../service/transaction-status.service'

const SLIPPAGE = z.coerce.number().int().min(10).max(500)

@Controller('v1')
@UseGuards(RateLimit('gno-swap', 40, 60))
export class GnoSwapController {
  constructor(
    @Inject(CrossChainQuoteService) private readonly quotes: CrossChainQuoteService,
    @Inject(CrossChainTransactionService) private readonly swaps: CrossChainTransactionService,
    @Inject(TransactionStatusService) private readonly status: TransactionStatusService,
  ) {}

  @Get('gno/swap/quote')
  quote(@QueryReader() query: Reader) {
    const q = query(z.object({ ugnot: z.string().regex(/^[1-9]\d{0,14}$/), slippageBps: SLIPPAGE.default(100) }))
    return this.quotes.quote(BigInt(q.ugnot), q.slippageBps)
  }

  @Get('stellar/accounts/:address/gno/swaps')
  @UseGuards(StellarAuthGuard)
  list(@StellarAddress() wallet: string) {
    return this.status.list(wallet)
  }

  @Post('stellar/accounts/:address/gno/swaps')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  start(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.swaps.start(wallet, body(z.object({ hash: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) })).hash)
  }

  @Post('stellar/accounts/:address/gno/swaps/:id/solana')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  swap(@StellarAddress() wallet: string, @Param('id') id: string, @BodyReader() body: Reader) {
    return this.swaps.prepareSwap(wallet, id, body(z.object({ slippageBps: SLIPPAGE })).slippageBps)
  }

  @Post('stellar/accounts/:address/gno/swaps/:id/return')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  back(@StellarAddress() wallet: string, @Param('id') id: string) {
    return this.swaps.prepareReturn(wallet, id)
  }
}
