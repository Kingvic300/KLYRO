/** Deletes a Klyro account and its records, once nothing blocks it. The checks are in stellar/close.ts. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import { createHash } from 'node:crypto'
import type { Ctx } from '../configuration/context'
import { ApiError } from '../exception/errors'
import { closeName } from './ids/registry'
import { keepIdentity } from './aml/closed'
import { blockersFor } from './stellar/close'

@Injectable()
export class CloseService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** What still stops this account from being deleted. */
  async getAccountsByAddressClose(wallet: string) {
    const ctx = this.ctx
    return await blockersFor(ctx, wallet)
  }

  async deleteAccountsByAddress(authorizationH: string | undefined, wallet: string) {
    const ctx = this.ctx
    const address = wallet
    const b = await blockersFor(ctx, address)
    if (!b.ok) throw new ApiError(409, 'not_empty', b.why.join(' '))
    const db = await ctx.db.connect()
    try {
      await db.query('begin')
      await keepIdentity(ctx, db, address) // the law asks for five years; sealed and apart
      // Orders not yet paid can't be paid any more.
      await db.query(`update cashout_orders set status = 'expired', updated_at = now() where address = $1 and status = 'awaiting_deposit'`, [address])
      await db.query(`update onramp_orders set status = 'expired', updated_at = now() where address = $1 and status = 'awaiting_payment'`, [address])
      await db.query(`update bridge_orders set status = 'expired', updated_at = now() where address = $1 and status = 'awaiting_deposit'`, [address])
      await closeName(db, address) // the Klyro ID goes, held so nobody can pose as this person
      for (const sql of [
        'delete from stellar_events where address = $1',
        'delete from starknet_events where wallet = $1',
        'delete from starknet_accounts where wallet = $1',
        'delete from stellar_recurring where address = $1',
        'delete from app_account_access where address = $1',
        'delete from automation_rules where address = $1', // holds encrypted session keys
        'delete from payday_plans where address = $1',
        'delete from night_guards where address = $1',
        'delete from night_spend where address = $1',
        'delete from night_held where address = $1',
        'delete from stellar_receipts where address = $1',
        'delete from stellar_deposit_memos where address = $1',
        'delete from stellar_devices where address = $1',
        'delete from stellar_phones where address = $1', // unlinks the phone number
        'delete from stellar_avatars where address = $1',
        'delete from stellar_incoming where address = $1', // the money-in record kept for the monthly summary
        'delete from kyc where address = $1', // frees the NIN for another wallet
        // Forgets who they are to Linq too, unless an app still has them as its verified customer.
        `delete from linq_identities i using linq_customers c where c.address = $1 and i.linq_ref = c.customer_ref
           and not exists (select 1 from connect_naira_customers k where coalesce(k.shared_ref, k.linq_ref) = i.linq_ref and k.verified_at is not null)`,
        'delete from linq_customers where address = $1',
        `delete from merchants where owner = $1 and status <> 'verified'`,
        'delete from dev_accounts where address = $1',
        'delete from stellar_accounts where address = $1',
      ])
        await db.query(sql, [address])
      await db.query('commit')
    } catch (e) {
      await db.query('rollback').catch(() => {})
      throw e
    } finally {
      db.release()
    }
    // End this sign-in at once.
    const tok = /^Bearer (\S+)$/.exec(authorizationH ?? '')?.[1]
    if (tok) await ctx.redis.del(`st:tok:${createHash('sha256').update(tok).digest('hex')}`).catch(() => {})
    ctx.log.info({ address }, 'stellar account deleted')
    return { deleted: true }
  }
}
