/** Backup passkeys (Bitcoin, Gno), the recovery code (Base, Monad, Bitcoin, Gno) and email recovery (Stellar): turning them on and off, and using them after losing every passkey. */
import { Controller, Delete, Get, HttpCode, Inject, Post, Put, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { BodyReader, IpHash, StellarAddress, type Reader } from '../decorators/params.decorator'
import { RateLimit, StellarAuthGuard } from '../guards/auth.guards'
import { EvmWalletService } from '../service/evm-wallet.service'
import { PasskeyVaultService } from '../service/passkey-vault.service'
import { RecoveryCodeService } from '../service/recovery-code.service'
import { askForHelp } from '../service/admin/staff-recovery'
import { stellarNet } from '../service/stellar/net'
import { bindEmail, emailRecoveryState, startEmailRecovery, verifyEmailRecovery } from '../service/stellar/email-recovery'

const start = z.object({ email: z.string().trim().toLowerCase().email().max(254), wallet: z.string().regex(/^C[A-Z2-7]{55}$/).optional(), publicKey: z.string().min(40).max(120), credentialId: z.string().max(1024) })
const help = start.pick({ publicKey: true, credentialId: true }).extend({ wallet: z.string().regex(/^C[A-Z2-7]{55}$/) })
const verify = z.object({ id: z.string().min(10).max(64), code: z.string().regex(/^\d{6}$/) })

@Controller('v1')
export class RecoveryCodeController {
  constructor(
    @InjectCtx() private readonly ctx: Ctx,
    @Inject(RecoveryCodeService) private readonly codes: RecoveryCodeService,
    @Inject(PasskeyVaultService) private readonly vaults: PasskeyVaultService,
    @Inject(EvmWalletService) private readonly evm: EvmWalletService,
  ) {}

  @Get('stellar/accounts/:address/recovery-code')
  @UseGuards(StellarAuthGuard)
  get(@StellarAddress() wallet: string) {
    return this.codes.get(wallet)
  }

  @Put('stellar/accounts/:address/recovery-code')
  @UseGuards(StellarAuthGuard, RateLimit('rcode:save', 10, 3600, 'wallet'))
  save(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.codes.save(wallet, body)
  }

  @Delete('stellar/accounts/:address/recovery-code')
  @UseGuards(StellarAuthGuard, RateLimit('rcode:remove', 10, 3600, 'wallet'))
  remove(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.codes.remove(wallet, body)
  }

  /** The encrypted Bitcoin and Gno keys, one copy for each passkey that can open them. */
  @Get('stellar/accounts/:address/passkey-vaults')
  @UseGuards(StellarAuthGuard)
  listVaults(@StellarAddress() wallet: string) {
    return this.vaults.list(wallet)
  }

  @Put('stellar/accounts/:address/passkey-vaults')
  @UseGuards(StellarAuthGuard, RateLimit('pkvault:save', 20, 3600, 'wallet'))
  saveVault(@StellarAddress() wallet: string, @BodyReader() body: Reader) {
    return this.vaults.save(wallet, body)
  }

  /** Google's id for Klyro's app, when people can keep their half in their own Google Drive. Klyro's server takes no part in that. */
  @Get('recovery-code/config')
  config() {
    return { google: this.ctx.cfg.GOOGLE_CLIENT_ID ?? null }
  }

  /** Klyro's half of a code kept in two. Signed by a passkey the wallet's contract accepts now. */
  @Post('recovery-code/half')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:half', 10, 3600))
  half(@BodyReader() body: Reader) {
    return this.codes.half(body)
  }

  @Post('recovery-code/open')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:open', 20, 600))
  open(@BodyReader() body: Reader) {
    return this.codes.open(body)
  }

  @Post('recovery-code/evm/prepare')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:evm', 30, 600))
  evmPrepare(@Req() req: Request) {
    return this.evm.prepareByCode(req)
  }

  @Post('recovery-code/evm/submit')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:evm', 30, 600))
  evmSubmit(@Req() req: Request) {
    return this.evm.submitByCode(req)
  }

  @Post('recovery-code/btc/info')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:btc', 30, 600))
  btcInfo(@BodyReader() body: Reader) {
    return this.codes.btcInfo(body)
  }

  @Post('recovery-code/sol/info')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:sol', 60, 600))
  solInfo(@BodyReader() body: Reader) {
    return this.codes.solInfo(body)
  }

  @Post('recovery-code/sol/broadcast')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:sol', 60, 600))
  solBroadcast(@BodyReader() body: Reader) {
    return this.codes.solBroadcast(body)
  }

  @Post('recovery-code/sui/prepare')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:sui', 30, 600))
  suiPrepare(@BodyReader() body: Reader) {
    return this.codes.suiPrepare(body)
  }

  @Post('recovery-code/sui/submit')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:sui', 30, 600))
  suiSubmit(@BodyReader() body: Reader) {
    return this.codes.suiSubmit(body)
  }

  @Post('recovery-code/btc/broadcast')
  @HttpCode(200)
  @UseGuards(RateLimit('rcode:btc', 30, 600))
  btcBroadcast(@BodyReader() body: Reader) {
    return this.codes.btcBroadcast(body)
  }

  @Get('stellar/accounts/:address/email-recovery')
  @UseGuards(StellarAuthGuard)
  emailState(@StellarAddress() wallet: string) {
    return emailRecoveryState(this.ctx, wallet)
  }

  /** Fixes the email that will recover this wallet, just before its owner adds the email guardian with a passkey. */
  @Post('stellar/accounts/:address/email-recovery')
  @HttpCode(200)
  @UseGuards(StellarAuthGuard, RateLimit('rcm:bind', 10, 3600, 'wallet'))
  bindEmail(@StellarAddress() wallet: string) {
    return bindEmail(this.ctx, wallet)
  }

  /** Whether this server can recover by email at all, and Klyro's guardian address. Says nothing about any wallet. */
  @Get('email-recovery')
  emailOn() {
    const guardian = this.ctx.email ? stellarNet(this.ctx)?.emailGuardian?.publicKey() : undefined
    return { enabled: !!guardian, guardian: guardian ?? null }
  }

  @Post('email-recovery/start')
  @HttpCode(200)
  startEmail(@IpHash() ip: string, @BodyReader() body: Reader) {
    return startEmailRecovery(this.ctx, ip, body(start))
  }

  /** Lost the email too: a code to give Klyro, who can approve this phone as the account's guardian. Starts nothing by itself. */
  @Post('email-recovery/help')
  @HttpCode(200)
  @UseGuards(RateLimit('rcm:help', 5, 3600))
  help(@IpHash() ip: string, @BodyReader() body: Reader) {
    return askForHelp(this.ctx, ip, body(help))
  }

  @Post('email-recovery/verify')
  @HttpCode(200)
  verifyEmail(@IpHash() ip: string, @BodyReader() body: Reader) {
    return verifyEmailRecovery(this.ctx, ip, body(verify))
  }
}
