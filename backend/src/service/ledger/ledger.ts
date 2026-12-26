/**
 * The ledger: double-entry books for every naira money movement, kept in ledger_journals and
 * ledger_postings (migrations/043_ledger.sql), append-only.
 *
 * Journals are derived from an order's recorded money fields (amounts, fees, real transaction
 * hashes), never from its status name alone. derive() is pure: given an order row it returns every
 * journal the order implies so far, each with a stable key. Posting is idempotent, so the worker can
 * replay any order at any time, and a step skipped between two reads is still posted.
 *
 * Accounts (USDC unless noted; a naira purchase of XLM is booked in XLM):
 *   user:<address>     a Klyro account (or a Connect app's refund address)
 *   klyro:settlement   the paymaster: what Klyro holds while an order is in flight
 *   klyro:fees         Klyro's fee revenue
 *   linq:offramp       USDC sent to Linq, not yet paid out or returned
 *   fx:linq            the conversion with Linq, in both USDC and NGN
 *   bank:external      Nigerian bank accounts (NGN)
 *   bills:provider     USDC spent on a delivered bill
 *   expense:linq       what Linq kept from a failed payout's refund
 *
 * A finished order leaves nothing in klyro:settlement or linq:offramp. reconcile() checks that.
 */
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'

export type Source = 'cashout' | 'onramp' | 'bill' | 'cctp' | 'bridge' | 'bridge_in' | 'move' | 'payout'
export type Currency = 'USDC' | 'XLM' | 'NGN'
export interface Posting {
  account: string
  currency: Currency
  /** Signed, in units of 10^-7. */
  units: bigint
}
export interface Journal {
  key: string
  source: Source
  sourceId: string
  step: string
  txHash: string | null
  memo: string
  postings: Posting[]
}

const SCALE = 7
/** "12.5" → 125000000n. Money is never a float. */
export function units(v: string | number | null | undefined): bigint {
  const s = String(v ?? '0').trim()
  const m = /^(-)?(\d*)(?:\.(\d*))?$/.exec(s)
  if (!m) throw new Error(`not an amount: ${s}`)
  const frac = (m[3] ?? '').slice(0, SCALE).padEnd(SCALE, '0')
  const n = BigInt((m[2] || '0') + frac)
  return m[1] ? -n : n
}
/** 125000000n → "12.5" */
export function amount(u: bigint): string {
  const neg = u < 0n
  const a = (neg ? -u : u).toString().padStart(SCALE + 1, '0')
  const out = `${a.slice(0, -SCALE)}.${a.slice(-SCALE)}`.replace(/\.?0+$/, '')
  return (neg ? '-' : '') + out
}

export const A = {
  user: (address: string) => `user:${address}`,
  settlement: 'klyro:settlement',
  fees: 'klyro:fees',
  offramp: 'linq:offramp',
  fx: 'fx:linq',
  bank: 'bank:external',
  bills: 'bills:provider',
  linqLoss: 'expense:linq',
  cctpInFlight: 'cctp:in_flight',
  base: 'external:base',
  cctpFee: 'expense:cctp',
  /** Handed to, or received from, a cross-chain bridge. */
  bridge: 'external:bridge',
  app: (id: string) => `app:${id}`,
} as const

/** A transaction hash that really went out ('sending' is only a claim). */
const real = (h: unknown): h is string => typeof h === 'string' && h.length > 0 && h !== 'sending'

type Row = Record<string, any>

/** Moves `u` from one account to another. Zero amounts are left out. */
const move = (from: string, to: string, u: bigint, currency: Currency = 'USDC'): Posting[] =>
  u === 0n ? [] : [{ account: from, currency, units: -u }, { account: to, currency, units: u }]

function journals(source: Source, id: string) {
  const out: Journal[] = []
  const add = (step: string, memo: string, postings: Posting[], txHash: string | null = null) => {
    if (postings.length) out.push({ key: `${source}:${id}:${step}`, source, sourceId: id, step, txHash, memo, postings })
  }
  return { out, add }
}

/** Cash-out: USDC from a Klyro account, through Klyro, to Linq, paid out in naira to a bank. */
export function deriveCashout(o: Row): Journal[] {
  const { out, add } = journals('cashout', o.id)
  const user = A.user(o.address)
  const amt = units(o.amount_usdc)
  const fee = units(o.fee_usdc)
  if (real(o.deposit_tx)) {
    // Paid, and Klyro forwarded the amount to Linq (its fee stays behind).
    add('paid', `Paid Klyro ${amount(amt + fee)} USDC for a cash-out`, move(user, A.settlement, amt + fee))
    add('fee', `Klyro's cash-out fee`, move(A.settlement, A.fees, fee))
    add('deposited', `Forwarded ${amount(amt)} USDC to Linq`, move(A.settlement, A.offramp, amt), o.deposit_tx)
    if (o.status === 'success') {
      const ngn = units(o.paid_ngn ?? o.amount_ngn)
      add('paid_out', `Linq paid ₦${amount(ngn)} to ${o.bank_name} ••${o.account_last4}`, [...move(A.offramp, A.fx, amt), ...move(A.fx, A.bank, ngn, 'NGN')])
    }
    if (real(o.refund_from_tx)) {
      // Linq sent the failed payout back to the paymaster. Then Klyro pays the user back, fee included.
      const refunded = o.status === 'refunded'
      const back = units(o.refund_amount) - (refunded ? fee : 0n)
      add('returned', `Linq returned ${amount(back)} USDC from a failed payout`, [
        { account: A.offramp, currency: 'USDC', units: -amt },
        { account: A.settlement, currency: 'USDC', units: back },
        ...(amt - back === 0n ? [] : [{ account: A.linqLoss, currency: 'USDC' as const, units: amt - back }]),
      ], o.refund_from_tx)
      if (refunded && real(o.refund_tx)) {
        add('fee_reversed', `Cash-out fee returned`, move(A.fees, A.settlement, fee))
        add('refunded', `Refunded ${amount(back + fee)} USDC`, move(A.settlement, user, back + fee), o.refund_tx)
      }
    } else if (o.status === 'refunded' && real(o.refund_bridge_tx) && real(o.refund_tx)) {
      // Paycrest era (Dec 2026): the failed payout came back from Base by CCTP, minted straight to
      // the user (refund_tx), fee included. No Linq refund to the paymaster, so no refund_from_tx.
      const back = units(o.refund_amount) - fee
      add('returned', `Returned ${amount(back)} USDC from Base by CCTP after a failed payout`, [
        { account: A.offramp, currency: 'USDC', units: -amt },
        { account: A.settlement, currency: 'USDC', units: back },
        ...(amt - back === 0n ? [] : [{ account: A.cctpFee, currency: 'USDC' as const, units: amt - back }]),
      ], o.refund_bridge_tx)
      add('fee_reversed', `Cash-out fee returned`, move(A.fees, A.settlement, fee))
      add('refunded', `Refunded ${amount(back + fee)} USDC`, move(A.settlement, user, back + fee), o.refund_tx)
    }
  } else if (o.status === 'refunded' && real(o.refund_tx)) {
    // Paid, never forwarded (the order lapsed, or Linq could not be reached): everything went back.
    const paid = units(o.refund_amount)
    add('paid', `Paid Klyro ${amount(paid)} USDC for a cash-out`, move(user, A.settlement, paid))
    add('refunded', `Refunded ${amount(paid)} USDC: the cash-out never reached Linq`, move(A.settlement, user, paid), o.refund_tx)
  }
  return out
}

/**
 * Buying with naira: naira to Linq, the asset (USDC, or XLM) from Linq to the paymaster, forwarded
 * less Klyro's fee. The *_usdc columns hold amounts of the order's asset (037_onramp_xlm.sql).
 */
export function deriveOnramp(o: Row): Journal[] {
  const { out, add } = journals('onramp', o.id)
  const cur: Currency = o.asset === 'XLM' ? 'XLM' : 'USDC'
  const amt = units(o.amount_usdc)
  const fee = units(o.fee_usdc)
  const deliver = units(o.deliver_usdc)
  if (real(o.received_tx)) {
    const ngn = units(o.amount_ngn)
    add('naira_in', `₦${amount(ngn)} paid in, ${amount(amt)} ${cur} received from Linq`, [...move(A.bank, A.fx, ngn, 'NGN'), ...move(A.fx, A.settlement, amt, cur)], o.received_tx)
  }
  if (o.status === 'delivered' && real(o.delivered_tx)) {
    add('fee', `Klyro's fee for buying ${cur}`, move(A.settlement, A.fees, fee, cur))
    add('delivered', `Delivered ${amount(deliver)} ${cur}`, move(A.settlement, A.user(o.address), deliver, cur), o.delivered_tx)
  }
  return out
}

/** Bills: USDC paid to the paymaster, then spent on the bill or sent back. */
export function deriveBill(o: Row): Journal[] {
  const { out, add } = journals('bill', o.id)
  const amt = units(o.amount_usdc)
  // Paid by an app's own deposit: that brought Klyro's fee as well.
  const fee = real(o.deposit_tx) ? units(o.fee_usdc) : 0n
  const payer = real(o.deposit_tx) ? A.app(o.app_id) : A.user(o.paid_by ?? o.address)
  if (o.paid_by && o.status !== 'awaiting_payment') add('paid', `Paid ${amount(amt + fee)} USDC for ${o.product_name}`, move(payer, A.settlement, amt + fee))
  if (o.status === 'delivered') add('fee', `Klyro's fee for a bill`, move(A.settlement, A.fees, fee))
  if (o.status === 'delivered') add('delivered', `${o.product_name} delivered to ${o.customer_id}`, move(A.settlement, A.bills, amt))
  if (o.status === 'refunded' && real(o.refund_tx)) add('refunded', `Refunded ${amount(amt + fee)} USDC: ${o.product_name} failed`, move(A.settlement, payer, amt + fee), o.refund_tx)
  return out
}

/**
 * Cross-chain USDC (Circle CCTP, Stellar → Base): paid to Klyro, burned on Stellar (in flight),
 * minted on Base to the user's address. What Circle kept (fast transfers only) is an expense.
 */
export function deriveCctp(o: Row): Journal[] {
  const { out, add } = journals('cctp', o.id)
  const user = A.user(o.address)
  const amt = units(o.amount)
  const fee = units(o.fee)
  if (!real(o.paid_tx)) return out
  add('paid', `Paid Klyro ${amount(amt + fee)} USDC to send to ${o.to_chain}`, move(user, A.settlement, amt + fee), o.paid_tx)
  add('fee', `Klyro's cross-chain fee and destination gas`, move(A.settlement, A.fees, fee))
  if (real(o.burn_tx)) {
    add('burned', `Burned ${amount(amt)} USDC on Stellar for ${o.to_chain}`, move(A.settlement, A.cctpInFlight, amt), o.burn_tx)
    if (o.status === 'completed' && real(o.mint_tx)) {
      const minted = o.minted_units ? BigInt(o.minted_units) * 10n : amt // CCTP units are 6-decimal
      add('minted', o.swap_to ? `Minted ${amount(minted)} USDC on ${o.to_chain} and swapped it to ${o.swap_asset} for ${o.swap_to}` : `Minted ${amount(minted)} USDC on ${o.to_chain} to ${o.recipient}`, [...move(A.cctpInFlight, A.base, minted), ...move(A.cctpInFlight, A.cctpFee, amt - minted)], o.mint_tx)
    }
    if (o.status === 'refunded' && real(o.refund_tx)) {
      // A swap that could not be made: the USDC came back over Circle, then everything went back to who paid.
      add('came_back', `${amount(amt)} USDC came back from ${o.to_chain}, not swapped`, move(A.cctpInFlight, A.settlement, amt), o.return_tx)
      add('fee_reversed', `Cross-chain fee returned`, move(A.fees, A.settlement, fee))
      add('refunded', `Refunded ${amount(amt + fee)} USDC: the swap could not be made`, move(A.settlement, user, amt + fee), o.refund_tx)
    }
  } else if (o.status === 'refunded' && real(o.refund_tx)) {
    add('fee_reversed', `Cross-chain fee returned`, move(A.fees, A.settlement, fee))
    add('refunded', `Refunded ${amount(amt + fee)} USDC: the burn did not go out`, move(A.settlement, user, amt + fee), o.refund_tx)
  }
  return out
}

/**
 * A bridge paid through Klyro (it has a payment request). One the wallet paid directly never touched
 * Klyro, and a purchase's bridge leg is already booked by the purchase.
 */
export function deriveBridge(o: Row): Journal[] {
  const { out, add } = journals('bridge', o.id)
  if (!o.request_id) return out
  const cur = o.asset as Currency
  const user = A.user(o.address)
  const amt = units(o.amount_in)
  const fee = units(o.fee)
  if (real(o.deposit_tx)) {
    add('paid', `Paid Klyro ${amount(amt + fee)} ${cur} to send to ${o.dest_chain}`, move(user, A.settlement, amt + fee, cur))
    add('fee', `Klyro's cross-chain fee`, move(A.settlement, A.fees, fee, cur))
    add('sent', `Sent ${amount(amt)} ${cur} to the bridge`, move(A.settlement, A.bridge, amt, cur), o.deposit_tx)
  }
  if (o.status === 'refunded' && real(o.refund_tx)) {
    // bridge_orders keeps refunds in base units.
    const back = BigInt(o.refund_amount)
    if (real(o.deposit_tx)) {
      add('returned', `The bridge returned ${amount(back - fee)} ${cur}`, move(A.bridge, A.settlement, back - fee, cur))
      add('fee_reversed', `Cross-chain fee returned`, move(A.fees, A.settlement, fee, cur))
    } else add('paid', `Paid Klyro ${amount(back)} ${cur} to send to ${o.dest_chain}`, move(user, A.settlement, back, cur))
    add('refunded', `Refunded ${amount(back)} ${cur}`, move(A.settlement, user, back, cur), o.refund_tx)
  }
  return out
}

/** Received from another chain: from the bridge to the account, less Klyro's fee. */
export function deriveBridgeIn(o: Row): Journal[] {
  const { out, add } = journals('bridge_in', o.id)
  if (o.status !== 'credited' || !real(o.credit_tx)) return out
  const got = BigInt(o.received_units)
  const fee = BigInt(o.fee_units ?? '0')
  add('received', `${amount(got)} USDC arrived from ${o.origin_chain}`, move(A.bridge, A.settlement, got), o.dest_tx)
  add('fee', `Klyro's fee for receiving`, move(A.settlement, A.fees, fee))
  const other = o.pay_to && !o.paid_back
  add('credited', `${other ? 'Paid' : 'Credited'} ${amount(got - fee)} USDC`, move(A.settlement, A.user(other ? o.pay_to : o.address), got - fee), o.credit_tx)
  return out
}

/** A wallet move passes through Klyro only when Klyro forwards what arrived, or a refund of it. */
export function deriveMove(o: Row): Journal[] {
  const { out, add } = journals('move', o.id)
  const through = (step: string, u: bigint, hash: string) => {
    add(`${step}_in`, `${amount(u)} USDC arrived from the bridge`, move(A.bridge, A.settlement, u))
    add(step, `Passed ${amount(u)} USDC on to the wallet`, move(A.settlement, A.user(o.wallet), u), hash)
  }
  if (o.status === 'success' && real(o.forward_tx)) through('forwarded', units(o.amount_out), o.forward_tx)
  if (o.status === 'refunded' && real(o.refund_tx)) through('refunded', BigInt(o.refund_amount), o.refund_tx)
  return out
}

/** An app's payout: from the app, through Klyro, to the account (or back to the app). */
export function derivePayout(o: Row): Journal[] {
  const { out, add } = journals('payout', o.id)
  if (!real(o.deposit_tx)) return out
  const cur = o.asset as Currency
  const amt = units(o.amount)
  const app = A.app(o.app_id)
  if (o.status === 'delivered' && real(o.delivered_tx)) {
    add('paid', `Received ${amount(amt)} ${cur} for a payout`, move(app, A.settlement, amt, cur), o.deposit_tx)
    add('delivered', `Paid out ${amount(amt)} ${cur}`, move(A.settlement, A.user(o.to_address), amt, cur), o.delivered_tx)
  } else if (o.status === 'failed' && real(o.refund_tx)) {
    add('paid', `Received ${amount(amt)} ${cur} for a payout`, move(app, A.settlement, amt, cur), o.deposit_tx)
    add('refunded', `Returned ${amount(amt)} ${cur} to the app`, move(A.settlement, app, amt, cur), o.refund_tx)
  }
  return out
}

const TABLE: Record<Source, string> = { cashout: 'cashout_orders', onramp: 'onramp_orders', bill: 'bill_orders', cctp: 'cctp_transfers', bridge: 'bridge_orders', bridge_in: 'bridge_in_orders', move: 'wallet_moves', payout: 'klyro_payouts' }
const DERIVE: Record<Source, (o: Row) => Journal[]> = { cashout: deriveCashout, onramp: deriveOnramp, bill: deriveBill, cctp: deriveCctp, bridge: deriveBridge, bridge_in: deriveBridgeIn, move: deriveMove, payout: derivePayout }

/** Posts what an order implies and is not posted yet. Returns how many journals were new. */
async function postOrder(c: import('../../data/db').Tx, source: Source, id: string) {
  const { rows } = await c.query(`select * from ${TABLE[source]} where id = $1`, [id])
  if (!rows[0]) return 0
  let fresh = 0
  for (const j of DERIVE[source](rows[0])) {
    const ins = await c.query(
      `insert into ledger_journals (key, source, source_id, step, tx_hash, memo) values ($1, $2, $3, $4, $5, $6) on conflict (key) do nothing returning id`,
      [j.key, j.source, j.sourceId, j.step, j.txHash, j.memo],
    )
    if (!ins.rows[0]) continue
    fresh++
    for (const p of j.postings) await c.query(`insert into ledger_postings (journal_id, account, currency, amount) values ($1, $2, $3, $4)`, [ins.rows[0].id, p.account, p.currency, amount(p.units)])
  }
  return fresh
}

/** Worker: posts queued orders, each in its own transaction. A failing order is retried later, last. */
export async function ledgerTick(ctx: Ctx, limit = 200) {
  const { rows } = await ctx.db.query(`select source, source_id, queued_at::text as queued_at from ledger_outbox order by attempts, queued_at limit $1`, [limit])
  let posted = 0
  for (const q of rows) {
    try {
      posted += await tx(ctx.db, async (c) => {
        const n = await postOrder(c, q.source, q.source_id)
        // Only if it was not queued again meanwhile: a newer change gets its own pass. (As text: a JS
        // Date would drop the microseconds and never match.)
        await c.query(`delete from ledger_outbox where source = $1 and source_id = $2 and queued_at = $3::timestamptz`, [q.source, q.source_id, q.queued_at])
        return n
      })
    } catch (e) {
      ctx.log.error({ source: q.source, order: q.source_id, err: (e as Error).message }, 'ledger posting failed')
      await ctx.db.query(`update ledger_outbox set attempts = attempts + 1, last_error = $3 where source = $1 and source_id = $2`, [q.source, q.source_id, (e as Error).message.slice(0, 300)]).catch(() => {})
    }
  }
  return { queued: rows.length, posted }
}

/** Balance of every account, per currency. */
export async function balances(ctx: Ctx) {
  const { rows } = await ctx.db.query(
    `select case when account like 'user:%' then 'user:*' else account end as account, currency, sum(amount)::text as balance, count(distinct journal_id)::int as journals
       from ledger_postings group by 1, 2 order by 1, 2`,
  )
  return rows.map((r) => ({ account: r.account, currency: r.currency, balance: amount(units(r.balance)), journals: r.journals }))
}

/** One order's journals, oldest first: its audit trail. */
export async function trail(ctx: Ctx, source: Source, id: string) {
  const { rows } = await ctx.db.query(
    `select j.key, j.step, j.tx_hash, j.memo, j.created_at, json_agg(json_build_object('account', p.account, 'currency', p.currency, 'amount', p.amount::text) order by p.id) as postings
       from ledger_journals j join ledger_postings p on p.journal_id = j.id where j.source = $1 and j.source_id = $2 group by j.id order by j.id`,
    [source, id],
  )
  return rows.map((r) => ({ ...r, postings: r.postings.map((p: { amount: string }) => ({ ...p, amount: amount(units(p.amount)) })) }))
}

const FINAL: Record<Source, string[]> = {
  cashout: ['success', 'refunded', 'failed', 'expired'],
  onramp: ['delivered', 'failed', 'expired', 'refunded'],
  bill: ['delivered', 'refunded', 'failed', 'expired', 'cancelled'],
  cctp: ['completed', 'refunded', 'failed', 'expired'],
  bridge: ['success', 'refunded', 'failed', 'expired'],
  bridge_in: ['credited', 'refunded', 'failed', 'expired'],
  move: ['success', 'refunded', 'failed', 'expired'],
  payout: ['delivered', 'failed', 'expired'],
}

export interface Discrepancy {
  kind: 'unbalanced' | 'left_in_settlement' | 'left_at_linq' | 'stuck' | 'paid_not_booked' | 'not_posted' | 'linq_disagrees'
  source?: Source
  id?: string
  detail: string
}

/**
 * Checks the books against the orders (and, with `linq`, against Linq):
 *   - every journal balances (the database enforces it; this proves it)
 *   - a finished order leaves nothing in klyro:settlement or linq:offramp
 *   - an unfinished order does not hold money for more than a day without moving
 *   - a cash-out paid for but never forwarded or refunded is money nobody has booked
 *   - nothing waits in the outbox for long
 *   - Linq agrees that what the books call paid out (or paid in) really was
 */
export async function reconcile(ctx: Ctx, opts: { linq?: boolean; days?: number } = {}) {
  const found: Discrepancy[] = []
  const unbalanced = await ctx.db.query(`select journal_id, currency, sum(amount)::text as off from ledger_postings group by 1, 2 having sum(amount) <> 0`)
  for (const r of unbalanced.rows) found.push({ kind: 'unbalanced', detail: `journal ${r.journal_id} is off by ${r.off} ${r.currency}` })

  for (const source of Object.keys(TABLE) as Source[]) {
    const left = await ctx.db.query(
      `select j.source_id, p.account, p.currency, sum(p.amount)::text as left, o.status
         from ledger_postings p join ledger_journals j on j.id = p.journal_id join ${TABLE[source]} o on o.id = j.source_id
        where j.source = $1 and p.account in ($2, $3) and o.status = any($4)
        group by 1, 2, 3, 5 having sum(p.amount) <> 0`,
      [source, A.settlement, A.offramp, FINAL[source]],
    )
    for (const r of left.rows)
      found.push({
        kind: r.account === A.offramp ? 'left_at_linq' : 'left_in_settlement',
        source,
        id: r.source_id,
        detail: `${r.status} ${source} still has ${amount(units(r.left))} ${r.currency} in ${r.account}`,
      })
    const stuck = await ctx.db.query(
      `select j.source_id, p.account, p.currency, sum(p.amount)::text as held, o.status, o.error
         from ledger_postings p join ledger_journals j on j.id = p.journal_id join ${TABLE[source]} o on o.id = j.source_id
        where j.source = $1 and p.account in ($2, $3) and not (o.status = any($4)) and o.updated_at < now() - interval '1 day'
        group by 1, 2, 3, 5, 6 having sum(p.amount) <> 0`,
      [source, A.settlement, A.offramp, FINAL[source]],
    )
    for (const r of stuck.rows)
      found.push({ kind: 'stuck', source, id: r.source_id, detail: `${source} has held ${amount(units(r.held))} ${r.currency} in ${r.account} for over a day (${r.status})${r.error ? `: ${r.error}` : ''}` })
  }

  const unbooked = await ctx.db.query(
    `select c.id, c.status, p.amount from cashout_orders c join payment_requests p on p.id = c.request_id
      where p.status = 'paid' and c.status = any($1) and not exists (select 1 from ledger_journals j where j.source = 'cashout' and j.source_id = c.id)
        and not exists (select 1 from ledger_outbox q where q.source = 'cashout' and q.source_id = c.id)`,
    [FINAL.cashout],
  )
  for (const r of unbooked.rows) found.push({ kind: 'paid_not_booked', source: 'cashout', id: r.id, detail: `${r.status} cash-out was paid ${r.amount} USDC that was neither forwarded nor refunded` })

  const stale = await ctx.db.query(`select source, source_id, attempts, last_error from ledger_outbox where queued_at < now() - interval '10 minutes' order by queued_at limit 50`)
  for (const r of stale.rows) found.push({ kind: 'not_posted', source: r.source, id: r.source_id, detail: r.last_error ? `posting failed ${r.attempts}x: ${r.last_error}` : 'waiting to be posted for over 10 minutes' })

  let linqChecked = 0
  if (opts.linq) {
    const { checkLinq } = await import('./linq-check')
    const r = await checkLinq(ctx, opts.days ?? 7)
    linqChecked = r.checked
    found.push(...r.found)
  }

  const outbox = Number((await ctx.db.query(`select count(*) from ledger_outbox`)).rows[0].count)
  return { ok: found.length === 0, checkedAt: new Date().toISOString(), outbox, linqChecked, discrepancies: found }
}

/** Daily: reconcile with Linq, and log loudly when anything is off. */
export async function reconcileTick(ctx: Ctx) {
  const r = await reconcile(ctx, { linq: true })
  if (!r.ok) ctx.log.error({ count: r.discrepancies.length, first: r.discrepancies.slice(0, 5) }, 'ledger reconciliation found discrepancies')
  else ctx.log.info({ linqChecked: r.linqChecked }, 'ledger reconciled')
  return r
}
