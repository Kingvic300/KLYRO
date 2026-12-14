/**
 * Klyro Admin: staff routes for running Klyro day to day, under /v1/admin.
 * Lists what needs attention (merchants, deposits, naira orders, apps) and the
 * few actions that need a person: forwarding or resolving a deposit, revoking an app.
 */
import type { Role } from './admin/roles'
import * as ledger from './ledger/ledger'
import { getPayment } from './payments/payments'
import { Injectable } from '@nestjs/common'
import type { Request } from 'express'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { parseBody } from '../decorators/params.decorator'
import { bad, notFound } from '../exception/errors'
import { stellarNet, tokens } from './stellar/net'
import { paymasterTransfer } from './stellar/core'
import { stellarAddress, toUnits } from './stellar/actions'
import { depositAccount, recordIncoming } from './stellar/deposits'
import { balances, endStaffSession, n0, normEmail, staffOf, startStaffLogin, verifyStaffLogin } from './admin/admin'
import { audit } from '../data/audit'
import { rateLimit } from '../utils/ratelimit'

export const merchantsQuery = z.object({ status: z.enum(['pending', 'verified', 'rejected']).optional() })
export const depositsQuery = z.object({ status: z.enum(['unmatched', 'failed', 'forwarded', 'resolved', 'forwarding']).optional() })
const forwardSchema = z.object({ wallet: stellarAddress, confirmFailed: z.boolean().default(false), note: z.string().max(300).optional() })
export const resolveSchema = z.object({ note: z.string().min(3).max(300) })
export const ordersQuery = z.object({ type: z.enum(['cashout', 'onramp']).default('cashout'), filter: z.enum(['attention', 'open', 'all']).default('attention') })

export const ledgerReconcileQuery = z.object({ linq: z.enum(['0', '1']).optional(), days: z.coerce.number().int().min(1).max(90).optional() })
export const paymentsQuery = z.object({ status: z.enum(['created', 'processing', 'source_confirmed', 'awaiting_destination', 'completed', 'refunded', 'failed', 'expired', 'requires_attention']).optional(), cursor: z.string().max(200).optional() })
export const ledgerTrailParams = z.object({ source: z.enum(['cashout', 'onramp', 'bill', 'cctp']), id: z.string().min(1).max(100) })

@Injectable()
export class AdminService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** Step 1: email a sign-in code (only if the address is staff; the reply is the same either way). */
  async login(email: string, ip: string) {
    await rateLimit(this.ctx.redis, `adm:login:ip:${ip}`, 10, 3600)
    await rateLimit(this.ctx.redis, `adm:login:em:${normEmail(email)}`, 5, 3600)
    await startStaffLogin(this.ctx, email)
    return { ok: true }
  }

  /** Step 2: the code becomes a 12-hour session token. */
  async verify(email: string, code: string, ip: string) {
    await rateLimit(this.ctx.redis, `adm:verify:ip:${ip}`, 20, 3600)
    const out = await verifyStaffLogin(this.ctx, email, code)
    await audit(this.ctx.db, { actor: `staff:${out.email}`, action: 'admin sign-in', ipHash: ip })
    return out
  }

  async logout(authorization: string | undefined) {
    await endStaffSession(this.ctx, authorization)
    return { ok: true }
  }

  /** Who is signed in to Admin. */
  async me(authorization: string | undefined) {
    return { staff: true, ...(await staffOf(this.ctx, authorization)) }
  }

  /** Staff emails: the fixed ones from STAFF_EMAILS, then the ones added in the app. */
  async staff() {
    const fixed = this.ctx.cfg.STAFF_EMAILS.map(normEmail)
    const { rows } = await this.ctx.db.query('select email, added_by, added_at, role from staff_emails order by added_at')
    return {
      items: [...fixed.map((email) => ({ email, fixed: true, addedBy: null, addedAt: null, role: 'owner' })), ...rows.filter((r) => !fixed.includes(r.email)).map((r) => ({ email: r.email, fixed: false, addedBy: r.added_by, addedAt: r.added_at, role: r.role }))],
    }
  }

  async addStaff(email: string, authorization: string | undefined, role: Role = 'analyst') {
    const who = await staffOf(this.ctx, authorization)
    if (who?.email === normEmail(email)) throw bad('You cannot change your own role. Ask another owner.')
    const before = (await this.ctx.db.query('select role from staff_emails where email = $1', [normEmail(email)])).rows[0]?.role
    if (before && before !== role) await audit(this.ctx.db, { actor: `staff:${who?.email}`, action: 'staff role', target: normEmail(email), detail: { before, after: role } })
    await this.ctx.db.query('insert into staff_emails (email, added_by, role) values ($1, $2, $3) on conflict (email) do update set role = excluded.role', [normEmail(email), who?.email ?? null, role])
    return { ok: true }
  }

  /** Removing yourself, or someone in STAFF_EMAILS, is refused (so nobody locks staff out by accident). */
  async removeStaff(email: string, authorization: string | undefined) {
    const e = normEmail(email)
    const who = await staffOf(this.ctx, authorization)
    if (who?.email === e) throw bad('You cannot remove yourself. Ask another staff member.')
    if (this.ctx.cfg.STAFF_EMAILS.map(normEmail).includes(e)) throw bad('This email is set in STAFF_EMAILS on the server. Remove it there.')
    const { rowCount } = await this.ctx.db.query('delete from staff_emails where email = $1', [e])
    if (!rowCount) throw notFound('That email is not staff.')
    return { ok: true }
  }

  /** Counts, balances and what needs a person. */
  async overview() {
    const ctx = this.ctx
    const q = (sql: string) => ctx.db.query(sql).then(n0, () => 0)
    const n = stellarNet(ctx)
    const dep = depositAccount(ctx)
    const [wallets, wallets7d, developers, apps, devPending, merchantsPending, depUnmatched, depFailed, cashoutStuck, cashoutRefundDue, onrampStuck, disputesOpen, supportOpen, webhooksDead, pendingLate, paymaster, deposit] = await Promise.all([
      q('select count(*)::int as n from stellar_accounts'),
      q(`select count(*)::int as n from stellar_accounts where created_at > now() - interval '7 days'`),
      q('select count(*)::int as n from dev_accounts'),
      q('select count(*)::int as n from dev_apps where revoked_at is null'),
      q(`select count(*)::int as n from dev_access_requests where status = 'pending'`),
      q(`select count(*)::int as n from merchants where status = 'pending'`),
      q(`select count(*)::int as n from stellar_deposits where status = 'unmatched'`),
      q(`select count(*)::int as n from stellar_deposits where status = 'failed'`),
      q(`select count(*)::int as n from cashout_orders where (status in ('deposited', 'processing') and updated_at < now() - interval '1 hour') or (error is not null and status not in ('success', 'refunded', 'expired'))`),
      q(`select count(*)::int as n from cashout_orders where status in ('refund_due', 'refunding')`),
      q(`select count(*)::int as n from onramp_orders where (status in ('processing', 'received') and updated_at < now() - interval '1 hour') or (error is not null and status <> 'delivered')`),
      q(`select count(*)::int as n from transaction_disputes where status = 'open'`),
      q(`select count(*)::int as n from support_threads where status = 'open' and last_from = 'user'`),
      q(`select count(*)::int as n from webhook_deliveries where status = 'dead' and created_at > now() - interval '7 days'`),
      q(`select count(*)::int as n from stellar_events where status = 'pending' and at < now() - interval '15 minutes' and at > now() - interval '7 days'`),
      n ? balances(ctx, n.paymaster.publicKey()) : null,
      dep ? balances(ctx, dep.publicKey()) : null,
    ])
    return ({
      network: n?.name ?? null,
      counts: { wallets, wallets7d, developers, apps },
      attention: { supportOpen, webhooksDead, pendingLate, disputesOpen, devPending, merchantsPending, depUnmatched, depFailed, cashoutStuck, cashoutRefundDue, onrampStuck },
      accounts: {
        paymaster: n ? { address: n.paymaster.publicKey(), ...paymaster } : null,
        deposit: dep ? { address: dep.publicKey(), ...deposit } : null,
      },
      thresholds: { paymasterMinXlm: ctx.cfg.STELLAR_PAYMASTER_MIN_XLM },
    })
  }

  async merchants(s: z.infer<typeof merchantsQuery>) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from merchants where ($1::text is null or status = $1) order by created_at desc limit 200', [s.status ?? null])
    return ({ items: rows.map((m) => ({ id: m.id, owner: m.owner, address: m.address, name: m.name, category: m.category, website: m.website, status: m.status, note: m.note, createdAt: m.created_at })) })
  }

  async deposits(s: z.infer<typeof depositsQuery>) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query(`select * from stellar_deposits where ($1::text is null or status = $1) order by created_at desc limit 200`, [s.status ?? null])
    return ({ items: rows.map((d) => ({ opId: d.op_id, tx: d.tx_hash, from: d.from_address, asset: d.asset, amount: d.amount, memo: d.memo, wallet: d.address, status: d.status, forwardTx: d.forward_tx, error: d.error, staffNote: d.staff_note, at: d.created_at })) })
  }

  /**
   * Sends an unmatched deposit to the wallet it belongs to. A 'failed' forward may have gone through:
   * check the chain first, then pass confirmFailed to send it again. Setup is checked before the body.
   */
  async forward(opId: string, req: Request) {
    const ctx = this.ctx
    const n = stellarNet(ctx)
    const kp = depositAccount(ctx)
    if (!n || !kp) throw bad('Deposits are not set up on this deployment.')
    const i = parseBody(req, forwardSchema)
    // A failed forward may have gone through, and a resolved one was closed by a person: both need confirmFailed.
    // Closed with money already sent (forward_tx) is never sent again from here.
    const allowed = i.confirmFailed ? ['unmatched', 'failed', 'resolved'] : ['unmatched']
    const { rows } = await ctx.db.query(`update stellar_deposits set status = 'forwarding', address = $2, staff_note = $3, updated_at = now() where op_id = $1 and status = any($4) and forward_tx is null returning *`, [opId, i.wallet, i.note ?? null, allowed])
    const d = rows[0]
    if (!d) throw notFound('No such deposit waiting for a person (a failed or closed one needs confirmFailed).')
    if (d.asset !== 'XLM' && d.asset !== 'USDC') {
      await ctx.db.query(`update stellar_deposits set status = 'unmatched' where op_id = $1`, [d.op_id])
      throw bad('Only XLM and USDC can be forwarded. Send other assets back by hand.')
    }
    try {
      const sent = await paymasterTransfer({ ...n, paymaster: kp }, tokens(n)[d.asset as 'XLM' | 'USDC'].contract, i.wallet, toUnits(d.amount))
      await ctx.db.query(`update stellar_deposits set status = 'forwarded', forward_tx = $2, error = null, updated_at = now() where op_id = $1`, [d.op_id, sent.hash])
      await ctx.db.query(`insert into stellar_events (address, kind, title, detail, tx_hash, status) values ($1, 'deposit', $2, $3, $4, 'confirmed')`, [
        i.wallet,
        `Received ${String(d.amount).replace(/\.?0+$/, '')} ${d.asset}`,
        JSON.stringify({ from: d.from_address, depositTx: d.tx_hash, matchedBy: 'staff', feeMode: 'deposit' }),
        sent.hash,
      ])
      await recordIncoming(ctx, i.wallet, sent.hash, d.asset, kp.publicKey(), String(d.amount))
      return ({ ok: true, tx: sent.hash })
    } catch (e) {
      await ctx.db.query(`update stellar_deposits set status = 'failed', error = $2, updated_at = now() where op_id = $1`, [d.op_id, (e as Error).message.slice(0, 300)])
      throw bad(`The forward failed: ${(e as Error).message.slice(0, 200)}`)
    }
  }

  /** Closes a deposit by hand (sent back to the sender, dust, matched elsewhere), with a note. */
  async resolve(opId: string, i: z.infer<typeof resolveSchema>) {
    const ctx = this.ctx
    const { rowCount } = await ctx.db.query(`update stellar_deposits set status = 'resolved', staff_note = $2, updated_at = now() where op_id = $1 and status in ('unmatched', 'failed')`, [opId, i.note])
    if (!rowCount) throw notFound('No such deposit waiting for a person.')
    return ({ ok: true })
  }

  /** Naira orders: cash-outs and app payouts (cashout), purchases and app collections (onramp). */
  /** Payments across every account, newest first; status=requires_attention is the unresolved queue. */
  async payments(q: z.infer<typeof paymentsQuery>) {
    const args: unknown[] = []
    const conds: string[] = []
    if (q.status) conds.push(`status = $${args.push(q.status)}`)
    if (q.cursor) conds.push(`updated_at < $${args.push(q.cursor)}::timestamptz`)
    const { rows } = await this.ctx.db.query(
      `select id, kind, status, state, flagged_at, address, app_id, asset, amount, fiat_amount, to_network, destination, error, source, source_id, created_at, updated_at::text as updated
         from payment_intents ${conds.length ? `where ${conds.join(' and ')}` : ''} order by updated_at desc limit 100`,
      args,
    )
    return { items: rows, nextCursor: rows.length === 100 ? rows[99].updated : null }
  }
  async payment(id: string) {
    const p = await getPayment(this.ctx, null, id)
    if (!p) throw notFound()
    return { ...p, ledger: p.order.source === 'bridge' || p.order.source === 'bridge_in' || p.order.source === 'move' || p.order.source === 'payout' ? [] : await ledger.trail(this.ctx, p.order.source, p.order.id) }
  }

  ledgerBalances() {
    return ledger.balances(this.ctx)
  }
  ledgerReconcile(q: z.infer<typeof ledgerReconcileQuery>) {
    return ledger.reconcile(this.ctx, { linq: q.linq === '1', days: q.days })
  }
  ledgerTrail(p: z.infer<typeof ledgerTrailParams>) {
    return ledger.trail(this.ctx, p.source, p.id)
  }

  async orders(s: z.infer<typeof ordersQuery>) {
    const ctx = this.ctx
    const table = s.type === 'cashout' ? 'cashout_orders' : 'onramp_orders'
    const where =
      s.filter === 'all'
        ? 'true'
        : s.filter === 'open'
          ? s.type === 'cashout'
            ? `status not in ('success', 'refunded', 'failed', 'expired')`
            : `status not in ('delivered', 'failed', 'expired', 'refunded')`
          : s.type === 'cashout'
            ? `error is not null or status in ('refund_due', 'refunding') or (status in ('deposited', 'processing') and updated_at < now() - interval '1 hour')`
            : `error is not null or (status in ('processing', 'received') and updated_at < now() - interval '1 hour')`
    const { rows } = await ctx.db.query(`select * from ${table} where ${where} order by updated_at desc limit 200`)
    return ({
      items: rows.map((o) => ({
        id: o.id,
        app: o.app_id ?? null,
        wallet: o.address,
        status: o.status,
        providerStatus: o.linq_status ?? null,
        amountNgn: o.amount_ngn,
        amountUsdc: o.amount_usdc,
        bank: s.type === 'cashout' ? `${o.bank_name} ••${o.account_last4}` : o.pay_bank,
        linqOrder: o.linq_order_id,
        refund: s.type === 'cashout' && o.refund_amount ? { amount: o.refund_amount, tx: o.refund_tx } : null,
        delivered: s.type === 'onramp' ? o.delivered_tx : null,
        error: o.error,
        createdAt: o.created_at,
        updatedAt: o.updated_at,
      })),
    })
  }

  async apps() {
    const ctx = this.ctx
    const { rows } = await ctx.db.query(
      `select a.*, d.company,
        (select coalesce(sum(count), 0)::int from dev_usage u where u.app_id = a.id and u.day > (now() at time zone 'utc')::date - 30) as calls30d
       from dev_apps a left join dev_accounts d on d.address = a.owner order by a.created_at desc limit 200`,
    )
    return ({ items: rows.map((a) => ({ id: a.id, name: a.name, company: a.company, owner: a.owner, keyPrefix: a.key_prefix, webhookUrl: a.webhook_url, settlement: a.settlement_address ?? a.owner, calls30d: a.calls30d, revoked: !!a.revoked_at, createdAt: a.created_at })) })
  }

  /** Revokes an app's API key at once (abuse, a leaked key). */
  async revokeApp(id: string) {
    const ctx = this.ctx
    const { rowCount } = await ctx.db.query('update dev_apps set revoked_at = now() where id = $1 and revoked_at is null', [id])
    if (!rowCount) throw notFound('No such active app.')
    return ({ ok: true })
  }
}
