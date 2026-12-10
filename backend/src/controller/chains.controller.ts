import { Controller, Get, Inject, UseGuards } from '@nestjs/common'
import { RateLimit } from '../guards/auth.guards'
import { ChainsService } from '../service/chains.service'

/** The chains Klyro runs: what each can do, where each rule is enforced, how far it was tested. */
@Controller('v1/chains')
export class ChainsController {
  constructor(@Inject(ChainsService) private readonly svc: ChainsService) {}

  @Get()
  @UseGuards(RateLimit('chains', 120, 60))
  list() {
    return this.svc.list()
  }
}
