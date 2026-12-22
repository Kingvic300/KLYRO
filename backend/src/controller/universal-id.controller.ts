/** Klyro ID (name@klyro): the public card, resolving a network address, claiming, networks, premium names and history. */
import { Controller, Delete, Get, Headers, HttpCode, Inject, Param, Post, Put, UseGuards, UseInterceptors } from '@nestjs/common'
import { BodyReader, IpHash, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StaffGuard, StellarAuthGuard } from '../guards/auth.guards'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import { UniversalIdService } from '../service/universal-id.service'

@Controller('v1')
export class UniversalIdController {
  constructor(@Inject(UniversalIdService) private readonly svc: UniversalIdService) {}

  @Get('ids/:name')
  card(@Param('name') name: string, @IpHash() ipHash: string) {
    return this.svc.card(name, ipHash)
  }

  @Get('stellar/accounts/:address/id')
  @UseGuards(StellarAuthGuard)
  mine(@StellarAddress() wallet: string) {
    return this.svc.mine(wallet)
  }

  @Post('stellar/accounts/:address/id')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  claim(@StellarAddress() wallet: string, @IpHash() ipHash: string, @Headers('authorization') auth: string | undefined, @BodyReader() body: Reader) {
    return this.svc.claim(wallet, ipHash, auth, body)
  }

  @Delete('stellar/accounts/:address/id')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  giveUp(@StellarAddress() wallet: string, @IpHash() ipHash: string, @Headers('authorization') auth: string | undefined) {
    return this.svc.giveUp(wallet, ipHash, auth)
  }

  @Put('stellar/accounts/:address/id/networks')
  @UseGuards(StellarAuthGuard)
  setNetworks(@StellarAddress() wallet: string, @IpHash() ipHash: string, @Headers('authorization') auth: string | undefined, @BodyReader() body: Reader) {
    return this.svc.setNetworks(wallet, ipHash, auth, body)
  }

  @Put('stellar/accounts/:address/id/link')
  @UseGuards(StellarAuthGuard)
  setLink(@StellarAddress() wallet: string, @IpHash() ipHash: string, @Headers('authorization') auth: string | undefined, @BodyReader() body: Reader) {
    return this.svc.setLink(wallet, ipHash, auth, body)
  }

  @Get('stellar/accounts/:address/id/resolve')
  @UseGuards(StellarAuthGuard)
  resolve(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.resolve(wallet, query)
  }

  @Get('stellar/accounts/:address/id/premium')
  @UseGuards(StellarAuthGuard)
  premium(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.premium(wallet, query)
  }

  @Post('stellar/accounts/:address/id/orders/:id/cancel')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  cancelOrder(@StellarAddress() wallet: string, @Param('id') id: string) {
    return this.svc.cancelOrder(wallet, id)
  }

  @Get('stellar/accounts/:address/id/history')
  @UseGuards(StellarAuthGuard)
  history(@StellarAddress() wallet: string) {
    return this.svc.history(wallet)
  }

  @Post('admin/ids/:name/status')
  @HttpCode(200)
  @UseGuards(StaffGuard)
  @UseInterceptors(StaffAuditInterceptor)
  setStatus(@Param('name') name: string, @Headers('authorization') auth: string | undefined, @BodyReader() body: Reader) {
    return this.svc.setStatus(name, auth, body)
  }
}
