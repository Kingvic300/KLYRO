/** The Stellar wallet, the main product: accounts, passkey sign-in, prepare and submit, state, swaps, approvals, requests and automations. */
import { Controller, Delete, Get, Headers, HttpCode, Inject, Param, Post, Put, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import { BodyReader, IpHash, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { StellarService } from '../service/stellar.service'

@Controller('v1/stellar')
export class StellarController {
  constructor(@Inject(StellarService) private readonly svc: StellarService) {}

  @Get('swap/quote')
  @UseGuards(RateLimit('st:swapq', 60, 60))
  getSwapQuote(@QueryReader() query: Reader) {
    return this.svc.getSwapQuote(query)
  }

  @Get('config')
  getConfig(@Res({ passthrough: true }) res: Response) {
    return this.svc.getConfig(res)
  }

  @Get('transparency')
  @UseGuards(RateLimit('st:transparency', 60, 60))
  getTransparency() {
    return this.svc.getTransparency()
  }

  @Get('health')
  getHealth() {
    return this.svc.getHealth()
  }

  @Post('accounts')
  @UseGuards(RateLimit('st:create', (ctx) => ctx.cfg.STELLAR_CREATE_PER_IP_PER_DAY, 86_400))
  postAccounts(@IpHash() ipHash: string, @BodyReader() body: Reader, @Headers('origin') origin: string | undefined) {
    return this.svc.postAccounts(ipHash, body, origin)
  }

  @Get('accounts/lookup')
  @UseGuards(RateLimit('st:lookup', 60, 60))
  getAccountsLookup(@QueryReader() query: Reader) {
    return this.svc.getAccountsLookup(query)
  }

  @Get('accounts/:address/state')
  @UseGuards(RateLimit('st:state', 120, 60))
  getAccountsByAddressState(@Param('address') addressParam: string) {
    return this.svc.getAccountsByAddressState(addressParam)
  }

  @Post('auth/challenge')
  @HttpCode(200)
  @UseGuards(RateLimit('st:challenge', 30, 60))
  postAuthChallenge(@BodyReader() body: Reader) {
    return this.svc.postAuthChallenge(body)
  }

  @Post('auth/discover')
  @HttpCode(200)
  @UseGuards(RateLimit('st:challenge', 30, 60))
  postAuthDiscover() {
    return this.svc.postAuthDiscover()
  }

  @Post('auth/discover/verify')
  @HttpCode(200)
  @UseGuards(RateLimit('st:verify', 30, 60))
  postAuthDiscoverVerify(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAuthDiscoverVerify(ipHash, body)
  }

  @Post('handoff')
  @HttpCode(200)
  @UseGuards(RateLimit('st:handoff', 20, 3600))
  postHandoff(@Headers('user-agent') userAgentH: string | undefined) {
    return this.svc.postHandoff(userAgentH)
  }

  @Get('handoff/:id')
  @UseGuards(RateLimit('st:handoffpoll', 120, 60))
  getHandoffById(@Param('id') id: string) {
    return this.svc.getHandoffById(id)
  }

  @Get('handoff/:id/info')
  getHandoffByIdInfo(@Param('id') id: string) {
    return this.svc.getHandoffByIdInfo(id)
  }

  @Post('accounts/:address/handoff/:id/approve')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressHandoffByIdApprove(@Param('id') id: string, @StellarAddress() wallet: string, @IpHash() ipHash: string, @BodyReader() body: Reader, @Headers('authorization') authorizationH?: string) {
    return this.svc.postAccountsByAddressHandoffByIdApprove(id, wallet, ipHash, body, authorizationH)
  }

  @Post('auth/verify')
  @HttpCode(200)
  @UseGuards(RateLimit('st:verify', 30, 60))
  postAuthVerify(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAuthVerify(ipHash, body)
  }

  @Post('prepare')
  @HttpCode(200)
  @UseGuards(RateLimit('st:prepare', 60, 60))
  postPrepare(@BodyReader() body: Reader, @Res({ passthrough: true }) res: Response) {
    return this.svc.postPrepare(body, res)
  }

  @Post('accounts/:address/approvals')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressApprovals(@Headers('user-agent') userAgentH: string | undefined, @StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressApprovals(userAgentH, wallet, body)
  }

  @Get('push/key')
  getPushKey() {
    return this.svc.getPushKey()
  }

  @Put('accounts/:address/push')
  @UseGuards(StellarAuthGuard, RateLimit('st:push', 20, 3600))
  putAccountsByAddressPush(@Headers('user-agent') userAgentH: string | undefined, @StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.putAccountsByAddressPush(userAgentH, wallet, body)
  }

  @Delete('accounts/:address/push')
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressPush(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.deleteAccountsByAddressPush(wallet, body)
  }

  @Get('accounts/:address/approvals')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressApprovals(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressApprovals(wallet)
  }

  @Get('accounts/:address/approvals/:id')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressApprovalsById(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressApprovalsById(id, wallet)
  }

  @Post('accounts/:address/approvals/:id/decline')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressApprovalsByIdDecline(@Param('id') idParam: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressApprovalsByIdDecline(idParam, wallet)
  }

  @Post('submit')
  @HttpCode(200)
  @UseGuards(RateLimit('st:submit', 30, 60))
  postSubmit(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postSubmit(ipHash, body)
  }

  @Post('submit-session')
  @HttpCode(200)
  @UseGuards(RateLimit('st:submit', 30, 60))
  postSubmitSession(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postSubmitSession(ipHash, body)
  }

  @Get('accounts/:address/sends')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressSends(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressSends(wallet)
  }

  @Get('accounts/:address/timeline')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressTimeline(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.getAccountsByAddressTimeline(wallet, query)
  }

  @Get('accounts/:address/insights')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressInsights(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressInsights(wallet)
  }

  @Get('accounts/:address/wrapped')
  @UseGuards(StellarAuthGuard, RateLimit('st:wrapped', 30, 60))
  getAccountsByAddressWrapped(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.getAccountsByAddressWrapped(wallet, query)
  }

  @Get('accounts/:address/search')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressSearch(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.getAccountsByAddressSearch(wallet, query)
  }

  @Get('accounts/:address/incoming')
  @UseGuards(RateLimit('st:incoming', 30, 60))
  getAccountsByAddressIncoming(@Param('address') addressParam: string) {
    return this.svc.getAccountsByAddressIncoming(addressParam)
  }

  @Get('accounts/:address/sessions/:key')
  @UseGuards(RateLimit('st:session', 60, 60))
  getAccountsByAddressSessionsByKey(@Param('key') key: string, @Param('address') address: string) {
    return this.svc.getAccountsByAddressSessionsByKey(key, address)
  }

  @Post('pay/requests')
  @UseGuards(RateLimit('st:payreq', 30, 3600))
  postPayRequests(@BodyReader() body: Reader) {
    return this.svc.postPayRequests(body)
  }

  @Get('pay/requests/:id')
  @UseGuards(RateLimit('st:payreq-get', 120, 60))
  getPayRequestsById(@Param('id') id: string) {
    return this.svc.getPayRequestsById(id)
  }

  @Get('pay/requests')
  @UseGuards(RateLimit('st:payreq-list', 60, 60))
  getPayRequests(@QueryReader() query: Reader) {
    return this.svc.getPayRequests(query)
  }

  @Post('accounts/:address/asks')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressAsks(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressAsks(wallet, body)
  }

  @Get('accounts/:address/referrals')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressReferrals(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressReferrals(wallet)
  }

  @Get('accounts/:address/asks/incoming')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressAsksIncoming(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressAsksIncoming(wallet)
  }

  @Post('accounts/:address/requests/:id/cancel')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressRequestsByIdCancel(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressRequestsByIdCancel(id, wallet)
  }

  @Post('accounts/:address/asks/:id/decline')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressAsksByIdDecline(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressAsksByIdDecline(id, wallet)
  }

  @Get('accounts/:address/month')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressMonth(@StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.getAccountsByAddressMonth(wallet, query)
  }

  @Get('receipts/:hash')
  @UseGuards(RateLimit('st:receipt', 120, 60))
  getReceiptsByHash(@Param('hash') hash: string) {
    return this.svc.getReceiptsByHash(hash)
  }

  @Get('accounts/:address/shared-apps')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressSharedApps(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressSharedApps(wallet)
  }

  @Post('accounts/:address/shared-apps')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressSharedApps(@StellarAddress() wallet: string, @IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressSharedApps(wallet, ipHash, body)
  }

  @Delete('accounts/:address/shared-apps/:id')
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressSharedAppsById(@Param('id') id: string, @StellarAddress() wallet: string, @IpHash() ipHash: string) {
    return this.svc.deleteAccountsByAddressSharedAppsById(id, wallet, ipHash)
  }

  @Get('accounts/:address/recurring')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressRecurring(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressRecurring(wallet)
  }

  @Post('accounts/:address/recurring')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressRecurring(@StellarAddress() wallet: string, @IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressRecurring(wallet, ipHash, body)
  }

  /** One link, many people, a share each: what whoever opens it sees. */
  @Get('giveaways/:id')
  @UseGuards(RateLimit('st:giveaway', 60, 60))
  getGiveawaysById(@Param('id') id: string) {
    return this.svc.getGiveawaysById(id)
  }

  @Get('accounts/:address/giveaways')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressGiveaways(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressGiveaways(wallet)
  }

  @Post('accounts/:address/giveaways')
  @UseGuards(StellarAuthGuard, RateLimit('st:giveaway-make', 20, 3600))
  postAccountsByAddressGiveaways(@StellarAddress() wallet: string, @IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressGiveaways(wallet, ipHash, body)
  }

  /** The signed-in wallet takes its one share. */
  @Post('accounts/:address/giveaways/:id/claim')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard, RateLimit('st:giveaway-claim', 20, 3600))
  postAccountsByAddressGiveawaysClaim(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressGiveawaysClaim(id, wallet)
  }

  @Delete('accounts/:address/giveaways/:id')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressGiveawaysById(@Param('id') id: string, @StellarAddress() wallet: string, @IpHash() ipHash: string) {
    return this.svc.deleteAccountsByAddressGiveawaysById(id, wallet, ipHash)
  }

  @Get('accounts/:address/automations')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressAutomations(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressAutomations(wallet)
  }

  @Post('accounts/:address/automations')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressAutomations(@StellarAddress() wallet: string, @IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressAutomations(wallet, ipHash, body)
  }

  @Delete('accounts/:address/automations/:id')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressAutomationsById(@Param('id') id: string, @StellarAddress() wallet: string, @IpHash() ipHash: string) {
    return this.svc.deleteAccountsByAddressAutomationsById(id, wallet, ipHash)
  }

  @Get('accounts/:address/payday')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressPayday(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressPayday(wallet)
  }

  @Put('accounts/:address/payday')
  @UseGuards(StellarAuthGuard)
  putAccountsByAddressPayday(@StellarAddress() wallet: string, @IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.putAccountsByAddressPayday(wallet, ipHash, body)
  }

  @Delete('accounts/:address/payday')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressPayday(@StellarAddress() wallet: string, @IpHash() ipHash: string) {
    return this.svc.deleteAccountsByAddressPayday(wallet, ipHash)
  }

  @Get('accounts/:address/night-guard')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressNightGuard(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressNightGuard(wallet)
  }

  @Put('accounts/:address/night-guard')
  @UseGuards(StellarAuthGuard, RateLimit('st:night', 30, 60))
  putAccountsByAddressNightGuard(@StellarAddress() wallet: string, @Headers('authorization') authorizationH: string | undefined, @IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.putAccountsByAddressNightGuard(wallet, authorizationH, ipHash, body)
  }

  @Post('accounts/:address/night-guard/held')
  @UseGuards(StellarAuthGuard, RateLimit('st:nightheld', 30, 60))
  postAccountsByAddressNightGuardHeld(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressNightGuardHeld(wallet, body)
  }

  @Delete('accounts/:address/night-guard/held/:id')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressNightGuardHeldById(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.deleteAccountsByAddressNightGuardHeldById(id, wallet)
  }

  @Delete('accounts/:address/recurring/:id')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressRecurringById(@Param('id') id: string, @StellarAddress() wallet: string, @IpHash() ipHash: string) {
    return this.svc.deleteAccountsByAddressRecurringById(id, wallet, ipHash)
  }
}
