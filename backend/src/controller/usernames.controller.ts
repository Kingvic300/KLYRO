/** @usernames: look up, quote, buy or renew, and release. */
import { Controller, Delete, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, IpHash, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { UsernamesService } from '../service/usernames.service'

@Controller('v1/stellar')
export class UsernamesController {
  constructor(@Inject(UsernamesService) private readonly svc: UsernamesService) {}

  @Get('usernames/:name')
  getUsernamesByName(@Param('name') name: string, @IpHash() ipHash: string) {
    return this.svc.getUsernamesByName(name, ipHash)
  }

  @Get('usernames')
  getUsernames(@IpHash() ipHash: string, @QueryReader() query: Reader) {
    return this.svc.getUsernames(ipHash, query)
  }

  @Get('accounts/:address/username/quote')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressUsernameQuote(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.getAccountsByAddressUsernameQuote(wallet, query)
  }

  @Post('accounts/:address/username/order')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressUsernameOrder(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressUsernameOrder(wallet, body)
  }

  @Delete('accounts/:address/username')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressUsername(@StellarAddress() wallet: string) {
    return this.svc.deleteAccountsByAddressUsername(wallet)
  }
}
