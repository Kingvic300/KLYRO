import { Controller, Get, Headers, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, StellarAddress, type Reader } from '../../common/decorators/params'
import { StellarAuthGuard } from '../../common/guards/auth.guards'
import { KycService } from './kyc.service'

@Controller('v1/stellar')
export class KycController {
  constructor(@Inject(KycService) private readonly svc: KycService) {}

  @Get('accounts/:address/kyc')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressKyc(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressKyc(wallet)
  }

  @Post('accounts/:address/kyc/address')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressKycAddress(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressKycAddress(wallet, body)
  }

  @Post('admin/kyc/:address/review')
  @HttpCode(200)
  postAdminKycByAddressReview(@Param('address') addressParam: string, @Headers('authorization') authorizationH: string | undefined, @BodyReader() body: Reader) {
    return this.svc.postAdminKycByAddressReview(addressParam, authorizationH, body)
  }

  @Post('accounts/:address/kyc/nin')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  verifyNin(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.verify('nin', wallet, body)
  }

  @Post('accounts/:address/kyc/bvn')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  verifyBvn(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.verify('bvn', wallet, body)
  }
}
