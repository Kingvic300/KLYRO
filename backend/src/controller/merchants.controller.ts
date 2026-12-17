/** Business directory: search, look up by address, register, and staff review. */
import { Controller, Get, Headers, HttpCode, Inject, Param, Post, UseGuards, UseInterceptors } from '@nestjs/common'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import { BodyReader, IpHash, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { MerchantsService } from '../service/merchants.service'

@Controller('v1/stellar')
export class MerchantsController {
  constructor(@Inject(MerchantsService) private readonly svc: MerchantsService) {}

  @Get('merchants')
  getMerchants(@IpHash() ipHash: string, @QueryReader() query: Reader) {
    return this.svc.getMerchants(ipHash, query)
  }

  @Get('merchants/lookup')
  getMerchantsLookup(@IpHash() ipHash: string, @QueryReader() query: Reader) {
    return this.svc.getMerchantsLookup(ipHash, query)
  }

  @Post('accounts/:address/merchant')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressMerchant(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressMerchant(wallet, body)
  }

  @Get('accounts/:address/merchant')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressMerchant(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressMerchant(wallet)
  }

  @Post('admin/merchants/:id/review')
  @UseInterceptors(StaffAuditInterceptor)
  @HttpCode(200)
  postAdminMerchantsByIdReview(@Param('id') id: string, @Headers('authorization') authorizationH: string | undefined, @BodyReader() body: Reader) {
    return this.svc.postAdminMerchantsByIdReview(id, authorizationH, body)
  }
}
