/** Paying a Klyro ID from any wallet: the public payment page's data, its one-time addresses, and Stellar federation. */
import { Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common'
import { BodyReader, IpHash, QueryReader, type Reader } from '../decorators/params.decorator'
import { PayLinkService } from '../service/pay-link.service'

@Controller('v1')
export class PayLinkController {
  constructor(@Inject(PayLinkService) private readonly svc: PayLinkService) {}

  @Get('ids/:name/pay')
  page(@Param('name') name: string, @IpHash() ipHash: string) {
    return this.svc.page(name, ipHash)
  }

  @Post('ids/:name/pay/convert')
  @HttpCode(201)
  convert(@Param('name') name: string, @IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.convert(name, ipHash, body)
  }

  @Get('ids/:name/pay/:network')
  address(@Param('name') name: string, @Param('network') network: string, @IpHash() ipHash: string, @QueryReader() query: Reader) {
    return this.svc.address(name, network, ipHash, query)
  }

  @Get('pay-orders/:id')
  order(@Param('id') id: string, @IpHash() ipHash: string) {
    return this.svc.order(id, ipHash)
  }

  @Get('federation')
  federation(@IpHash() ipHash: string, @QueryReader() query: Reader) {
    return this.svc.federation(ipHash, query)
  }
}
