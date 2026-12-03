/**
 * Klyro Admin: staff routes for running Klyro day to day, under /v1/admin.
 * Lists what needs attention (merchants, tier-3 identity, deposits, naira orders, apps) and the
 * few actions that need a person: forwarding or resolving a deposit, revoking an app.
 */
import { Injectable } from '@nestjs/common'
import type { Request } from 'express'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { parseBody } from '../decorators/params.decorator'
import { bad, notFound, unauthorized } from '../exception/errors'
import { stellarNet, tokens } from './stellar/net'
import { paymasterTransfer } from './stellar/core'
import { stellarAddress, toUnits } from './stellar/actions'
import { depositAccount, recordIncoming } from './stellar/deposits'
import { balances, n0, staffOf } from './admin/admin'

export const staffSchema = z.object({ address: stellarAddress })
export const merchantsQuery = z.object({ status: z.enum(['pending', 'verified', 'rejected']).optional() })
export const kycQuery = z.object({ status: z.enum(['pending', 'approved', 'rejected']).default('pending') })
export const depositsQuery = z.object({ status: z.enum(['unmatched', 'failed', 'forwarded', 'resolved', 'forwarding']).optional() })
const forwardSchema = z.object({ wallet: stellarAddress, confirmFailed: z.boolean().default(false), note: z.string().max(300).optional() })
export const resolveSchema = z.object({ note: z.string().min(3).max(300) })
export const ordersQuery = z.object({ type: z.enum(['cashout', 'onramp']).default('cashout'), filter: z.enum(['attention', 'open', 'all']).default('attention') })

@Injectable()
export class AdminService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** Makes a Klyro wallet staff, once, with the ADMIN_TOKEN. After that the wallet signs in with its passkey. */
  async addStaff(authorization: string | undefined, req: Request) {
    const who = await staffOf(this.ctx, authorization)
    if (who?.by !== 'token') throw unauthorized('Adding staff needs the admin token.')
    const i = parseBody(req, staffSchema)
    await this.ctx.db.query('insert into staff_wallets (address) values ($1) on conflict do nothing', [i.address])
    return { ok: true }
  }

  /** Who is signed in to Admin. */
  async me(authorization: string | undefined) {
    return { staff: true, ...(await staffOf(this.ctx, authorization)) }
  }

  /** Counts, balances and what needs a person. */
  async overview() {
    const ctx = this.ctx
    const q = (sql: string) => ctx.db.query(sql).then(n0, () => 0)
    const n = stellarNet(ctx)
    const dep = depositAccount(ctx)
    const [wallets, wallets7d, developers, apps, devPending, merchantsPending, kycPending, depUnmatched, depFailed, cashoutStuck, cashoutRefundDue, onrampStuck, paymaster, deposit] = await Promise.all([
      q('select count(*)::int as n from stellar_accounts'),
      q(`select count(*)::int as n from stellar_accounts where created_at > now() - interval '7 days'`),
      q('select count(*)::int as n from dev_accounts'),
      q('select count(*)::int as n from dev_apps where revoked_at is null'),
      q(`select count(*)::int as n from dev_access_requests where status = 'pending'`),
      q(`select count(*)::int as n from merchants where status = 'pending'`),
      q(`select count(*)::int as n from kyc where tier3_status = 'pending'`),
      q(`select count(*)::int as n from stellar_deposits where status = 'unmatched'`),
      q(`select count(*)::int as n from stellar_deposits where status = 'failed'`),
      q(`select count(*)::int as n from cashout_orders where (status in ('deposited', 'processing') and updated_at < now() - interval '1 hour') or (error is not null and status not in ('success', 'refunded', 'expired'))`),
      q(`select count(*)::int as n from cashout_orders where status in ('refund_due', 'refunding')`),
      q(`select count(*)::int as n from onramp_orders where (status in ('processing', 'received') and updated_at < now() - interval '1 hour') or (error is not null and status <> 'delivered')`),
      n ? balances(ctx, n.paymaster.publicKey()) : null,
      dep ? balances(ctx, dep.publicKey()) : null,
    ])
    return ({
      network: n?.name ?? null,
      counts: { wallets, wallets7d, developers, apps },
      attention: { devPending, merchantsPending, kycPending, depUnmatched, depFailed, cashoutStuck, cashoutRefundDue, onrampStuck },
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

  async kyc(s: z.infer<typeof kycQuery>) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select address, tier, first_name, last_name, dob, nin_last4, bvn_last4, address_json, id_type, id_last4, tier3_status, tier3_note, updated_at from kyc where tier3_status = $1 order by updated_at desc limit 200', [s.status])
    return ({
      items: rows.map((k) => ({ address: k.address, tier: k.tier, name: [k.first_name, k.last_name].filter(Boolean).join(' '), dob: k.dob, ninLast4: k.nin_last4, bvnLast4: k.bvn_last4, homeAddress: k.address_json, idType: k.id_type, idLast4: k.id_last4, status: k.tier3_status, note: k.tier3_note, updatedAt: k.updated_at })),
    })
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
    const allowed = i.confirmFailed ? ['unmatched', 'failed'] : ['unmatched']
    const { rows } = await ctx.db.query(`update stellar_deposits set status = 'forwarding', address = $2, staff_note = $3, updated_at = now() where op_id = $1 and status = any($4) returning *`, [opId, i.wallet, i.note ?? null, allowed])
    const d = rows[0]
    if (!d) throw notFound('No such deposit waiting for a person (a failed one needs confirmFailed).')
    if (d.asset !== 'XLM' && d.asset !== 'USDC') {
      await ctx.db.query(`update stellar_deposits set status = 'unmatched' where op_id = $1`, [d.op_id])
      throw bad('Only XLM and USDC can be forwarded. Send other assets back by hand.')
    }
    try {
      const sent = await paymasterTransfer({ ...n, paymaster: kp }, tokens(n)[d.asset as 'XLM' | 'USDC'].contract, i.wallet, toUnits(d.amount))
      await ctx.db.query(`update stellar_deposits set status = 'forwarded', forward_tx = $2, error = null, updated_at = now() where op_id = $1`, [d.op_id, sent.hash])
      await recordIncoming(ctx, i.wallet, sent.hash, d.asset, kp.publicKey(), String(d.amount))
      await ctx.db.query(`insert into stellar_events (address, kind, title, detail, tx_hash, status) values ($1, 'deposit', $2, $3, $4, 'confirmed')`, [
        i.wallet,
        `Received ${String(d.amount).replace(/\.?0+$/, '')} ${d.asset}`,
        JSON.stringify({ from: d.from_address, depositTx: d.tx_hash, matchedBy: 'staff', feeMode: 'deposit' }),
        sent.hash,
      ])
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
