import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, StellarAddress, type Reader } from '../../common/decorators/params'
import { StellarAuthGuard } from '../../common/guards/auth.guards'
import { OnrampService } from './onramp.service'

@Controller('v1/stellar')
export class OnrampController {
  constructor(@Inject(OnrampService) private readonly svc: OnrampService) {}

  @Get('onramp/options')
  getOnrampOptions() {
    return this.svc.getOnrampOptions()
  }

  @Get('accounts/:address/onramp/customer')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressOnrampCustomer(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressOnrampCustomer(wallet)
  }

  @Post('accounts/:address/onramp/customer')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressOnrampCustomer(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressOnrampCustomer(wallet, body)
  }

  @Post('accounts/:address/onramp')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressOnramp(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressOnramp(wallet, body)
  }

  @Get('accounts/:address/onramp')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressOnramp(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressOnramp(wallet)
  }

  @Get('accounts/:address/onramp/:id')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressOnrampById(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressOnrampById(id, wallet)
  }
}
