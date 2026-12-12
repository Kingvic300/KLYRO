import { Controller, HttpCode, Inject, Post, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { ZBody } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { AssistantService, askBody } from '../service/assistant.service'

/** The in-app helper: questions about Klyro, answered from its memory and the live config. Signed-in wallets only. */
@Controller('v1/stellar')
export class AssistantController {
  constructor(@Inject(AssistantService) private readonly svc: AssistantService) {}

  @Post('assistant')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard, RateLimit('st:assistant', (ctx) => ctx.cfg.ASSISTANT_PER_HOUR, 3600, 'wallet'))
  ask(@ZBody(askBody) b: z.infer<typeof askBody>) {
    return this.svc.ask(b)
  }
}
