/**
 * Self-healing payouts. `track` saves each transaction's hash before it is broadcast; `healTick` later asks
 * Horizon what became of it. It happened: the order is finished. It can never happen: the order is put back
 * for another try. Not known yet: wait. A payout with no record here is left alone.
 */
import { randomUUID } from 'node:crypto'
import type { Ctx } from '../../configuration/context'
import { fromUnits, toUnits } from './actions'
import { healRescues } from '../sui/rescue'
import { paymasterTransfer } from './core'
import { depositAccount, recordIncoming, refundToWallet } from './deposits'
import { stellarNet, tokens } from './net'

const HORIZON = { mainnet: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' } as const
/** How long a send is given before anyone else looks at it. */
const SETTLE = `interval '5 minutes'`

/**
 * Call before sending; hand the result to the send as its `onSigned`. Pass the transaction that claims the
 * order as `db`, so a claim never exists without its record.
 */
export async function track(ctx: Ctx, key: string, db: Pick<Ctx['db'], 'query'> = ctx.db) {
  const attempt = randomUUID()
  await db.query(
    `insert into payouts (key, attempt) values ($1, $2) on conflict (key) do update set attempt = $2, hash = null, max_time = null, done = false, updated_at = now()`,
    [key, attempt],
  )
  return async (hash: string, maxTime: number) => {
    // Refused once another attempt has taken over, so a slow sender can never pay a second time.
    const { rowCount } = await ctx.db.query('update payouts set hash = $3, max_time = $4, updated_at = now() where key = $1 and attempt = $2', [key, attempt, hash, maxTime])
    if (!rowCount) throw new Error('This payout was taken over by a newer attempt.')
  }
}

export type Fate = 'sent' | 'dead' | 'unknown'

export async function fate(ctx: Ctx, network: 'mainnet' | 'testnet', p: { hash: string | null; max_time: string | number | null }): Promise<Fate> {
  // Never signed, so never broadcast.
  if (!p.hash) return 'dead'
  const get = (path: string) => ctx.fetch(`${HORIZON[network]}${path}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
  const r = await get(`/transactions/${p.hash}`)
  if (r?.ok) return ((await r.json()) as { successful?: boolean }).successful ? 'sent' : 'dead'
  if (r?.status !== 404 || !p.max_time) return 'unknown'
  // "Not found" only counts once Horizon has read past the last moment the transaction could be included.
  const root = await get('/')
  const seen = root?.ok ? Date.parse(((await root.json()) as { history_latest_ledger_closed_at?: string }).history_latest_ledger_closed_at ?? '') : NaN
  return seen / 1000 > Number(p.max_time) + 60 ? 'dead' : 'unknown'
}

/** True only when money certainly did not move, so it is safe to give it back or send again. */
export async function neverPaid(ctx: Ctx, key: string) {
  const p = (await ctx.db.query('select hash, max_time from payouts where key = $1', [key])).rows[0]
  return !!p && (await fate(ctx, stellarNet(ctx)!.name, p)) === 'dead'
}

/** An order finished here has left its own worker's sight, so its app is told here too. */
const tellCashout = async (ctx: Ctx, r: { rows: Record<string, any>[] }) => (r.rows[0] ? (await import('./cashout')).tellOrder(ctx, r.rows[0]) : undefined)

/** What to do with each kind of payout once its fate is known. */
async function settle(ctx: Ctx, kind: string, id: string, f: 'sent' | 'dead', hash: string) {
  const n = stellarNet(ctx)!
  const q = (sql: string, args: unknown[]) => ctx.db.query(sql, args)
  if (kind === 'onramp') {
    if (f === 'sent') {
      const o = (await q(`update onramp_orders set status = 'delivered', delivered_tx = $2, error = null, updated_at = now() where id = $1 and delivered_tx = 'sending' returning *`, [id, hash])).rows[0]
      if (o?.app_id) await (await import('../connect/naira-settle')).notifyApp(ctx, o, 'received')
    }
    // Cleared claim: the onramp worker delivers it again.
    else await q(`update onramp_orders set delivered_tx = null, error = null, updated_at = now() where id = $1 and delivered_tx = 'sending'`, [id])
  } else if (kind === 'cashout-refund') {
    const o = (await q(`select * from cashout_orders where id = $1 and refund_tx = 'sending'`, [id])).rows[0]
    if (!o) return
    if (f === 'dead') return void (await q(`update cashout_orders set refund_tx = null, error = null, updated_at = now() where id = $1`, [id]))
    const back = toUnits(o.refund_amount) + (o.fee_usdc && o.deposit_tx ? toUnits(o.fee_usdc) : 0n)
    await tellCashout(ctx, await q(`update cashout_orders set status = 'refunded', refund_amount = $3, refund_tx = $2, error = null, updated_at = now() where id = $1 returning *`, [id, hash, fromUnits(back)]))
  } else if (kind === 'bill-refund') {
    const o = (await q(`select * from bill_orders where id = $1 and status = 'failed' and refund_tx is null`, [id])).rows[0]
    if (!o) return
    let tx = hash
    const { billPaid } = await import('./bills')
    if (f === 'dead') tx = (await refundToWallet(ctx, n, n.usdcSac, o.paid_by ?? o.address, billPaid(o), await track(ctx, `bill-refund:${id}`))).hash
    await q(`update bill_orders set status = 'refunded', refund_tx = $2, updated_at = now() where id = $1`, [id, tx])
    await q(`update payment_requests set status = 'refunded' where id = $1`, [o.request_id])
    await q(`update payouts set done = true where key = $1`, [`bill-refund:${id}`])
  } else if (kind === 'bill-forward') {
    const m = await import('../connect/bills')
    await (f === 'sent' ? m.buyForwarded(ctx, id, hash) : m.forwardAgain(ctx, id))
  } else if (kind === 'cashout-deposit') {
    const o = (await q(`select * from cashout_orders where id = $1 and deposit_tx = 'sending'`, [id])).rows[0]
    if (!o) return
    if (f === 'sent') await tellCashout(ctx, await q(`update cashout_orders set status = 'deposited', deposit_tx = $2, error = null, updated_at = now() where id = $1 returning *`, [id, hash]))
    // Never reached Linq: refund the amount and the fee through the ordinary refund worker.
    else await q(`update cashout_orders set status = 'refunding', deposit_tx = null, refund_amount = $2, refund_tx = null, updated_at = now() where id = $1`, [id, fromUnits(toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n))])
  } else if (kind === 'cashout-lapsed') {
    const o = (await q(`select c.id, r.amount as paid_amount from cashout_orders c join payment_requests r on r.id = c.request_id where c.id = $1 and c.refund_tx = 'sending'`, [id])).rows[0]
    if (!o) return
    if (f === 'sent') await tellCashout(ctx, await q(`update cashout_orders set status = 'refunded', refund_amount = $2, refund_tx = $3, error = 'Paid after the cash-out timed out; refunded.', updated_at = now() where id = $1 returning *`, [id, o.paid_amount, hash]))
    else await q(`update cashout_orders set status = 'refunding', refund_amount = $2, refund_tx = null, updated_at = now() where id = $1`, [id, o.paid_amount])
  } else if (kind === 'bridge-deposit') {
    const o = (await q(`select b.*, r.paid_by from bridge_orders b left join payment_requests r on r.id = b.request_id where b.id = $1 and b.deposit_tx = 'sending'`, [id])).rows[0]
    // A purchase's bridge leg has no payment request; it is not healed here.
    if (!o?.paid_by) return
    if (f === 'sent') return void (await q(`update bridge_orders set status = 'deposited', deposit_tx = $2, error = null, updated_at = now() where id = $1`, [id, hash]))
    const total = toUnits(o.amount_in) + (o.fee ? toUnits(o.fee) : 0n)
    // bridge_orders keeps refunds in base units, and adds the fee itself.
    await q(`update bridge_orders set status = 'refunding', deposit_tx = null, refund_amount = $2, refund_tx = null, updated_at = now() where id = $1`, [id, (total - (o.fee ? toUnits(o.fee) : 0n)).toString()])
  } else if (kind === 'bridge-refund') {
    const o = (await q(`select * from bridge_orders where id = $1 and refund_tx = 'sending'`, [id])).rows[0]
    if (!o) return
    if (f === 'dead') return void (await q(`update bridge_orders set refund_tx = null, error = null, updated_at = now() where id = $1`, [id]))
    const back = BigInt(o.refund_amount) + (o.fee ? toUnits(o.fee) : 0n)
    await q(`update bridge_orders set status = 'refunded', refund_amount = $3, refund_tx = $2, error = null, updated_at = now() where id = $1`, [id, hash, back.toString()])
  } else if (kind === 'move-forward') {
    if (f === 'sent') await q(`update wallet_moves set status = 'success', forward_tx = $2, error = null, updated_at = now() where id = $1 and forward_tx = 'sending'`, [id, hash])
    else await q(`update wallet_moves set forward_tx = null, error = null, updated_at = now() where id = $1 and forward_tx = 'sending'`, [id])
  } else if (kind === 'move-refund') {
    if (f === 'sent') await q(`update wallet_moves set status = 'refunded', refund_tx = $2, error = null, updated_at = now() where id = $1 and refund_tx = 'sending'`, [id, hash])
    else await q(`update wallet_moves set refund_tx = null, error = null, updated_at = now() where id = $1 and refund_tx = 'sending'`, [id])
  } else if (kind === 'bridge-in') {
    const o = (await q(`select * from bridge_in_orders where id = $1 and credit_tx = 'sending'`, [id])).rows[0]
    if (!o) return
    if (f === 'dead') return void (await q(`update bridge_in_orders set status = 'received', credit_tx = null, error = null, updated_at = now() where id = $1`, [id]))
    const got = BigInt(o.received_units)
    const fee = (got * BigInt(o.fee_bps)) / 10_000n + BigInt(o.flat_fee_units ?? '0')
    await q(`update bridge_in_orders set status = 'credited', credit_tx = $2, fee_units = $3, error = null, updated_at = now() where id = $1`, [id, hash, (fee > got ? got : fee).toString()])
  } else if (kind === 'cctp-burn') {
    const o = (await q(`select * from cctp_transfers where id = $1 and burn_tx is null and status in ('paid', 'requires_attention')`, [id])).rows[0]
    if (!o) return
    if (f === 'sent') return void (await q(`update cctp_transfers set status = 'burned', burn_tx = $2, error = null, updated_at = now() where id = $1`, [id, hash]))
    const total = toUnits(o.amount) + toUnits(o.fee)
    const paidBy = (await q('select paid_by from payment_requests where id = $1', [o.request_id])).rows[0]?.paid_by
    if (!paidBy) return
    const r = await refundToWallet(ctx, n, tokens(n).USDC.contract, paidBy, total, await track(ctx, `cctp-refund:${id}`))
    await q(`update cctp_transfers set status = 'refunded', refund_amount = $2, refund_tx = $3, error = 'Could not burn on Stellar; refunded in full.', updated_at = now() where id = $1`, [id, fromUnits(total), r.hash])
  } else if (kind === 'cctp-refund') {
    const o = (await q(`select * from cctp_transfers where id = $1 and refund_tx is null and burn_tx is null`, [id])).rows[0]
    if (!o) return
    const total = toUnits(o.amount) + toUnits(o.fee)
    let tx = hash
    if (f === 'dead') {
      const paidBy = (await q('select paid_by from payment_requests where id = $1', [o.request_id])).rows[0]?.paid_by
      if (!paidBy) return
      tx = (await refundToWallet(ctx, n, tokens(n).USDC.contract, paidBy, total, await track(ctx, `cctp-refund:${id}`))).hash
    }
    await q(`update cctp_transfers set status = 'refunded', refund_amount = $2, refund_tx = $3, updated_at = now() where id = $1`, [id, fromUnits(total), tx])
    await q('update payouts set done = true where key = $1', [`cctp-refund:${id}`])
  } else if (kind === 'cctp-return') {
    await (await import('../cctp/swap')).settleReturn(ctx, id, f, hash)
  } else if (kind === 'activation' || kind === 'activation-refund') {
    const o = (await q('select a.*, r.paid_by from account_activations a join payment_requests r on r.id = a.request_id where a.id = $1', [id])).rows[0]
    if (!o || o.status === 'created' || o.status === 'refunded') return
    if (kind === 'activation' && f === 'sent') return void (await q(`update account_activations set status = 'created', created_tx = $2, error = null, updated_at = now() where id = $1`, [id, hash]))
    let tx = hash
    if (kind === 'activation' || f === 'dead') {
      if (!o.paid_by) return
      tx = (await refundToWallet(ctx, n, n.xlmSac, o.paid_by, toUnits(o.amount), await track(ctx, `activation-refund:${id}`))).hash
    }
    await q(`update account_activations set status = 'refunded', refund_tx = $2, updated_at = now() where id = $1`, [id, tx])
    await q('update payouts set done = true where key = $1', [`activation-refund:${id}`])
  } else if (kind === 'recurring') {
    if (f === 'sent') await (await import('./recurring')).recurringPaid(ctx, id, hash)
    // It never went out: due again now, unless it was stopped while Klyro was checking.
    else await q('update stellar_recurring set last_error = null, next_at = now() where id = $1 and active', [id])
  } else if (kind === 'gno-desk') {
    const desk = await import('../gno-desk.service')
    await (f === 'sent' ? desk.usdcPaid(ctx, id, hash) : desk.usdcNotPaid(ctx, id))
  } else if (kind === 'username-refund') {
    const o = (await q(`select * from username_orders where id = $1 and status = 'failed' and refund_tx is null`, [id])).rows[0]
    if (!o) return
    let tx = hash
    if (f === 'dead') tx = (await refundToWallet(ctx, n, n.usdcSac, o.paid_by ?? o.address, toUnits(o.price_usdc), await track(ctx, `username-refund:${id}`))).hash
    await q(`update username_orders set status = 'refunded', refund_tx = $2, updated_at = now() where id = $1`, [id, tx])
    await q(`update payment_requests set status = 'refunded' where id = $1`, [o.request_id])
    await q('update payouts set done = true where key = $1', [`username-refund:${id}`])
  } else if (kind === 'deposit') {
    const d = (await q(`select * from stellar_deposits where op_id = $1 and status in ('forwarding', 'failed') and forward_tx is null`, [id])).rows[0]
    const kp = depositAccount(ctx)
    if (!d?.address || !kp) return
    let tx = hash
    if (f === 'dead') tx = (await paymasterTransfer({ ...n, paymaster: kp }, tokens(n)[d.asset as 'XLM' | 'USDC'].contract, d.address, toUnits(String(d.amount)), await track(ctx, `deposit:${id}`))).hash
    await q(`update stellar_deposits set status = 'forwarded', forward_tx = $2, error = null, updated_at = now() where op_id = $1`, [id, tx])
    await recordIncoming(ctx, d.address, tx, d.asset, kp.publicKey(), String(d.amount))
    await q('update payouts set done = true where key = $1', [`deposit:${id}`])
  } else if (kind === 'klyro-payout') {
    const o = (await q(`select * from klyro_payouts where id = $1 and delivered_tx is null and status in ('delivering', 'failed') and refund_tx is null`, [id])).rows[0]
    const kp = depositAccount(ctx)
    if (!o || !kp) return
    let tx = hash
    if (f === 'dead') tx = (await paymasterTransfer({ ...n, paymaster: kp }, tokens(n)[o.asset as 'XLM' | 'USDC'].contract, o.to_address, toUnits(o.amount), await track(ctx, `klyro-payout:${id}`))).hash
    const up = (await q(`update klyro_payouts set status = 'delivered', delivered_tx = $2, error = null, updated_at = now() where id = $1 returning *`, [id, tx])).rows[0]
    await q('update payouts set done = true where key = $1', [`klyro-payout:${id}`])
    const { notify, refunded } = await import('./klyro-payouts')
    await notify(ctx, up).catch(() => {})
    if (up.request_id) await refunded(ctx, up)
  } else if (kind === 'app-payout') {
    const o = (await q(`select * from cashout_orders where id = $1 and deposit_tx = 'sending'`, [id])).rows[0]
    const kp = depositAccount(ctx)
    if (!o || !kp) return
    let tx = hash
    if (f === 'dead') tx = (await paymasterTransfer({ ...n, paymaster: kp }, tokens(n).USDC.contract, o.pay_to, toUnits(o.amount_usdc), await track(ctx, `app-payout:${id}`))).hash
    await tellCashout(ctx, await q(`update cashout_orders set status = 'deposited', deposit_tx = $2, error = null, updated_at = now() where id = $1 returning *`, [id, tx]))
    await q('update payouts set done = true where key = $1', [`app-payout:${id}`])
  } else if (kind === 'buy-direct') {
    if (f === 'sent') await q(`update onramp_orders set status = 'delivered', delivered_tx = $2, updated_at = now() where id = $1 and delivered_tx = 'bridging'`, [id, hash])
    else await q(`update onramp_orders set delivered_tx = null, error = null, updated_at = now() where id = $1 and delivered_tx = 'bridging'`, [id])
  } else if (kind === 'buy-xlm-send') {
    if (f === 'sent') {
      const o = (await q(`select swap_out from onramp_orders where id = $1 and delivered_tx = 'bridging'`, [id])).rows[0]
      if (o) await q(`update onramp_orders set status = 'delivered', delivered_tx = $2, delivered_amount = $3, error = null, updated_at = now() where id = $1`, [id, hash, fromUnits(BigInt(o.swap_out))])
    }
    // Dead: nothing was sent; healBuys sends it again from the saved swap amount.
  } else if (kind === 'buy-xlm-swap') {
    // Landed but the amount was not saved (a crash): a person must see what it paid out. Dead: the swap never ran, so take it again.
    if (f === 'sent') await q(`update onramp_orders set error = $2, updated_at = now() where id = $1 and delivered_tx = 'bridging' and swap_out is null`, [id, `swapped to XLM (${hash}) but the amount was not saved. Klyro support is finishing it by hand; your money is safe.`])
    else await q(`update onramp_orders set delivered_tx = null, error = null, updated_at = now() where id = $1 and delivered_tx = 'bridging' and swap_out is null`, [id])
  } else if (kind === 'buy-bridge') {
    const o = (await q(`select * from onramp_orders where id = $1 and delivered_tx = 'bridging' and bridge_id is not null`, [id])).rows[0]
    if (!o) return
    if (f === 'sent') {
      await q(`update bridge_orders set status = 'deposited', deposit_tx = $2, error = null, updated_at = now() where id = $1 and deposit_tx = 'sending'`, [o.bridge_id, hash])
      await q(`update onramp_orders set status = 'delivered', delivered_tx = $2, error = null, updated_at = now() where id = $1`, [id, hash])
    } else {
      // Nothing was paid: drop the unused bridge order so the worker can quote again.
      await q('update onramp_orders set bridge_id = null, delivered_tx = null, error = null, updated_at = now() where id = $1', [id])
      await q(`delete from bridge_orders where id = $1 and deposit_tx = 'sending'`, [o.bridge_id])
    }
  }
}

/** A purchase claimed for the bridge that never signed anything (a crash first): let the worker take it again. */
async function freeUnsignedBuys(ctx: Ctx) {
  await ctx.db.query(
    `update onramp_orders o set delivered_tx = null, updated_at = now()
      where o.delivered_tx = 'bridging' and o.bridge_id is null and o.updated_at < now() - interval '15 minutes'
        and not exists (select 1 from payouts p where p.key in ('buy-direct:' || o.id, 'buy-bridge:' || o.id))`,
  )
}

export async function healTick(ctx: Ctx) {
  await healRescues(ctx)
  const n = stellarNet(ctx)
  if (!n || !tokens(n)) return 0
  await freeUnsignedBuys(ctx)
  await (await import('./buy')).healBuys(ctx)
  const { rows } = await ctx.db.query(`select key, attempt, hash, max_time from payouts where not done and updated_at < now() - ${SETTLE} order by updated_at limit 20`)
  for (const p of rows) {
    const at = p.key.indexOf(':')
    const [kind, id] = [p.key.slice(0, at), p.key.slice(at + 1)]
    try {
      const f = await fate(ctx, n.name, p)
      if (f === 'unknown') {
        await ctx.db.query('update payouts set updated_at = now() where key = $1', [p.key])
        continue
      }
      // Marked done first; a resend inside `settle` opens the record again. A dead attempt is also
      // revoked, so a sender still waiting in the queue can never broadcast it later. Nothing happens
      // if it signed or was replaced since it was read.
      const { rowCount } = await ctx.db.query(
        `update payouts set done = true, updated_at = now(), attempt = case when $4 then 'revoked' else attempt end where key = $1 and attempt = $2 and hash is not distinct from $3`,
        [p.key, p.attempt, p.hash, f === 'dead'],
      )
      if (!rowCount) continue
      await settle(ctx, kind, id, f, p.hash)
    } catch (e) {
      await ctx.db.query('update payouts set done = false, updated_at = now() where key = $1', [p.key])
      ctx.log.warn({ payout: p.key, err: (e as Error).message }, 'healing payout failed')
    }
  }
  return rows.length
}
