import { Controller, Headers, HttpCode, Post } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { RawText } from '../decorators/params.decorator'
import { paycrestWebhook } from '../service/stellar/cashout'

/** The one Paycrest webhook URL, for every order type. No network guard: Paycrest sends none. */
@Controller('v1/webhooks')
export class WebhooksController {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  @Post('paycrest')
  @HttpCode(200)
  async paycrest(@RawText() raw: string, @Headers('x-paycrest-signature') signature?: string) {
    return paycrestWebhook(this.ctx, raw, signature)
  }
}
