/**
 * Deleting a Klyro account. The wallet first sends everything it holds to an address the owner
 * picks (a normal, reviewed transfer); this route then refuses while money is still in the wallet
 * or in flight, and erases what Klyro keeps about the account. Records of completed naira, bill
 * and bridge orders stay, because the law requires payment records to be kept.
 * The wallet contract itself lives on the blockchain and cannot be removed.
 */
import type { Ctx } from '../../configuration/context'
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

