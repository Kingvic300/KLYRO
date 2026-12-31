/**
 * Requests to be paid in any listed coin, on its own network, for Connect apps (MON to a MON wallet). The money goes straight from
 * the payer's wallet to the app's address: Klyro never holds it and takes no fee. The app says which transaction paid, and Klyro
 * reads the chain (transfers.ts) until that payment is final, then tells the app once.
 *
 *   awaiting_payment → confirming → paid
 *                    ← (the transaction did not pay this request: `error` says why, and another can be named)
 *                    → expired, cancelled      an expired one can still be paid: the money has arrived all the same
 *
 * A payment counts for one request only, and only if it was made after the request was opened. Anyone can copy a hash from the
 * chain, so an app that knows the paying wallet names it as `payer`.
 */
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'
import { ApiError, notFound } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import type { DevApp } from './connect'
import { tellApp } from './notify'
import { pageOf, type Page } from './paging'
import { address, amountText, assetField, chainField, cleanHash, coinUnits, receiver, transferStatus, type TransferStatus } from './transfers'

type Row = Record<string, any>

export const receiveField = z.object({
  chain: chainField,
  asset: assetField,
  amount: amountText,
  address,
  payer: address.optional(),
  expiresInSecs: z.number().int().min(300).max(7_776_000).default(86_400),
})
export type ReceiveAsk = z.infer<typeof receiveField> & { idempotencyKey: string; customerRef?: string; metadata?: Record<string, unknown> }

/** A block's clock and ours can differ by a little. */
const SKEW_MS = 60_000
/** A transaction the network has not shown for this long is given up on. It can be named again. */
const UNSEEN_MS = 3600_000
/** Every network here is final well within a day. */
const UNFINAL_MS = 3 * 86_400_000

const past = (o: Row) => new Date(o.expires_at) < new Date()
const statusOf = (o: Row) => (o.status === 'awaiting_payment' && past(o) ? 'expired' : (o.status as string))
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)

export function publicReceive(o: Row) {
  return {
    id: o.id as string,
    status: statusOf(o),
    chain: o.chain as string,
    asset: o.asset as string,
    amount: o.amount as string,
    address: o.address as string,
    payer: (o.payer as string | null) ?? null,
    txHash: (o.tx_hash as string | null) ?? null,
    paidAmount: (o.paid_amount as string | null) ?? null,
    /** When the network took the payment, which can be after `expiresAt`. */
    paidAt: iso(o.paid_at),
    error: (o.error as string | null) ?? null,
    customerRef: (o.customer_ref as string | null) ?? null,
    metadata: o.metadata ?? null,
    expiresAt: iso(o.expires_at)!,
    createdAt: iso(o.created_at)!,
  }
}

export async function openReceive(ctx: Ctx, app: DevApp, i: ReceiveAsk) {
  const prior = async () => (await ctx.db.query('select * from app_receives where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0] as Row | undefined
  const before = await prior()
  if (before) return { receive: publicReceive(before), replayed: true }
  const { amount } = coinUnits(i)
  const [to, payer] = [await receiver(ctx, i.chain, i.asset, i.address, 'address'), i.payer ? await receiver(ctx, i.chain, i.asset, i.payer, 'payer') : null]
  if (to === payer) throw new ApiError(400, 'bad_address', 'address and payer are the same.')
  const { rows } = await ctx.db.query(
    `insert into app_receives (id, app_id, customer_ref, idempotency_key, metadata, chain, asset, amount, address, payer, expires_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + make_interval(secs => $11)) on conflict (app_id, idempotency_key) do nothing returning *`,
    [`rcv_${randomToken(12)}`, app.id, i.customerRef ?? null, i.idempotencyKey, i.metadata ? JSON.stringify(i.metadata) : null, i.chain, i.asset, amount, to, payer, i.expiresInSecs],
  )
  return rows[0] ? { receive: publicReceive(rows[0]), replayed: false } : { receive: publicReceive((await prior())!), replayed: true }
}

const mine = async (ctx: Ctx, app: DevApp, id: string) => {
  const o = (await ctx.db.query('select * from app_receives where id = $1 and app_id = $2', [id, app.id])).rows[0] as Row | undefined
  if (!o) throw notFound('No such receive request for this app.')
  return o
}
export const getReceive = async (ctx: Ctx, app: DevApp, id: string) => publicReceive(await mine(ctx, app, id))

export async function listReceives(ctx: Ctx, app: DevApp, q: Page) {
  const { rows, before } = await pageOf(ctx, 'app_receives', app.id, q)
  return { items: rows.map(publicReceive), before }
}

/** The app names the transaction that paid. Naming another replaces it, as when a wallet sends the same payment again with a higher fee. */
export async function namePayment(ctx: Ctx, app: DevApp, id: string, hash: string) {
  const o = await mine(ctx, app, id)
  const txHash = cleanHash(o.chain, hash)
  if (o.tx_hash === txHash) return publicReceive(o)
  if (o.status === 'paid' || o.status === 'cancelled') throw new ApiError(409, 'receive_closed', `This request is ${o.status}.`)
  const { rows } = await ctx.db
    .query(`update app_receives set status = 'confirming', tx_hash = $2, submitted_at = now(), error = null, updated_at = now() where id = $1 and status in ('awaiting_payment', 'confirming', 'expired') returning *`, [id, txHash])
    .catch((e: { code?: string }) => {
      if (e.code === '23505') throw new ApiError(409, 'payment_used', 'That payment already counts for another request.')
      throw e
    })
  if (!rows[0]) throw new ApiError(409, 'receive_closed', 'This request was just paid or cancelled.')
  // A quick answer when the network has one. If it is not answering, the worker asks again.
  return publicReceive(
    (await check(ctx, rows[0]).catch((e: Error) => {
      ctx.log.warn({ receive: id, err: e.message }, 'a payment was not checked at once; will retry')
      return undefined
    })) ?? rows[0],
  )
}

export async function cancelReceive(ctx: Ctx, app: DevApp, id: string) {
  const o = await mine(ctx, app, id)
  if (o.status === 'cancelled') return publicReceive(o)
  const done = past(o) ? undefined : await move(ctx, o, `status = 'cancelled', error = null`, 'receive.cancelled')
  if (!done) throw new ApiError(409, 'not_cancellable', 'This request was already paid, is being checked, or has ended.')
  return publicReceive(done)
}

/** Changes a request and tells the app, together. Nothing happens if its status or its transaction changed since it was read. */
async function move(ctx: Ctx, o: Row, set: string, event: string, args: unknown[] = []) {
  if (o.status !== 'awaiting_payment' && o.status !== 'confirming') return undefined
  if (event === 'receive.cancelled' && o.status !== 'awaiting_payment') return undefined
  return tx(ctx.db, async (c) => {
    const { rows } = await c.query(`update app_receives set ${set}, updated_at = now() where id = $1 and status = $2 and tx_hash is not distinct from $3 returning *`, [o.id, o.status, o.tx_hash, ...args])
    if (rows[0]) await tellApp(ctx, c, rows[0].app_id, event, publicReceive(rows[0]))
    return rows[0] as Row | undefined
  })
}

/** Whether a transaction paid the request: 'wait' while the chain can still change its mind, or why it did not. */
export function judge(o: Row, s: TransferStatus): 'wait' | { paid: string } | { error: string } {
  if (s.state === 'waiting') return Date.now() - new Date(o.submitted_at).getTime() > UNSEEN_MS ? { error: 'The network has not shown that transaction in an hour. Check the hash and the network.' } : 'wait'
  if (!s.final || !s.at) return Date.now() - new Date(o.submitted_at).getTime() > UNFINAL_MS ? { error: 'The network never made that transaction final. Check it on an explorer, then name it again.' } : 'wait'
  if (s.state === 'failed') return { error: 'That transaction failed on the network, so nothing was paid.' }
  const got = s.received.find((r) => r.address === o.address && r.asset === o.asset)
  if (!got) return { error: `That transaction did not pay ${o.asset} to ${o.address}.` }
  if (new Date(s.at).getTime() < new Date(o.created_at).getTime() - SKEW_MS) return { error: 'That payment was made before this request was opened.' }
  if (o.payer && !s.sent.some((r) => r.address === o.payer && r.asset === o.asset)) return { error: `That payment did not come from ${o.payer}.` }
  if (coinUnits({ ...(o as { chain: string; asset: string }), amount: got.amount }).units < coinUnits(o as { chain: string; asset: string; amount: string }).units) return { error: `Only ${got.amount} ${o.asset} arrived, not ${o.amount}.` }
  return { paid: got.amount }
}

async function check(ctx: Ctx, o: Row): Promise<Row | undefined> {
  const s = await transferStatus(ctx, o.chain, o.tx_hash)
  const v = judge(o, s)
  if (v === 'wait') return undefined
  if ('paid' in v) return move(ctx, o, `status = 'paid', paid_amount = $4, paid_at = $5, error = null`, 'receive.paid', [v.paid, s.at])
  // The hash is let go, so the right one can be named, here or on another request.
  return move(ctx, o, `status = case when expires_at < now() then 'expired' else 'awaiting_payment' end, tx_hash = null, submitted_at = null, error = $4`, 'receive.rejected', [v.error])
}

/** Closes requests nobody paid, and checks named payments: often at first, then less (worker). It only reads chains. */
export async function receivesTick(ctx: Ctx) {
  const late = (await ctx.db.query(`select * from app_receives where status = 'awaiting_payment' and expires_at < now() order by expires_at limit 50`)).rows as Row[]
  for (const o of late) await move(ctx, o, `status = 'expired'`, 'receive.expired')
  const { rows } = await ctx.db.query(
    `update app_receives set checked_at = now() where id in (
       select id from app_receives where status = 'confirming' and checked_at < now() - greatest(interval '8 seconds', (now() - submitted_at) / 10)
        order by checked_at limit 20 for update skip locked) returning *`,
  )
  await Promise.all(rows.map((o) => check(ctx, o).catch((e: Error) => ctx.log.warn({ receive: o.id, err: e.message }, 'payment check failed; will retry'))))
  return late.length + rows.length
}
