/**
 * The wallet's own Solana address: SOL, USDC and USDT. The phone makes the key and signs; here the address is kept, balances are
 * read, and a signed payment is checked and passed on. People pay Solana's fee with their own SOL, so Klyro fronts nothing.
 */
import { Injectable } from '@nestjs/common'
import { assertChainEnabled } from '../chains/switches'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { usdPrice } from '../gateway/market'
import { solBalance, solBroadcast, solOff, solPaymentId, SolRefused, solSendInfo, solStatus, validSolAddress } from '../gateway/solana-wallet'
import { rateLimit } from '../utils/ratelimit'
import { identityOf } from './identity.service'
import { btcAddressOf } from './stellar/buy'
import { assertNotLocked } from './stellar/locks'

/** The most Klyro's fee may come to, in lamports, whatever the price says. The phone refuses more. */
const FEE_CAP = 1_000_000n

export async function solAddressOf(ctx: Ctx, identityId: string): Promise<string | null> {
  const { rows } = await ctx.db.query<{ address: string }>('select address from sol_wallets where identity_id = $1', [identityId])
  return rows[0]?.address ?? null
}

@Injectable()
export class SolWalletService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async get(wallet: string) {
    const why = solOff(this.ctx)
    if (why) return { enabled: false, reason: why, address: null, sol: '0', usdc: '0', usdt: '0' }
    const who = await identityOf(this.ctx, wallet)
    const address = who ? await solAddressOf(this.ctx, who.id) : null
    if (!address) return { enabled: true, address: null, sol: '0', usdc: '0', usdt: '0' }
    const b = await solBalance(this.ctx, address).catch(() => null)
    return { enabled: true, address, sol: b?.lamports ?? '0', usdc: b?.usdc ?? '0', usdt: b?.usdt ?? '0', balanceKnown: !!b }
  }

  /** Set once. The Bitcoin address must be there first: its key is what opens this one, and what a recovery code keeps. */
  async register(wallet: string, address: string) {
    this.off()
    await rateLimit(this.ctx.redis, `sol:reg:${wallet}`, 10, 3600)
    if (!validSolAddress(address)) throw bad('That is not a Solana wallet address.')
    const who = await identityOf(this.ctx, wallet)
    if (!who) throw notFound('No account for this wallet.')
    if (!(await btcAddressOf(this.ctx, who.id))) throw new ApiError(409, 'no_btc_wallet', 'Make your Bitcoin wallet first: the Solana one is made from it.')
    const { rows } = await this.ctx.db.query<{ address: string }>(
      'insert into sol_wallets (identity_id, address) values ($1, $2) on conflict (identity_id) do update set address = sol_wallets.address returning address',
      [who.id, address],
    )
    if (rows[0].address !== address) throw new ApiError(409, 'sol_address_set', 'This account already has a Solana address, and it cannot be changed.')
    return this.get(wallet)
  }

  /** What the phone needs to build a send. `to`: checked on the network, so money is not sent to a token account or a program. */
  async sendInfo(wallet: string, to?: string) {
    const mine = await this.mine(wallet)
    await rateLimit(this.ctx.redis, `sol:info:${wallet}`, 120, 3600)
    if (to && !validSolAddress(to)) throw bad('That is not a Solana wallet address.')
    const [info, klyroFee] = await Promise.all([solSendInfo(this.ctx, mine, to ?? null), this.fee()])
    return { ...info, klyroFee }
  }

  private async fee(): Promise<{ address: string; lamports: string } | null> {
    const address = this.ctx.cfg.SOL_FEE_ADDRESS
    if (!address) return null
    if (!validSolAddress(address)) {
      this.ctx.log.error('SOL_FEE_ADDRESS is not a Solana wallet address: no fee is taken on Solana sends')
      return null
    }
    const usd = await usdPrice(this.ctx, 'solana').catch(() => null)
    if (!usd) return null
    const lamports = BigInt(Math.ceil((this.ctx.cfg.EVM_FEE_MIN_USD / usd) * 1e9))
    return { address, lamports: (lamports < FEE_CAP ? lamports : FEE_CAP).toString() }
  }

  /** Passes on a payment signed on the phone. The same one again is fine: Solana takes it once. */
  async broadcast(wallet: string, tx: string) {
    const mine = await this.mine(wallet)
    await assertNotLocked(this.ctx, wallet)
    await rateLimit(this.ctx.redis, `sol:send:${wallet}`, 200, 3600)
    const id = solPaymentId(tx, mine)
    if (!id) throw new ApiError(400, 'sol_not_yours', 'That transaction is not a payment from your Solana wallet.')
    try {
      await solBroadcast(this.ctx, tx)
    } catch (e) {
      if (!(e instanceof SolRefused)) throw e
      // A copy sent earlier got there: that is a yes.
      if (/already been processed/i.test(e.message)) return { id }
      throw new ApiError(422, 'sol_rejected', `Solana did not accept the payment: ${e.message.slice(0, 160)}`)
    }
    return { id }
  }

  async status(id: string, lastValid: number) {
    this.off()
    return { state: await solStatus(this.ctx, id, lastValid) }
  }

  private off() {
    const why = solOff(this.ctx)
    if (why) throw unavailable(why, 'sol_off')
  }

  private async mine(wallet: string) {
    this.off()
    await assertChainEnabled(this.ctx, 'solana', 'mainnet')
    const who = await identityOf(this.ctx, wallet)
    const a = who ? await solAddressOf(this.ctx, who.id) : null
    if (!a) throw new ApiError(404, 'no_sol_wallet', 'Make your Solana wallet first.')
    return a
  }
}
