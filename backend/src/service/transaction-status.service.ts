/**
 * Where each GNOT to USDC swap has got to. Every step is read from Gno or Solana: the phone can close, and nothing it
 * says is taken as proof. The steps before signing (quote, review, passkey) exist only on the screen.
 */
import { Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { solanaHeight } from '../gateway/gno-bridge-in'
import { findSwaps } from './solana-swap.service'

export interface SwapRow {
  id: string
  address: string
  status: 'waiting' | 'swapping' | 'done'
  since_slot: string | null
  last_height: string | null
  sol_tx: string | null
  usdc: string | null
  return_id: string | null
  error: string | null
  created_at: Date
  gno_tx: string
  bridge: 'sending' | 'bridging' | 'arrived' | 'failed'
  bridge_error: string | null
  message_id: string | null
  recipient: string | null
  amount: string | null
  back: 'signing' | 'bridging' | 'arrived' | 'expired' | 'attention' | null
  back_error: string | null
}
export const SWAPS = `select s.*, t.gno_tx, t.status as bridge, t.error as bridge_error, t.message_id, t.recipient, t.amount, a.status as back, a.error as back_error
  from gno_swaps s join gno_bridge_transfers t on t.id = s.transfer_id left join gno_bridge_arrivals a on a.id = s.return_id`

export type SwapState = 'gno_submitted' | 'bridge_processing' | 'solana_received' | 'solana_swap_pending' | 'completed' | 'failed' | 'refund_pending' | 'refunded'
export function stateOf(r: SwapRow): SwapState {
  if (r.bridge === 'failed') return 'failed'
  if (r.bridge === 'sending') return 'gno_submitted'
  if (r.bridge === 'bridging') return 'bridge_processing'
  if (r.status === 'done') return 'completed'
  if (r.back === 'arrived') return 'refunded'
  if (r.back && r.back !== 'expired') return 'refund_pending'
  return r.status === 'swapping' ? 'solana_swap_pending' : 'solana_received'
}

@Injectable()
export class TransactionStatusService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async list(address: string) {
    const { rows } = await this.ctx.db.query<SwapRow>(`${SWAPS} where s.address = $1 order by s.created_at desc limit 20`, [address])
    return { items: rows.map((r) => ({ id: r.id, state: stateOf(r), gnoTx: r.gno_tx, messageId: r.message_id, recipient: r.recipient, ugnot: r.amount, solanaTx: r.sol_tx, usdc: r.usdc, error: r.bridge_error ?? r.back_error ?? r.error, createdAt: r.created_at })) }
  }
}

/** Looks on Solana for a swap that was given out to sign. Done, or free to try again once it can never land. */
export async function settleSwap(ctx: Ctx, r: SwapRow): Promise<'done' | 'open' | 'free'> {
  if (r.status === 'done') return 'done'
  if (r.since_slot === null || !r.recipient || !r.amount) return 'free'
  // The height is read first: past it, a swap that is still missing can never appear.
  const height = await solanaHeight(ctx)
  for (const s of await findSwaps(ctx, r.recipient, BigInt(r.amount), Number(r.since_slot))) {
    const { rowCount } = await ctx.db.query(`update gno_swaps set status = 'done', sol_tx = $2, usdc = $3, error = null, done_at = now() where id = $1 and status <> 'done' and not exists (select 1 from gno_swaps where sol_tx = $2)`, [r.id, s.signature, s.usdc.toString()])
    if (rowCount) return 'done'
  }
  if (r.status === 'waiting') return 'free'
  if (height <= Number(r.last_height)) return 'open'
  await ctx.db.query(`update gno_swaps set status = 'waiting', error = 'The last swap was not sent. Your GNOT is still in your Solana wallet.' where id = $1 and status = 'swapping' and last_height = $2`, [r.id, r.last_height])
  return 'free'
}

export async function gnoSwapTick(ctx: Ctx) {
  const { rows } = await ctx.db.query<SwapRow>(`${SWAPS} where s.status = 'swapping' order by s.checked_at limit 10`)
  for (const r of rows) {
    await ctx.db.query('update gno_swaps set checked_at = now() where id = $1', [r.id])
    await settleSwap(ctx, r).catch((e) => ctx.log.warn({ swap: r.id, err: (e as Error).message }, 'gno swap: could not check a swap'))
  }
}
