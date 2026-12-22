/** @usernames: look up, quote, rent or renew a premium one, and release. The rest of a Klyro ID is in universal-id.controller.ts. */
import { Controller, Delete, Get, Headers, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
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
  deleteAccountsByAddressUsername(@StellarAddress() wallet: string, @IpHash() ipHash: string, @Headers('authorization') auth: string | undefined) {
    return this.svc.deleteAccountsByAddressUsername(wallet, ipHash, auth)
  }
}
