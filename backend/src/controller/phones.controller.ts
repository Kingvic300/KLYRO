/** Link a phone number to a wallet with a code, and find a wallet by phone number. */
import { Controller, Delete, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common'
import { BodyReader, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { PhonesService } from '../service/phones.service'

@Controller('v1/stellar')
export class PhonesController {
  constructor(@Inject(PhonesService) private readonly svc: PhonesService) {}

  @Get('accounts/:address/phone')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressPhone(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressPhone(wallet)
  }

  @Post('accounts/:address/phone/start')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressPhoneStart(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressPhoneStart(wallet, body)
  }

  @Post('accounts/:address/phone/verify')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressPhoneVerify(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressPhoneVerify(wallet, body)
  }

  @Delete('accounts/:address/phone')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressPhone(@StellarAddress() wallet: string) {
    return this.svc.deleteAccountsByAddressPhone(wallet)
  }

  @Get('accounts/:address/phone-lookup')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressPhoneLookup(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.getAccountsByAddressPhoneLookup(wallet, query)
  }
}
