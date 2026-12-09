import { Controller, Headers, HttpCode, Post } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { RawText } from '../decorators/params.decorator'
import { handleWebhook, liveAdapter } from '../gateway/ngn'
import { linqWebhook } from '../service/stellar/cashout'

/** The one Linq webhook URL, for every chain and order type. No network guard: Linq sends none. */
@Controller('v1/webhooks')
export class WebhooksController {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  @Post('linq')
  @HttpCode(200)
  async linq(@RawText() raw: string, @Headers('x-linq-signature') signature?: string, @Headers('x-linq-timestamp') timestamp?: string) {
    const legacy = this.ctx.cfg.LINQ_ENABLED ? liveAdapter(this.ctx) : null // the older Solana naira rail, only if ever configured
    if (legacy) return handleWebhook(this.ctx, legacy, raw, { signature, timestamp })
    return linqWebhook(this.ctx, raw, signature)
  }
}
