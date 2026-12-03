import { Controller, Get, Header, Headers, Inject, Param, UseGuards } from '@nestjs/common'
import type { NetworkName } from '../configuration/config'
import { CurrentNetwork } from '../decorators/params.decorator'
import { NetworkGuard, RateLimit, SessionGuard } from '../guards/auth.guards'
import { SystemService } from '../service/system.service'

@Controller('v1')
export class SystemController {
  constructor(@Inject(SystemService) private readonly system: SystemService) {}

  @Get('price/sol')
  @UseGuards(RateLimit('price', 120, 60))
  price() {
    return this.system.price()
  }

  @Get('openapi.json')
  openapi() {
    return this.system.openapi()
  }

  @Get('cron/tick')
  tick(@Headers('authorization') auth?: string) {
    return this.system.tick(auth)
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; charset=UTF-8')
  metrics(@Headers('authorization') auth?: string) {
    return this.system.metrics(auth)
  }

  @Get('protocol')
  @UseGuards(NetworkGuard)
  protocol(@CurrentNetwork() network: NetworkName) {
    return this.system.protocol(network)
  }

  @Get('names/:name')
  @UseGuards(NetworkGuard, SessionGuard, RateLimit('names', 60, 60, 'account'))
  name(@Param('name') name: string) {
    return this.system.name(name)
  }
}
