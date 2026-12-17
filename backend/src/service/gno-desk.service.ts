/**
 * Buying and selling GNOT with Klyro. GNOT has no market that Klyro can trade on for people, so Klyro trades from
 * its own stock at the market price plus or minus a spread.
 *
 *   Buy:  the wallet pays USDC through a payment request, and the desk's Gno key sends GNOT. If it cannot, the USDC goes back.
 *   Sell: the phone sends GNOT to the desk with the order's id as its memo, the server reads that transfer on Gno, and
 *         the paymaster pays USDC. A deposit that comes too late for its price is sent back as GNOT.
 *
 * Klyro's risk is bounded by what it holds: buys by the desk's GNOT, sells by GNO_DESK_BUDGET_USDC (what the desk may
 * have paid out beyond what buyers paid in; 0 switches selling off). The whole desk is off without GNO_DESK_KEY.
 */
import { Injectable } from '@nestjs/common'
import { Address } from '@stellar/stellar-sdk'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { tx } from '../data/db'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { addressOf, broadcast, readTransfer, SEND_FEE, sequenceOf, signTransfer, ugnotOf } from '../gateway/gno-transfer'
import { gecko } from '../gateway/market'
import { assertChainEnabled } from '../chains/switches'
import { randomToken } from '../utils/encoding'
import { isGnoAddress } from './gno-gas.service'
import { fromUnits, toUnits } from './stellar/actions'
import { paymasterTransfer, read } from './stellar/core'
import { refundToWallet } from './stellar/deposits'
import { event } from './stellar/events'
import { assertNotLocked } from './stellar/locks'
import { stellarNet } from './stellar/net'
import { track } from './stellar/payouts'

const QUOTE_MINUTES = 5
/** Paying and confirming take a moment after the quote ends. Past this, the money goes back instead. */
const GRACE_MS = 5 * 60_000
const MIN_USDC = 10_000_000n
/** A price older than this is not traded on. */
const PRICE_AGE_SECS = 15 * 60
/** One number for every process that uses the desk's key or reserves its stock. */
const LOCK = 7_719_077
const RETURNABLE = ['awaiting', 'cancelled', 'expired']

type Side = 'buy' | 'sell'
type Row = { id: string; address: string; side: Side; gno_address: string; usdc_units: string; ugnot: string; price_usd: string; status: string; request_id: string | null; paid_by: string | null; deposit_tx: string | null; gno_tx: string | null; gno_raw: string | null; gno_seq: string | null; signed_at: Date | null; stellar_tx: string | null; error: string | null; expires_at: Date; created_at: Date }

export const gnotText = (ugnot: bigint | string) => {
  const s = BigInt(ugnot).toString().padStart(7, '0')
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, '')
}
const toUgnot = (text: string) => {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(text)
  if (!m) throw bad('Enter an amount with at most 6 decimals.')
  return BigInt(m[1] + (m[2] ?? '').padEnd(6, '0'))
}

const view = (r: Row) => ({
  id: r.id, side: r.side, gnoAddress: r.gno_address, usdc: fromUnits(BigInt(r.usdc_units)), gnot: gnotText(r.ugnot), ugnot: r.ugnot, status: r.status,
  gnoTx: r.side === 'sell' && !r.gno_tx ? r.deposit_tx : r.gno_tx, stellarTx: r.stellar_tx === 'sending' ? null : r.stellar_tx, error: r.error, expiresAt: r.expires_at, createdAt: r.created_at,
})

/** USDC units (7 decimals) and ugnot (6) at `price` dollars, always rounded in Klyro's favour. */
export function ugnotFor(usdcUnits: bigint, price: number, spreadBps: number) {
  return (usdcUnits * 1_000_000_000_000n) / (BigInt(Math.ceil(price * 1e8)) * BigInt(10_000 + spreadBps)) / 10n
}
export function usdcFor(ugnot: bigint, price: number, spreadBps: number) {
  return (ugnot * 10n * BigInt(Math.floor(price * 1e8)) * BigInt(10_000 - spreadBps)) / 1_000_000_000_000n
}

/** The market price, or a refusal when it cannot be read fresh. Never falls back to an old one. */
export async function deskPrice(ctx: Ctx): Promise<number> {
  const saved = await ctx.redis.get('gno:desk:price')
  if (saved) return Number(saved)
  const v = await gecko<Record<string, { usd?: number; last_updated_at?: number }>>(ctx, '/simple/price?ids=gno-land&vs_currencies=usd&include_last_updated_at=true')
  const p = v['gno-land']
  if (!p?.usd || !(p.usd > 0) || !p.last_updated_at || Date.now() / 1000 - p.last_updated_at > PRICE_AGE_SECS) throw unavailable('There is no fresh GNOT price right now. Try again shortly.', 'price_unavailable')
  await ctx.redis.set('gno:desk:price', String(p.usd), 'EX', 30)
  return p.usd
}

/** The desk trades real GNOT, so only against real USDC; a Gno node set on purpose may serve a test deployment. */
function deskNet(ctx: Ctx) {
  const n = stellarNet(ctx)
  if (!ctx.cfg.GNO_DESK_KEY || !n) return null
  // Two signers on one account would use the same sequence numbers.
  if (ctx.cfg.GNO_DESK_KEY.toLowerCase() === ctx.cfg.GNO_SPONSOR_KEY?.toLowerCase()) return null
  return n.name === 'mainnet' || ctx.cfg.GNO_RPC_URL !== 'https://rpc.gno.land:443' ? n : null
}

/** GNOT the desk can still promise: what it holds, less every open promise and the fee of each send. */
async function stock(ctx: Ctx, db: Pick<Ctx['db'], 'query'>) {
  const { rows } = await db.query<{ owed: string; n: string }>(
    `select coalesce(sum(ugnot), 0)::text as owed, count(*)::text as n from gno_desk_orders
      where (side = 'buy' and (status in ('paid', 'sending') or (status = 'awaiting' and expires_at > now() - interval '5 minutes'))) or (side = 'sell' and status in ('returning', 'sending'))`,
  )
  const left = (await ugnotOf(ctx, await addressOf(ctx.cfg.GNO_DESK_KEY!))) - BigInt(rows[0].owed) - SEND_FEE * (BigInt(rows[0].n) + 1n)
  return left > 0n ? left : 0n
}

/** USDC the desk may still pay out: its budget, plus what buyers paid in, less what sellers were or may be paid. */
async function budget(ctx: Ctx, db: Pick<Ctx['db'], 'query'>) {
  if (!ctx.cfg.GNO_DESK_BUDGET_USDC) return 0n
  const { rows } = await db.query<{ net: string }>(
    `select coalesce(sum(case when side = 'buy' and status = 'done' then usdc_units
                              when side = 'sell' and (status in ('confirming', 'received', 'done', 'attention') or (status = 'awaiting' and expires_at > now() - interval '5 minutes')) then -usdc_units
                              else 0 end), 0)::text as net from gno_desk_orders`,
  )
  const left = toUnits(String(ctx.cfg.GNO_DESK_BUDGET_USDC)) + BigInt(rows[0].net)
  return left > 0n ? left : 0n
}

@Injectable()
export class GnoDeskService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** What the desk does now: whether each side is on, its rates and its limits. */
  async config() {
    const ctx = this.ctx
    if (!deskNet(ctx)) return { enabled: false as const }
    const price = await deskPrice(ctx).catch(() => null)
    if (!price) return { enabled: true as const, price: null, reason: 'There is no fresh GNOT price right now.' }
    const [left, usdc, address] = await Promise.all([stock(ctx, ctx.db), budget(ctx, ctx.db), addressOf(ctx.cfg.GNO_DESK_KEY!)])
    const max = toUnits(String(ctx.cfg.GNO_DESK_MAX_USDC))
    const worth = usdcFor(left, price, 0)
    const cap = (units: bigint) => fromUnits(units < max ? units : max)
    return { enabled: true as const, price, spreadBps: ctx.cfg.GNO_DESK_SPREAD_BPS, address, minUsdc: fromUnits(MIN_USDC), buyMaxUsdc: cap(worth), sellMaxUsdc: cap(usdc) }
  }

  /** Fixes a price for five minutes. A buy comes back with the USDC payment to approve; a sell with the address and memo to send GNOT with. */
  async order(address: string, i: { side: Side; amount: string; gnoAddress: string }) {
    const ctx = this.ctx
    const n = deskNet(ctx)
    if (!n) throw unavailable('Buying and selling GNOT is not available.', 'not_configured')
    await assertChainEnabled(ctx, 'stellar', n.name)
    await assertNotLocked(ctx, address)
    const desk = await addressOf(ctx.cfg.GNO_DESK_KEY!)
    if (!isGnoAddress(i.gnoAddress) || i.gnoAddress === desk) throw bad('That is not your Gno address.')
    const price = await deskPrice(ctx)
    const spread = ctx.cfg.GNO_DESK_SPREAD_BPS
    const usdc = i.side === 'buy' ? toUnits(i.amount) : usdcFor(toUgnot(i.amount), price, spread)
    const ugnot = i.side === 'buy' ? ugnotFor(usdc, price, spread) : toUgnot(i.amount)
    if (usdc < MIN_USDC) throw bad(`The least you can ${i.side} is ${fromUnits(MIN_USDC)} USDC worth.`, 'amount_too_small')
    if (usdc > toUnits(String(ctx.cfg.GNO_DESK_MAX_USDC))) throw bad(`The most you can ${i.side} at once is ${ctx.cfg.GNO_DESK_MAX_USDC} USDC worth.`, 'amount_too_large')
    if (i.side === 'sell') {
      const held = (await read(n, n.usdcSac, 'balance', [new Address(n.paymaster.publicKey()).toScVal()])) as bigint
      if (held < usdc) throw unavailable('Klyro cannot buy that much GNOT right now.', 'desk_empty')
    }
    const id = `gdk_${randomToken(8)}`
    const pay = fromUnits(usdc)
    const row = await tx(ctx.db, async (c) => {
      await c.query('select pg_advisory_xact_lock($1)', [LOCK + 1])
      const open = await c.query(`select 1 from gno_desk_orders where address = $1 and ((status = 'awaiting' and expires_at > now()) or status = 'confirming')`, [address])
      if (open.rowCount) throw new ApiError(409, 'order_open', 'You have an open GNOT order. Finish it or cancel it first.')
      if (i.side === 'buy' && (await stock(ctx, c)) < ugnot) throw unavailable('Klyro does not have that much GNOT right now.', 'desk_empty')
      if (i.side === 'sell' && (await budget(ctx, c)) < usdc) throw unavailable('Klyro cannot buy that much GNOT right now.', 'desk_empty')
      const requestId = i.side === 'buy' ? randomToken(9) : null
      if (requestId)
        await c.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1, $2, $3, 'USDC', $4, $5, now() + make_interval(mins => $6))`, [requestId, n.name, n.paymaster.publicKey(), pay, `${gnotText(ugnot)} GNOT to ${i.gnoAddress}`, QUOTE_MINUTES])
      const { rows } = await c.query<Row>(
        `insert into gno_desk_orders (id, address, side, gno_address, usdc_units, ugnot, price_usd, request_id, expires_at) values ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(mins => $9)) returning *`,
        [id, address, i.side, i.gnoAddress, usdc.toString(), ugnot.toString(), String(price), requestId, QUOTE_MINUTES],
      )
      return rows[0]
    })
    const buying = row.side === 'buy'
    return {
      order: view(row),
      requestId: row.request_id ?? undefined,
      action: buying ? { type: 'transfer' as const, asset: 'USDC' as const, to: n.paymaster.publicKey(), amount: pay } : undefined,
      deposit: buying ? undefined : { address: desk, ugnot: ugnot.toString(), memo: id },
    }
  }

  /** The phone names the transfer it signed for a sell, before or after broadcasting it. What it really moved is read from Gno. */
  async deposited(address: string, id: string, hash: string) {
    const { rows } = await this.ctx.db.query<Row>(`update gno_desk_orders set status = 'confirming', deposit_tx = $3, signed_at = now(), error = null, updated_at = now() where id = $1 and address = $2 and side = 'sell' and status = any($4) returning *`, [id, address, hash, RETURNABLE])
    return rows[0] ? view(rows[0]) : this.one(address, id)
  }

  async cancel(address: string, id: string) {
    const { rows } = await this.ctx.db.query<Row>(`update gno_desk_orders set status = 'cancelled', expires_at = least(expires_at, now()), updated_at = now() where id = $1 and address = $2 and status = 'awaiting' returning *`, [id, address])
    if (!rows[0]) return this.one(address, id)
    // A payment already on its way is still caught, and paid back.
    if (rows[0].request_id) await this.ctx.db.query(`update payment_requests set status = 'expired' where id = $1 and status = 'open'`, [rows[0].request_id])
    return view(rows[0])
  }

  async list(address: string) {
    const { rows } = await this.ctx.db.query<Row>('select * from gno_desk_orders where address = $1 order by created_at desc limit 20', [address])
    return { items: rows.map(view) }
  }

  private async one(address: string, id: string) {
    const { rows } = await this.ctx.db.query<Row>('select * from gno_desk_orders where id = $1 and address = $2', [id, address])
    if (!rows[0]) throw notFound('No such order.')
    return view(rows[0])
  }
}

/** Called when a payment request is paid: marks a GNOT purchase paid. The worker sends the GNOT, or the USDC back. */
export async function fulfilGnoBuy(ctx: Ctx, requestId: string, payer: string) {
  const inTime = `status = 'awaiting' and expires_at + $3 * interval '1 millisecond' > now()`
  const { rows } = await ctx.db.query<Row>(
    `update gno_desk_orders set paid_by = $2, updated_at = now(), error = case when ${inTime} then null else 'Paid after the price ended, so your USDC is going back.' end, status = case when ${inTime} then 'paid' else 'refunding' end
      where request_id = $1 and side = 'buy' and status = any($4) returning *`,
    [requestId, payer, GRACE_MS, RETURNABLE],
  )
  return rows[0] ? view(rows[0]) : null
}

const set = async (ctx: Ctx, id: string, from: string, to: string, error: string | null = null) =>
  (await ctx.db.query<Row>(`update gno_desk_orders set status = $3, error = $4, updated_at = now() where id = $1 and status = $2 returning *`, [id, from, to, error])).rows[0]

/** Every open order, one step forward. Only one process at a time, because the desk's key signs in sequence. */
export async function gnoDeskTick(ctx: Ctx) {
  const n = deskNet(ctx)
  if (!n) return
  const lock = await ctx.db.connect()
  try {
    if (!(await lock.query<{ ok: boolean }>('select pg_try_advisory_lock($1) as ok', [LOCK])).rows[0].ok) return
    try {
      await ctx.db.query(`update gno_desk_orders set status = 'expired', updated_at = now() where status = 'awaiting' and expires_at < now() - interval '5 minutes'`)
      const open = (status: string) => ctx.db.query<Row>('select * from gno_desk_orders where status = $1 order by updated_at limit 20', [status]).then((r) => r.rows)
      const each = async (status: string, step: (o: Row) => Promise<unknown>) => {
        for (const o of await open(status)) await step(o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'gno desk: an order did not move on'))
      }
      await each('confirming', (o) => confirmDeposit(ctx, o))
      const lost = await ctx.db.query<Row>(`select * from gno_desk_orders where status = 'expired' and deposit_tx is not null and created_at > now() - interval '1 day' and updated_at < now() - interval '10 minutes' limit 5`)
      for (const o of lost.rows) await confirmDeposit(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'gno desk: an order did not move on'))
      await each('received', (o) => payUsdc(ctx, o))
      await each('refunding', (o) => payUsdc(ctx, o))
      await sendGnot(ctx)
    } finally {
      await lock.query('select pg_advisory_unlock($1)', [LOCK])
    }
  } finally {
    lock.release()
  }
}

async function confirmDeposit(ctx: Ctx, o: Row) {
  const t = await readTransfer(ctx, o.deposit_tx!)
  if (t === 'unknown') {
    // Still on its way, or never sent. The order closes after ten minutes, and is looked at for a day in case it comes after all.
    if (o.status === 'expired') await ctx.db.query('update gno_desk_orders set updated_at = now() where id = $1', [o.id])
    else if (Date.now() - o.signed_at!.getTime() > 600_000) await set(ctx, o.id, 'confirming', 'expired', 'Gno never received this. No GNOT was sent.')
    return
  }
  const desk = await addressOf(ctx.cfg.GNO_DESK_KEY!)
  // The memo ties a transfer to one order, so nobody can claim someone else's.
  if (t === 'refused' || t.to !== desk || t.from !== o.gno_address || t.memo !== o.id) return void (await set(ctx, o.id, o.status, 'failed', 'That transaction did not pay this order.'))
  if (t.ugnot === BigInt(o.ugnot) && t.at.getTime() <= o.expires_at.getTime() + GRACE_MS) return void (await set(ctx, o.id, o.status, 'received'))
  await ctx.db.query(`update gno_desk_orders set ugnot = $2 where id = $1 and status = $3`, [o.id, t.ugnot.toString(), o.status])
  await set(ctx, o.id, o.status, 'returning', 'The GNOT arrived after the price ended, so it is going back to you.')
}

/** USDC for a sell, or back for a buy that could not be filled. Claimed once; healTick settles an answer that never came. */
async function payUsdc(ctx: Ctx, o: Row) {
  const n = deskNet(ctx)!
  const { row, signed } = await tx(ctx.db, async (c) => {
    const r = await c.query<Row>(`update gno_desk_orders set stellar_tx = 'sending', updated_at = now() where id = $1 and status = $2 and stellar_tx is null returning *`, [o.id, o.status])
    return { row: r.rows[0], signed: r.rows[0] ? await track(ctx, `gno-desk:${o.id}`, c) : undefined }
  })
  if (!row) return
  const units = BigInt(row.usdc_units)
  const sent = row.side === 'buy' ? await refundToWallet(ctx, n, n.usdcSac, row.paid_by ?? row.address, units, signed) : await paymasterTransfer(n, n.usdcSac, row.address, units, signed)
  await usdcPaid(ctx, row.id, sent.hash)
}

export async function usdcPaid(ctx: Ctx, id: string, hash: string) {
  const { rows } = await ctx.db.query<Row>(`update gno_desk_orders set status = case side when 'buy' then 'refunded' else 'done' end, stellar_tx = $2, updated_at = now() where id = $1 and status in ('received', 'refunding') and stellar_tx = 'sending' returning *`, [id, hash])
  const o = rows[0]
  if (!o) return
  if (o.side === 'buy') await ctx.db.query(`update payment_requests set status = 'refunded' where id = $1`, [o.request_id])
  const [usdc, gnot] = [fromUnits(BigInt(o.usdc_units)), gnotText(o.ugnot)]
  await event(ctx, o.side === 'buy'
    ? { address: o.address, kind: 'gnot', title: `GNOT purchase refunded: ${usdc} USDC`, detail: { orderId: o.id }, txHash: hash }
    : { address: o.address, kind: 'gnot', title: `Sold ${gnot} GNOT for ${usdc} USDC`, detail: { orderId: o.id, received: { amount: usdc, asset: 'USDC' } }, txHash: hash })
}

/** The payout never happened: take the claim off, and the next pass pays it. */
export const usdcNotPaid = (ctx: Ctx, id: string) => ctx.db.query(`update gno_desk_orders set stellar_tx = null, updated_at = now() where id = $1 and stellar_tx = 'sending'`, [id])

/** Sends owed GNOT one at a time: the next is signed only when the last one is settled on Gno. */
async function sendGnot(ctx: Ctx) {
  const key = ctx.cfg.GNO_DESK_KEY!
  const desk = await addressOf(key)
  for (let i = 0; i < 10; i++) {
    const inFlight = (await ctx.db.query<Row>(`select * from gno_desk_orders where status = 'sending' order by signed_at limit 1`)).rows[0]
    if (inFlight) {
      if (!(await settleSend(ctx, inFlight, desk))) return
      continue
    }
    const o = (await ctx.db.query<Row>(`select * from gno_desk_orders where (side = 'buy' and status = 'paid') or (side = 'sell' and status = 'returning') order by updated_at limit 1`)).rows[0]
    if (!o) return
    if ((await ugnotOf(ctx, desk)) < BigInt(o.ugnot) + SEND_FEE) {
      ctx.log.error({ order: o.id, desk }, 'gno desk: not enough GNOT to send')
      if (o.side === 'buy') await set(ctx, o.id, 'paid', 'refunding', 'Klyro ran out of GNOT, so your USDC is going back.')
      else return
      continue
    }
    const t = await signTransfer(ctx, key, o.gno_address, BigInt(o.ugnot), o.id)
    // The public RPC is several nodes, and one may lag: a sequence already used by a settled send would never be included.
    const used = (await ctx.db.query<{ last: string | null }>(`select max(gno_seq)::text as last from gno_desk_orders where status <> 'attention'`)).rows[0].last
    if (used !== null && t.sequence <= BigInt(used)) return
    const { rowCount } = await ctx.db.query(`update gno_desk_orders set status = 'sending', gno_tx = $3, gno_raw = $4, gno_seq = $5, signed_at = now(), updated_at = now() where id = $1 and status = $2 and gno_raw is null`, [o.id, o.status, t.hash, t.raw, t.sequence.toString()])
    if (!rowCount) return
  }
}

/** Broadcasts the saved bytes until Gno shows what became of them. True once this order is settled. */
async function settleSend(ctx: Ctx, o: Row, desk: string): Promise<boolean> {
  // Read before the lookup: a sequence that has moved on means these bytes were included already, or never can be.
  const sequence = await sequenceOf(ctx, desk)
  let t = await readTransfer(ctx, o.gno_tx!)
  let complaint: string | null = null
  if (t === 'unknown' && sequence === BigInt(o.gno_seq!)) {
    complaint = await broadcast(ctx, o.gno_raw!)
    for (let i = 0; i < 12 && t === 'unknown'; i++) {
      await new Promise((r) => setTimeout(r, 1_000))
      t = await readTransfer(ctx, o.gno_tx!)
    }
  }
  if (t === 'unknown') {
    if (Date.now() - o.signed_at!.getTime() < 15 * 60_000) return false
    if (sequence === BigInt(o.gno_seq!)) {
      ctx.log.error({ order: o.id, complaint }, 'gno desk: a signed send is stuck, and holds up the others')
      return false
    }
    ctx.log.error({ order: o.id }, 'gno desk: the desk key signed something else with this sequence')
    return !!(await set(ctx, o.id, 'sending', 'attention', 'Klyro support is checking this order. Your money is recorded.'))
  }
  if (t === 'refused') {
    // Included, but it moved nothing. Safe to undo.
    if (o.side === 'buy') return !!(await set(ctx, o.id, 'sending', 'refunding', 'Gno refused the transfer, so your USDC is going back.'))
    return !!(await set(ctx, o.id, 'sending', 'attention', 'Klyro support is returning your GNOT by hand.'))
  }
  const done = await set(ctx, o.id, 'sending', o.side === 'buy' ? 'done' : 'returned', o.side === 'buy' ? null : o.error)
  const gnot = gnotText(o.ugnot)
  if (done)
    await event(ctx, { address: o.address, kind: 'gnot', title: o.side === 'buy' ? `Bought ${gnot} GNOT for ${fromUnits(BigInt(o.usdc_units))} USDC` : `${gnot} GNOT returned to you`, detail: { orderId: o.id, gnoTx: o.gno_tx, received: { amount: gnot, asset: 'GNOT' } } })
  return true
}
