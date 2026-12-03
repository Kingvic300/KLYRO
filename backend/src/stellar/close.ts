/**
 * Deleting a Klyro account. The wallet first sends everything it holds to an address the owner
 * picks (a normal, reviewed transfer); this route then refuses while money is still in the wallet
 * or in flight, and erases what Klyro keeps about the account. Records of completed naira, bill
 * and bridge orders stay, because the law requires payment records to be kept.
 * The wallet contract itself lives on the blockchain and cannot be removed.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { createHash } from 'node:crypto'
import type { Ctx } from '../context'
import { ApiError } from '../lib/errors'
import { stellarNet } from './net'
import { readAccount } from './state'
import { fromUnits } from './actions'

/** Anything under this is dust: it can't be worth sending and doesn't block deletion. */
const DUST = 0.0001

export async function blockersFor(ctx: Ctx, address: string) {
  const n = stellarNet(ctx)
  const why: string[] = []
  const left: Record<string, string> = {}
  if (n) {
    const s = await readAccount(n, address)
    for (const [k, v] of Object.entries(s.balances)) {
      const amt = fromUnits(v)
      if (Number(amt) > DUST) left[k] = amt
    }
    if (Object.keys(left).length) why.push(`Your wallet still holds ${Object.entries(left).map(([k, v]) => `${v} ${k}`).join(' and ')}. Send it to another address first.`)
  }
  const q = async (sql: string) => Number((await ctx.db.query(sql, [address])).rows[0]?.n ?? 0)
  const inFlight =
    (await q(`select count(*)::int as n from cashout_orders where address = $1 and status in ('deposited', 'processing', 'refund_due', 'refunding')`)) +
    (await q(`select count(*)::int as n from onramp_orders where address = $1 and status in ('processing', 'received', 'refunding')`)) +
    (await q(`select count(*)::int as n from bill_orders where address = $1 and status = 'paid'`)) +
    (await q(`select count(*)::int as n from bridge_orders where address = $1 and status in ('deposited', 'processing', 'refunding')`))
  if (inFlight) why.push(`${inFlight} order${inFlight === 1 ? ' is' : 's are'} still moving money (cash-out, naira purchase, bill or bridge). Wait for ${inFlight === 1 ? 'it' : 'them'} to finish.`)
  const apps = await q(`select count(*)::int as n from dev_apps where owner = $1 and revoked_at is null`)
  if (apps) why.push(`You own ${apps} Klyro Connect app${apps === 1 ? '' : 's'}. Delete ${apps === 1 ? 'it' : 'them'} in the developer console first.`)
  return { ok: why.length === 0, why, left }
}

export function closeRoutes(ctx: Ctx, requireStellar: MiddlewareHandler) {
  const r = new Router<{ Variables: { stellarAddress: string } }>()

  /** What still stops this account from being deleted. */
  r.get('/accounts/:address/close', requireStellar, async (c) => c.json(await blockersFor(ctx, c.get('stellarAddress'))))

  r.delete('/accounts/:address', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const b = await blockersFor(ctx, address)
    if (!b.ok) throw new ApiError(409, 'not_empty', b.why.join(' '))
    const db = await ctx.db.connect()
    try {
      await db.query('begin')
      // Orders not yet paid can't be paid any more.
      await db.query(`update cashout_orders set status = 'expired', updated_at = now() where address = $1 and status = 'awaiting_deposit'`, [address])
      await db.query(`update onramp_orders set status = 'expired', updated_at = now() where address = $1 and status = 'awaiting_payment'`, [address])
      await db.query(`update bridge_orders set status = 'expired', updated_at = now() where address = $1 and status = 'awaiting_deposit'`, [address])
      for (const sql of [
        'delete from stellar_events where address = $1',
        'delete from stellar_recurring where address = $1',
        'delete from stellar_deposit_memos where address = $1',
        'delete from stellar_devices where address = $1',
        'delete from stellar_usernames where address = $1', // frees the username
        'delete from stellar_phones where address = $1', // unlinks the phone number
        'delete from stellar_incoming where address = $1', // the money-in record kept for the monthly summary
        'delete from kyc where address = $1', // frees the NIN and BVN for another wallet
        'delete from linq_customers where address = $1',
        `delete from merchants where owner = $1 and status <> 'verified'`,
        'delete from dev_accounts where address = $1',
        'delete from staff_wallets where address = $1',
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
    const tok = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1]
    if (tok) await ctx.redis.del(`st:tok:${createHash('sha256').update(tok).digest('hex')}`).catch(() => {})
    ctx.log.info({ address }, 'stellar account deleted')
    return c.json({ deleted: true })
  })
  return r
}
