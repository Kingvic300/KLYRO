/**
 * The identity record kept for five years after an account closes (Money Laundering Act 2022, s.8). Sealed, apart from
 * everything the app uses, opened only by compliance staff with a reason, and erased when the time is up.
 */
import type { Ctx } from '../../configuration/context'
import type { Tx } from '../../data/db'
import { randomToken } from '../../utils/encoding'
import { encryptSecret } from '../stellar/secrets'

export const KEEP_YEARS = 5

/** Called inside the transaction that deletes an account, before anything goes. Someone who never used naira has no record to keep. */
export async function keepIdentity(ctx: Ctx, db: Tx, address: string) {
  const one = async (sql: string) => (await db.query(sql, [address])).rows[0] ?? null
  const customer = await one('select customer_ref, first_name, last_name, email, phone, verified_at, created_at, bank_name, account_last4, bank_account_name, name_match, flagged_at from linq_customers where address = $1')
  const nin = await one('select first_name, last_name, nin_hash, nin_last4, nin_at from kyc where address = $1')
  const used = await one(
    `select 1 where exists (select 1 from cashout_orders where address = $1 and app_id is null and status not in ('expired', 'awaiting_deposit'))
        or exists (select 1 from onramp_orders where address = $1 and app_id is null and status not in ('expired', 'awaiting_payment'))`,
  )
  if (!customer && !nin && !used) return false
  const account = await one('select created_at from stellar_accounts where address = $1')
  const contact = await one('select email from stellar_emails where address = $1')
  await db.query(`insert into closed_accounts (id, address, record, delete_after) values ($1, $2, $3, now() + make_interval(years => $4))`, [
    `cls_${randomToken(8)}`,
    address,
    encryptSecret(ctx, JSON.stringify({ customer, nin, contact, openedAt: account?.created_at ?? null })),
    KEEP_YEARS,
  ])
  return true
}

/** Erases records whose five years are over, unless an alert about that account is still being worked on. */
export async function eraseOldRecords(ctx: Ctx) {
  const { rowCount } = await ctx.db.query(
    `delete from closed_accounts c where delete_after < now() and not exists (select 1 from aml_alerts a where a.address = c.address and a.status in ('open', 'review'))`,
  )
  if (rowCount) ctx.log.info({ n: rowCount }, 'closed account records erased')
  return rowCount ?? 0
}
