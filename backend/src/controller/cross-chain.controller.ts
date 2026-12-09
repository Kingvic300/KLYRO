import { Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { StellarAddress, ZBody } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { CrossChainService, crossChainCreate } from '../service/cross-chain.service'

/** Public: which networks and routes Klyro supports, and why a route is unavailable. */
@Controller('v1/cross-chain')
export class CrossChainController {
  constructor(@Inject(CrossChainService) private readonly svc: CrossChainService) {}

  @Get('networks')
  networks() {
    return this.svc.networks()
  }

  @Get('routes')
  routes(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.routes({ from, to })
  }

  @Get('fee')
  fee(@Query('to') to = '') {
    return this.svc.fee(to.slice(0, 20))
  }
}

/** A signed-in wallet's cross-chain transfers. */
@Controller('v1/stellar/accounts/:address/cross-chain')
@UseGuards(StellarAuthGuard)
export class WalletCrossChainController {
  constructor(@Inject(CrossChainService) private readonly svc: CrossChainService) {}

  @Post()
  @HttpCode(201)
  create(@StellarAddress() wallet: string, @ZBody(crossChainCreate) b: z.infer<typeof crossChainCreate>) {
    return this.svc.create(wallet, b)
  }

  @Get()
  list(@StellarAddress() wallet: string) {
    return this.svc.list(wallet)
  }

  @Get(':id')
  get(@StellarAddress() wallet: string, @Param('id') id: string) {
    return this.svc.get(wallet, id)
  }
}
