/** Health: which features this deployment can serve, and readiness of its dependencies. */
import { Controller, Get, Inject, Res } from '@nestjs/common'
import type { Response } from 'express'
import { HealthService } from '../service/health.service'

@Controller()
export class HealthController {
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  @Get('health')
  get() {
    return this.health.health()
  }

  @Get('v1/health/ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const out = await this.health.ready()
    res.status(out.status)
    return out.body
  }
}
