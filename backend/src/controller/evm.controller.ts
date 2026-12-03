import { Controller, Get, Inject, Req } from '@nestjs/common'
import type { Request } from 'express'
import { IpHash, parseQuery } from '../decorators/params.decorator'
import { EvmService, accountQuery } from '../service/evm.service'

@Controller('v1/evm')
export class EvmController {
  constructor(@Inject(EvmService) private readonly evm: EvmService) {}

  @Get('account')
  async account(@IpHash() ip: string, @Req() req: Request) {
    // The limit counts before the query is checked, as before.
    await this.evm.limit(ip)
    return this.evm.account(parseQuery(req, accountQuery))
  }
}
