/** A developer's Klyro Connect apps: create, edit, rotate keys and webhook secrets, delete. */
import { Controller, Delete, Get, Headers, HttpCode, Inject, Param, Post, Put, UseGuards } from '@nestjs/common'
import { BodyReader, QueryReader, StellarAddress, type Reader } from '../decorators/params.decorator'
import { StellarAuthGuard } from '../guards/auth.guards'
import { DevAppsService } from '../service/dev-apps.service'

@Controller('v1/stellar')
export class DevAppsController {
  constructor(@Inject(DevAppsService) private readonly svc: DevAppsService) {}

  @Get('accounts/:address/apps')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressApps(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressApps(wallet)
  }

  @Post('accounts/:address/apps')
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressApps(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressApps(wallet, body)
  }

  @Put('accounts/:address/apps/:id')
  @UseGuards(StellarAuthGuard)
  putAccountsByAddressAppsById(@Param('id') id: string, @StellarAddress() wallet: string, @Headers('authorization') authorization: string | undefined, @BodyReader() body: Reader) {
    return this.svc.putAccountsByAddressAppsById(id, wallet, authorization, body)
  }

  @Post('accounts/:address/apps/:id/rotate')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressAppsByIdRotate(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressAppsByIdRotate(id, wallet)
  }

  @Post('accounts/:address/apps/:id/read-key')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressAppsByIdReadKey(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressAppsByIdReadKey(id, wallet)
  }

  @Delete('accounts/:address/apps/:id/read-key')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressAppsByIdReadKey(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.deleteAccountsByAddressAppsByIdReadKey(id, wallet)
  }

  @Get('accounts/:address/apps/:id/webhook-secret')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressAppsByIdWebhookSecret(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressAppsByIdWebhookSecret(id, wallet)
  }

  @Post('accounts/:address/apps/:id/webhook-secret/rotate')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressAppsByIdWebhookSecretRotate(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.postAccountsByAddressAppsByIdWebhookSecretRotate(id, wallet)
  }

  @Get('accounts/:address/apps/:id/webhooks')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressAppsByIdWebhooks(@Param('id') id: string, @StellarAddress() wallet: string, @QueryReader() query: Reader) {
    return this.svc.getAccountsByAddressAppsByIdWebhooks(id, wallet, query)
  }

  @Post('accounts/:address/apps/:id/webhooks/resend')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  postAccountsByAddressAppsByIdWebhooksResend(@Param('id') id: string, @StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.svc.postAccountsByAddressAppsByIdWebhooksResend(id, wallet, body)
  }

  @Delete('accounts/:address/apps/:id')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard)
  deleteAccountsByAddressAppsById(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.deleteAccountsByAddressAppsById(id, wallet)
  }

  @Get('accounts/:address/developer/billing')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressDeveloperBilling(@StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressDeveloperBilling(wallet)
  }

  @Get('accounts/:address/apps/:id/problems')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressAppsByIdProblems(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressAppsByIdProblems(id, wallet)
  }

  @Get('accounts/:address/apps/:id/usage')
  @UseGuards(StellarAuthGuard)
  getAccountsByAddressAppsByIdUsage(@Param('id') id: string, @StellarAddress() wallet: string) {
    return this.svc.getAccountsByAddressAppsByIdUsage(id, wallet)
  }
}
