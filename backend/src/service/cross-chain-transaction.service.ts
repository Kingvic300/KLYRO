/**
 * GNOT on Gno.land to USDC on Solana, one step at a time: the person's Gno key signs the bridge send, then their Solana
 * wallet signs the swap. If the swap cannot be done they keep the GNOT on Solana, try again, or send it back to Gno.
 */
import { Inject, Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, bad, notFound } from '../exception/errors'
import { randomToken } from '../utils/encoding'
import { GnoBridgeService } from './gno-bridge.service'
import { GnoWalletService } from './gno-wallet.service'
import { SolanaSwapService } from './solana-swap.service'
import { settleSwap, stateOf, SWAPS, TransactionStatusService, type SwapRow } from './transaction-status.service'

const busy = (message: string) => new ApiError(409, 'swap_in_progress', message)

@Injectable()
export class CrossChainTransactionService {
  constructor(
    @InjectCtx() private readonly ctx: Ctx,
    @Inject(GnoBridgeService) private readonly bridge: GnoBridgeService,
    @Inject(GnoWalletService) private readonly wallets: GnoWalletService,
    @Inject(SolanaSwapService) private readonly swaps: SolanaSwapService,
    @Inject(TransactionStatusService) private readonly status: TransactionStatusService,
  ) {}

  /** Follows a bridge send the phone signed. Works while the switch is off: what was sent is still followed. */
  async start(address: string, hash: string) {
    await this.bridge.record(address, hash)
    await this.ctx.db.query('insert into gno_swaps (id, address, transfer_id) select $1, $2, id from gno_bridge_transfers where address = $2 and gno_tx = $3 on conflict (transfer_id) do nothing', [`gsw_${randomToken(8)}`, address, hash])
    return this.status.list(address)
  }

  /** The swap for the Solana wallet to sign. Only one can be open at a time, so it cannot be paid twice. */
  async prepareSwap(address: string, id: string, slippageBps: number) {
    const r = await this.arrived(address, id)
    const ugnot = BigInt(r.amount!)
    const route = await this.swaps.quote(ugnot, slippageBps)
    if (!route) throw bad('No exchange on Solana trades GNOT for USDC right now. Your GNOT stays in your Solana wallet.', 'no_route')
    const t = await this.swaps.build(r.recipient!, ugnot, route)
    const { rowCount } = await this.ctx.db.query(`update gno_swaps set status = 'swapping', since_slot = $2, last_height = $3, error = null where id = $1 and status = 'waiting' and return_id is not distinct from $4`, [id, t.sinceSlot, t.lastHeight, r.return_id])
    if (!rowCount) throw busy('This swap is already open somewhere else.')
    return { tx: t.tx, wallet: r.recipient!, out: route.out.toString(), minOut: route.minOut.toString(), priceImpact: route.priceImpact }
  }

  /** Sends the GNOT back to the person's own Gno wallet over the same bridge. */
  async prepareReturn(address: string, id: string) {
    const r = await this.arrived(address, id)
    const { address: recipient } = await this.wallets.get(address)
    if (!recipient) throw bad('Open Klyro on the phone that holds your Gno wallet first.', 'no_gno_wallet')
    const p = await this.bridge.prepareArrival(address, { sender: r.recipient!, recipient, ugnot: r.amount! })
    const { rowCount } = await this.ctx.db.query(`update gno_swaps set return_id = $2, error = null where id = $1 and status = 'waiting' and return_id is not distinct from $3`, [id, p.transfer.id, r.return_id])
    if (!rowCount) throw busy('This swap is already open somewhere else.')
    return { tx: p.tx, wallet: r.recipient!, recipient, ugnot: r.amount!, fee: p.fee }
  }

  /** The swap, once its GNOT is on Solana and nothing else is being done with it. */
  private async arrived(address: string, id: string) {
    const read = async () => (await this.ctx.db.query<SwapRow>(`${SWAPS} where s.id = $1 and s.address = $2`, [id, address])).rows[0]
    const r = await read()
    if (!r) throw notFound('No such swap.')
    if (r.bridge !== 'arrived') throw busy('The GNOT has not arrived on Solana yet.')
    // Before giving out another one, make sure the last did not go through.
    const was = await settleSwap(this.ctx, r)
    if (was === 'done') throw busy('This swap is already done.')
    if (was === 'open') throw busy('Your wallet may still send the last one. If you closed it, try again in about a minute.')
    const now = await read()
    if (stateOf(now) !== 'solana_received') throw busy('The GNOT from this swap is on its way back to Gno.')
    return now
  }
}
