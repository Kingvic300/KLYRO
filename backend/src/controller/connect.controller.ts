import { Controller, Get, HttpCode, Inject, Param, Post, Res, UseGuards, UseInterceptors } from '@nestjs/common'
import { IdempotencyInterceptor } from '../interceptors/idempotency.interceptor'
import type { Response } from 'express'
import { BodyReader, IpHash, QueryReader, Var, type Reader } from '../decorators/params.decorator'
import { ConnectKeyGuard } from '../guards/connect-key.guard'
import type { DevApp } from '../service/connect/connect'
import { ConnectService } from '../service/connect.service'

/** Writes take an optional Idempotency-Key header (see IdempotencyInterceptor). */
@Controller('v1/connect')
@UseInterceptors(IdempotencyInterceptor)
export class ConnectController {
  constructor(@Inject(ConnectService) private readonly svc: ConnectService) {}

  @Get('apps/:id')
  getAppsById(@Param('id') id: string, @IpHash() ipHash: string) {
    return this.svc.getAppsById(id, ipHash)
  }

  @Post('apps/:id/events')
  @HttpCode(200)
  postAppsByIdEvents(@Param('id') id: string, @IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAppsByIdEvents(id, ipHash, body)
  }

  @Post('payment-requests')
  @UseGuards(ConnectKeyGuard)
  postPaymentRequests(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postPaymentRequests(devApp, body)
  }

  @Get('payment-requests')
  @UseGuards(ConnectKeyGuard)
  getPaymentRequests(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getPaymentRequests(devApp, query)
  }

  @Post('payment-requests/:id/refunds')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postPaymentRequestsRefunds(@Param('id') id: string, @Var('devApp') devApp: DevApp, @BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postPaymentRequestsRefunds(id, devApp, body, res)
  }

  @Get('payment-requests/:id/refunds')
  @UseGuards(ConnectKeyGuard)
  getPaymentRequestsRefunds(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getPaymentRequestsRefunds(id, devApp)
  }

  @Get('payment-requests/:id')
  @UseGuards(ConnectKeyGuard)
  getPaymentRequestsById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getPaymentRequestsById(id, devApp)
  }

  @Get('naira/rate')
  @UseGuards(ConnectKeyGuard)
  getNairaRate() {
    return this.svc.getNairaRate()
  }

  @Get('naira/networks')
  @UseGuards(ConnectKeyGuard)
  getNairaNetworks() {
    return this.svc.getNairaNetworks()
  }

  @Get('naira/quote')
  @UseGuards(ConnectKeyGuard)
  getNairaQuote(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getNairaQuote(devApp, query)
  }

  @Post('naira/customers')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postNairaCustomers(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postNairaCustomers(devApp, body)
  }

  @Get('naira/customers/:ref')
  @UseGuards(ConnectKeyGuard)
  getNairaCustomersByRef(@Param('ref') ref: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getNairaCustomersByRef(ref, devApp)
  }

  @Post('naira/orders')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postNairaOrders(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postNairaOrders(devApp, body, res)
  }

  @Get('naira/orders/:id')
  @UseGuards(ConnectKeyGuard)
  getNairaOrdersById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getNairaOrdersById(id, devApp)
  }

  @Get('naira/orders')
  @UseGuards(ConnectKeyGuard)
  getNairaOrders(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getNairaOrders(devApp, query)
  }

  @Get('naira/banks')
  @UseGuards(ConnectKeyGuard)
  getNairaBanks() {
    return this.svc.getNairaBanks()
  }

  @Post('naira/verify-bank')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postNairaVerifyBank(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postNairaVerifyBank(devApp, body)
  }

  @Post('naira/payouts')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postNairaPayouts(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postNairaPayouts(devApp, body, res)
  }

  @Get('networks')
  @UseGuards(ConnectKeyGuard)
  getNetworks(@Var('devApp') devApp: DevApp) {
    return this.svc.getNetworks(devApp)
  }

  @Get('transfers/assets')
  @UseGuards(ConnectKeyGuard)
  getTransferAssets() {
    return this.svc.getTransferAssets()
  }

  /** One coin on its own network: an unsigned transaction for the sender's own wallet. */
  @Post('transfers')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postTransfers(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postTransfers(devApp, body)
  }

  @Get('transfers/:chain/:txHash')
  @UseGuards(ConnectKeyGuard)
  getTransfer(@Param('chain') chain: string, @Param('txHash') txHash: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getTransfer(devApp, chain, txHash)
  }

  @Get('swaps/assets')
  @UseGuards(ConnectKeyGuard)
  getSwapAssets() {
    return this.svc.getSwapAssets()
  }

  @Post('swaps/quote')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postSwapQuote(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postSwapQuote(devApp, body)
  }

  @Post('swaps')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postSwaps(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postSwaps(devApp, body, res)
  }

  @Get('swaps')
  @UseGuards(ConnectKeyGuard)
  getSwaps(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getSwaps(devApp, query)
  }

  @Get('swaps/:id')
  @UseGuards(ConnectKeyGuard)
  getSwapsById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getSwapsById(id, devApp)
  }

  @Post('swaps/:id/deposit')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postSwapsDeposit(@Param('id') id: string, @Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postSwapsDeposit(id, devApp, body)
  }

  @Post('swaps/:id/cancel')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postSwapsCancel(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.postSwapsCancel(id, devApp)
  }

  /** Public, for the popup: the terms a person is about to approve. */
  @Get('apps/:id/schedules/:schedule')
  getAppsSchedule(@Param('id') id: string, @Param('schedule') schedule: string, @IpHash() ipHash: string) {
    return this.svc.getAppsSchedule(id, schedule, ipHash)
  }

  @Get('bills/products')
  @UseGuards(ConnectKeyGuard)
  getBillProducts(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getBillProducts(devApp, query)
  }

  @Post('bills/verify')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postBillVerify(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postBillVerify(devApp, body)
  }

  @Post('bills')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postBills(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postBills(devApp, body, res)
  }

  @Get('bills')
  @UseGuards(ConnectKeyGuard)
  getBills(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getBills(devApp, query)
  }

  @Get('bills/:id')
  @UseGuards(ConnectKeyGuard)
  getBillsById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getBillsById(id, devApp)
  }

  @Post('bills/:id/cancel')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postBillsCancel(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.postBillsCancel(id, devApp)
  }

  @Post('receives')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postReceives(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postReceives(devApp, body, res)
  }

  @Get('receives')
  @UseGuards(ConnectKeyGuard)
  getReceives(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getReceives(devApp, query)
  }

  @Get('receives/:id')
  @UseGuards(ConnectKeyGuard)
  getReceivesById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getReceivesById(id, devApp)
  }

  /** Names the transaction that paid. */
  @Post('receives/:id/paid')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postReceivesPaid(@Param('id') id: string, @Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postReceivesPaid(id, devApp, body)
  }

  @Post('receives/:id/cancel')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postReceivesCancel(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.postReceivesCancel(id, devApp)
  }

  @Post('schedules')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postSchedules(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postSchedules(devApp, body, res)
  }

  @Get('schedules')
  @UseGuards(ConnectKeyGuard)
  getSchedules(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getSchedules(devApp, query)
  }

  @Get('schedules/:id')
  @UseGuards(ConnectKeyGuard)
  getSchedulesById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getSchedulesById(id, devApp)
  }

  @Post('schedules/:id/cancel')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postSchedulesCancel(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.postSchedulesCancel(id, devApp)
  }

  @Get('accounts/:address/balance')
  @UseGuards(ConnectKeyGuard)
  getAccountsBalance(@Param('address') address: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getAccountsBalance(address, devApp)
  }

  @Get('accounts/:address/networks')
  @UseGuards(ConnectKeyGuard)
  getAccountsNetworks(@Param('address') address: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getAccountsNetworks(address, devApp)
  }

  @Get('accounts/:address/history')
  @UseGuards(ConnectKeyGuard)
  getAccountsHistory(@Param('address') address: string, @Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getAccountsHistory(address, devApp, query)
  }

  @Post('payouts/klyro')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postKlyroPayouts(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postKlyroPayouts(devApp, body, res)
  }

  @Get('payouts/klyro')
  @UseGuards(ConnectKeyGuard)
  getKlyroPayouts(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getKlyroPayouts(devApp, query)
  }

  @Get('payouts/klyro/:id')
  @UseGuards(ConnectKeyGuard)
  getKlyroPayoutsById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getKlyroPayoutsById(id, devApp)
  }

  @Get('cashouts/:id')
  @UseGuards(ConnectKeyGuard)
  getCashoutsById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getCashoutsById(id, devApp)
  }

  @Get('accounts/:address')
  @UseGuards(ConnectKeyGuard)
  getAccountsByAddress(@Param('address') address: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getAccountsByAddress(address, devApp)
  }

  @Get('naira/payouts/networks')
  @UseGuards(ConnectKeyGuard)
  getNairaPayoutNetworks() {
    return this.svc.getNairaPayoutNetworks()
  }

  @Post('naira/payouts/quote')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postNairaPayoutQuote(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postNairaPayoutQuote(devApp, body)
  }

  @Post('naira/payouts/:id/cancel')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postNairaPayoutsCancel(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.postNairaPayoutsCancel(id, devApp)
  }

  @Get('naira/payouts/:id')
  @UseGuards(ConnectKeyGuard)
  getNairaPayoutsById(@Param('id') id: string, @Var('devApp') devApp: DevApp) {
    return this.svc.getNairaPayoutsById(id, devApp)
  }

  @Get('naira/payouts')
  @UseGuards(ConnectKeyGuard)
  getNairaPayouts(@Var('devApp') devApp: DevApp, @QueryReader() query: Reader) {
    return this.svc.getNairaPayouts(devApp, query)
  }

  @Post('verify-message')
  @HttpCode(200)
  @UseGuards(ConnectKeyGuard)
  postVerifyMessage(@Var('devApp') devApp: DevApp, @BodyReader() body: Reader) {
    return this.svc.postVerifyMessage(devApp, body)
  }

  @Get('message-challenge')
  getMessageChallenge(@QueryReader() query: Reader) {
    return this.svc.getMessageChallenge(query)
  }
}
