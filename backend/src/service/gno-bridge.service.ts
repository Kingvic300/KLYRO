/**
 * GNOT over Gno's official bridge, both ways. To Solana: records a send the phone made. From Solana: builds the transfer
 * for the person's Solana wallet to sign. Each is followed on both chains until it arrives.
 */
import { Injectable } from '@nestjs/common'
import { PublicKey } from '@solana/web3.js'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError, bad, unavailable } from '../exception/errors'
import { delivered, readGnoSend } from '../gateway/gno-bridge'
import { arrivalTerms, buildTransfer, claimOn, dispatched, gnotOnSolana, solanaHeight } from '../gateway/gno-bridge-in'
import { randomToken } from '../utils/encoding'
import { isGnoAddress } from './gno-gas.service'
import { event } from './stellar/events'
import { gnoSwapTick } from './transaction-status.service'

type Row = { id: string; address: string; gno_tx: string; status: 'sending' | 'bridging' | 'arrived' | 'failed'; message_id: string | null; recipient: string | null; amount: string | null; fee: string | null; error: string | null; created_at: Date; arrived_at: Date | null }

const view = (r: Row) => ({ id: r.id, gnoTx: r.gno_tx, status: r.status, messageId: r.message_id, recipient: r.recipient, amount: r.amount, fee: r.fee, error: r.error, createdAt: r.created_at, arrivedAt: r.arrived_at })
const gnot = (ugnot: string) => `${ugnot.padStart(7, '0').replace(/(\d{6})$/, '.$1').replace(/\.?0+$/, '')}`

type Arrival = { id: string; address: string; sender: string; recipient: string; ugnot: string; record: string; last_height: string; status: 'signing' | 'bridging' | 'arrived' | 'expired' | 'attention'; message_id: string | null; error: string | null; created_at: Date; arrived_at: Date | null }
const arrivalView = (r: Arrival) => ({ id: r.id, status: r.status, sender: r.sender, recipient: r.recipient, amount: r.ugnot, messageId: r.message_id, error: r.error, createdAt: r.created_at, arrivedAt: r.arrived_at })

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

  /** GNOT in a Solana wallet, and what the bridge takes to bring it here. */
  async arrivalQuote(sender: string) {
    this.assertOn()
    const [held, terms] = await Promise.all([gnotOnSolana(this.ctx, solanaWallet(sender)), arrivalTerms(this.ctx)])
    return { held: held.toString(), fee: terms.fee.toString(), open: terms.open }
  }

  /** A transfer for the Solana wallet to sign. Saved first, with the account it will write to, so nothing has to be reported back. */
  async prepareArrival(address: string, i: { sender: string; recipient: string; ugnot: string }) {
    this.assertOn()
    const sender = solanaWallet(i.sender)
    const ugnot = BigInt(i.ugnot)
    if (!isGnoAddress(i.recipient)) throw bad('That is not a Gno address.')
    const [held, terms] = await Promise.all([gnotOnSolana(this.ctx, sender), arrivalTerms(this.ctx)])
    if (!terms.open) throw unavailable('The bridge is not paying out on Gno right now. Nothing was sent.', 'bridge_paused')
    // The bridge keeps anything that does not cover its fee.
    if (ugnot <= terms.fee * 2n) throw bad(`Send more than ${gnot((terms.fee * 2n).toString())} GNOT: the bridge keeps ${gnot(terms.fee.toString())} of it.`, 'amount_too_small')
    if (ugnot > held) throw bad('That Solana wallet does not have that much GNOT.', 'insufficient_balance')
    const t = await buildTransfer(this.ctx, sender, i.recipient, ugnot)
    if (t.refused) throw bad('Solana refused this transfer. Check that the wallet has about 0.005 SOL for fees.', 'simulation_failed')
    const { rows } = await this.ctx.db.query<Arrival>('insert into gno_bridge_arrivals (id, address, sender, recipient, ugnot, record, last_height) values ($1, $2, $3, $4, $5, $6, $7) returning *', [`gba_${randomToken(8)}`, address, i.sender, i.recipient, i.ugnot, t.record, t.lastHeight])
    return { transfer: arrivalView(rows[0]), tx: t.raw, fee: terms.fee.toString() }
  }

  async arrivals(address: string) {
    // One that was never signed is nothing to show once it can no longer be sent.
    const { rows } = await this.ctx.db.query<Arrival>(`select * from gno_bridge_arrivals where address = $1 and status <> 'expired' order by created_at desc limit 20`, [address])
    return { items: rows.map(arrivalView) }
  }

  private assertOn() {
    if (!this.ctx.cfg.GNO_BRIDGE_ENABLED) throw unavailable("Gno's bridge is not switched on in Klyro.", 'not_configured')
  }

  async list(address: string) {
    const { rows } = await this.ctx.db.query<Row>('select * from gno_bridge_transfers where address = $1 order by created_at desc limit 30', [address])
    return { items: rows.map(view) }
  }
}

function solanaWallet(value: string) {
  try {
    const key = new PublicKey(value)
    if (PublicKey.isOnCurve(key.toBytes())) return key
  } catch {
    /* refused below */
  }
  throw bad('That is not a Solana wallet address.')
}

async function followArrival(ctx: Ctx, r: Arrival) {
  if (r.status === 'signing') {
    // The height is read first: past it, a record that is still missing can never appear.
    const height = await solanaHeight(ctx)
    const m = await dispatched(ctx, r.record)
    if (!m) {
      if (height > Number(r.last_height)) await ctx.db.query(`update gno_bridge_arrivals set status = 'expired' where id = $1 and status = 'signing'`, [r.id])
      return
    }
    // What was really sent is what counts.
    await ctx.db.query(`update gno_bridge_arrivals set status = 'bridging', message_id = $2, recipient = $3, ugnot = $4 where id = $1 and status = 'signing'`, [r.id, m.id, m.recipient, m.ugnot.toString()])
    return
  }
  const claim = await claimOn(ctx, r.message_id!)
  if (!claim) return
  if (claim === 'held') return void (await ctx.db.query(`update gno_bridge_arrivals set status = 'attention', error = $2 where id = $1 and status = 'bridging'`, [r.id, "The bridge is holding this. Only Gno's bridge team can release it: give them the bridge id."]))
  if (claim.paid < claim.amount) return
  const { rowCount } = await ctx.db.query(`update gno_bridge_arrivals set status = 'arrived', arrived_at = now() where id = $1 and status = 'bridging'`, [r.id])
  if (!rowCount) return
  const { fee } = await arrivalTerms(ctx)
  const got = gnot((claim.amount - fee).toString())
  await event(ctx, { address: r.address, kind: 'gnot', title: `${got} GNOT arrived from Solana`, detail: { via: 'gno-bridge', messageId: r.message_id, received: { amount: got, asset: 'GNOT' } } })
}

/** One step forward for each open transfer. A chain that does not answer leaves the transfer where it is. */
export async function gnoBridgeTick(ctx: Ctx) {
  await gnoSwapTick(ctx).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'gno swap: tick failed'))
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
  const arrivals = await ctx.db.query<Arrival>(`select * from gno_bridge_arrivals where status in ('signing', 'bridging') order by checked_at limit 10`)
  for (const r of arrivals.rows) {
    await ctx.db.query('update gno_bridge_arrivals set checked_at = now() where id = $1', [r.id])
    await followArrival(ctx, r).catch((e) => ctx.log.warn({ transfer: r.id, err: (e as Error).message }, 'gno bridge: could not check an arrival'))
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
