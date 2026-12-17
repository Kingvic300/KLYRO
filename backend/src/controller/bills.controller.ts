/** Airtime, data, electricity and TV: catalog, customer check, pay, cancel and list. */
import { Controller, Get, HttpCode, Inject, Post, UseGuards, Param } from '@nestjs/common'
import { BodyReader, IpHash, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { BillsService } from '../service/bills.service'

@Controller('v1/stellar')
export class BillsController {
  constructor(@Inject(BillsService) private readonly svc: BillsService) {}

  @Get('bills/catalog')
  getBillsCatalog(@QueryReader() query: Reader) {
    return this.svc.getBillsCatalog(query)
  }

  @Post('bills/verify')
  @HttpCode(200)
  postBillsVerify(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postBillsVerify(ipHash, body)
  }

  @Post('accounts/:address/bills')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressBills(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressBills(wallet, body)
  }

  @Post('accounts/:address/bills/:id/cancel')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressBillsByIdCancel(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressBillsByIdCancel(id, wallet)
  }

  @Get('accounts/:address/bills')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressBills(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressBills(wallet)
  }
}
