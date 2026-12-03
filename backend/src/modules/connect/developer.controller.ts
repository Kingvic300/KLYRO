import { Controller, Get, HttpCode, Inject, Post, UseGuards } from '@nestjs/common'
import { BodyReader, StellarAddress, type Reader } from '../../common/decorators/params'
import { StellarAuthGuard } from '../../common/guards/auth.guards'
import { DeveloperService } from './developer.service'

@Controller('v1/stellar')
export class DeveloperController {
  constructor(@Inject(DeveloperService) private readonly svc: DeveloperService) {}

  @Get('accounts/:address/developer')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressDeveloper(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressDeveloper(wallet)
  }

  @Post('accounts/:address/developer')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressDeveloper(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressDeveloper(wallet, body)
  }
}
