/** GNOT sent to Solana over Gno's official bridge: records a send the phone made, and follows it until it arrives. */
import { Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError } from '../exception/errors'
import { delivered, readGnoSend } from '../gateway/gno-bridge'
import { randomToken } from '../utils/encoding'
import { event } from './stellar/events'

type Row = { id: string; address: string; gno_tx: string; status: 'sending' | 'bridging' | 'arrived' | 'failed'; message_id: string | null; recipient: string | null; amount: string | null; fee: string | null; error: string | null; created_at: Date; arrived_at: Date | null }

const view = (r: Row) => ({ id: r.id, gnoTx: r.gno_tx, status: r.status, messageId: r.message_id, recipient: r.recipient, amount: r.amount, fee: r.fee, error: r.error, createdAt: r.created_at, arrivedAt: r.arrived_at })
const gnot = (ugnot: string) => `${ugnot.padStart(7, '0').replace(/(\d{6})$/, '.$1').replace(/\.?0+$/, '')}`

const MAX_UNCONFIRMED = 5

@Injectable()
export class GnoBridgeService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** Only Klyro's own switch. Whether the bridge takes sends now is read from Gno by the phone, right before signing. */
  config() {
    return { enabled: this.ctx.cfg.GNO_BRIDGE_ENABLED }
  }

  /** Only the hash is taken from the phone. What was sent, and to whom, is read from Gno. Works while the switch is off, so a send already made is still followed. */
  async record(address: string, hash: string) {
    // Made-up hashes cost a lookup each until they expire, so a wallet may only have a few unconfirmed ones.
    const { rows } = await this.ctx.db.query<{ n: number }>(`select count(*)::int as n from gno_bridge_transfers where address = $1 and status = 'sending' and gno_tx <> $2`, [address, hash])
    if (rows[0].n >= MAX_UNCONFIRMED) throw new ApiError(429, 'too_many_pending', 'Wait for your earlier sends to be confirmed first.')
    await this.ctx.db.query('insert into gno_bridge_transfers (id, address, gno_tx) values ($1, $2, $3) on conflict (address, gno_tx) do nothing', [`gbr_${randomToken(8)}`, address, hash])
    return this.list(address)
  }

  async list(address: string) {
    const { rows } = await this.ctx.db.query<Row>('select * from gno_bridge_transfers where address = $1 order by created_at desc limit 30', [address])
    return { items: rows.map(view) }
  }
}

/** One step forward for each open transfer. A chain that does not answer leaves the transfer where it is. */
export async function gnoBridgeTick(ctx: Ctx) {
  const { rows } = await ctx.db.query<Row>(`select * from gno_bridge_transfers where status in ('sending', 'bridging') order by checked_at limit 20`)
  for (const r of rows) {
    await ctx.db.query('update gno_bridge_transfers set checked_at = now() where id = $1', [r.id])
    try {
      if (r.status === 'sending') await confirmSend(ctx, r)
      else if (await delivered(ctx, r.message_id!)) await ctx.db.query(`update gno_bridge_transfers set status = 'arrived', arrived_at = now() where id = $1 and status = 'bridging'`, [r.id])
    } catch (e) {
      ctx.log.warn({ transfer: r.id, err: (e as Error).message }, 'gno bridge: could not check a transfer')
    }
  }
}

async function confirmSend(ctx: Ctx, r: Row) {
  const sent = await readGnoSend(ctx, r.gno_tx)
  if (typeof sent === 'string') {
    // A send Gno has not seen yet may still be on its way. After an hour it is not.
    if (sent === 'unknown' && Date.now() - r.created_at.getTime() < 3_600_000) return
    const error = sent === 'unknown' ? 'Gno never received this. No GNOT was sent.' : 'Gno refused this. No GNOT was sent, only the network fee.'
    await ctx.db.query(`update gno_bridge_transfers set status = 'failed', error = $2 where id = $1 and status = 'sending'`, [r.id, error])
    return
  }
  const { rowCount } = await ctx.db.query(`update gno_bridge_transfers set status = 'bridging', message_id = $2, recipient = $3, amount = $4, fee = $5 where id = $1 and status = 'sending'`, [r.id, sent.id, sent.recipient, sent.amount, sent.fee])
  if (rowCount) await event(ctx, { address: r.address, kind: 'bridge', title: `Sent ${gnot(sent.amount)} GNOT to Solana`, detail: { via: 'gno-bridge', gnoTx: r.gno_tx, recipient: sent.recipient, chainName: 'Solana', sent: { amount: gnot(sent.amount), asset: 'GNOT' } } })
}
