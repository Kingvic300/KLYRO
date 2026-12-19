/**
 * The daily summary for staff: how many transactions ran in the last 24 hours, and a warning when the
 * Stellar rent or the fee account needs attention. Sent once a day, after DIGEST_HOUR_UTC, by whichever
 * server gets there first (Redis decides), to every staff address.
 */
import type { Ctx } from '../../configuration/context'
import { mails, type Digest } from '../email/messages'
import { lastUpkeep } from '../stellar/upkeep'
import { lastEvmWatch } from './evm-watch'
import { migrationStatus } from '../../data/expected-migrations'

const RENT_WARN_DAYS = 14

export async function digestData(ctx: Ctx, day: string): Promise<Digest> {
  const { rows } = await ctx.db.query<{ chain: string; status: string; n: number }>(`select chain, status, count(*)::int as n from all_events where at > now() - interval '24 hours' group by 1, 2`)
  const by = (s: string) => rows.filter((r) => r.status === s).reduce((a, r) => a + r.n, 0)
  const chains = new Map<string, number>()
  for (const r of rows) chains.set(r.chain, (chains.get(r.chain) ?? 0) + r.n)
  const up = await lastUpkeep(ctx)
  const warnings: string[] = []
  for (const r of up?.rent ?? []) if (r.daysLeft === null || r.daysLeft < RENT_WARN_DAYS) warnings.push(`Stellar rent for ${r.name} runs out in ${r.daysLeft ?? 'an unknown number of'} days.`)
  if (up?.paymaster.lowXlm) warnings.push(`The Stellar fee account is low on XLM (${up.paymaster.xlm}). Fund ${up.paymaster.address}.`)
  if (up?.paymaster.lowUsdc) warnings.push(`The Stellar fee account is low on USDC (${up.paymaster.usdc}).`)
  for (const n of (await lastEvmWatch(ctx))?.networks ?? []) warnings.push(...n.alerts)
  const mig = await migrationStatus(ctx.db)
  if (mig?.missing.length) warnings.push(`The database is behind this release: ${mig.missing.length} migration${mig.missing.length > 1 ? 's' : ''} not applied (${mig.missing.join(', ')}). Features that need them will fail.`)
  // Money that stopped part way: a token purchase whose naira arrived but that has not been delivered, or that recorded an error.
  const stuck = await ctx.db.query<{ id: string }>(
    `select id from onramp_orders where dest_asset is not null and status in ('received','processing') and updated_at < now() - interval '30 minutes' and (delivered_tx is null or delivered_tx = 'bridging' or error is not null) order by updated_at limit 10`,
  )
  if (stuck.rows.length) warnings.push(`${stuck.rows.length} token purchase${stuck.rows.length > 1 ? 's' : ''} stopped part way and need a person (${stuck.rows.map((r) => r.id).join(', ')}). Check Admin, Orders.`)
  // USDC burned on an EVM network for Stellar that has not been minted: failed, or still waiting after 3 hours.
  const burns = await ctx.db.query<{ id: string }>(`select id from cctp_burns where status = 'failed' or (status in ('burning','minting') and created_at < now() - interval '3 hours' and created_at > now() - interval '7 days') order by created_at limit 10`)
  if (burns.rows.length) warnings.push(`${burns.rows.length} USDC transfer${burns.rows.length > 1 ? 's' : ''} sent to Stellar through Circle ${burns.rows.length > 1 ? 'are' : 'is'} not finished and may need a person (${burns.rows.map((r) => r.id).join(', ')}). The USDC was burned and is safe with Circle.`)
  return {
    day,
    adminUrl: ctx.cfg.ADMIN_ORIGINS[0] ?? ctx.cfg.APP_URL,
    total: rows.reduce((a, r) => a + r.n, 0),
    confirmed: by('confirmed'),
    failed: by('failed'),
    pending: by('pending'),
    byChain: [...chains].map(([chain, n]) => ({ chain, n })).sort((a, b) => b.n - a.n),
    warnings,
    rent: (up?.rent ?? []).map((r) => ({ name: r.name, daysLeft: r.daysLeft })),
    paymaster: up ? { xlm: up.paymaster.xlm, usdc: up.paymaster.usdc } : null,
  }
}

/** Everyone who can sign in to Admin. */
export async function staffEmails(ctx: Ctx) {
  const { rows } = await ctx.db.query<{ email: string }>('select email from staff_emails')
  return [...new Set([...ctx.cfg.STAFF_EMAILS, ...rows.map((r) => r.email)].map((e) => e.trim().toLowerCase()).filter(Boolean))]
}

export async function digestTick(ctx: Ctx) {
  if (!ctx.email) return null
  const now = new Date()
  if (now.getUTCHours() < ctx.cfg.DIGEST_HOUR_UTC) return null
  const day = now.toISOString().slice(0, 10)
  const key = `digest:sent:${day}`
  if (!(await ctx.redis.set(key, '1', 'EX', 2 * 86_400, 'NX'))) return null
  const d = await digestData(ctx, day)
  let sent = 0
  for (const to of await staffEmails(ctx)) {
    try {
      await ctx.email.send({ to, ...mails.dailyDigest(ctx.cfg.APP_URL, d) })
      sent++
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message }, 'daily summary not sent to one address')
    }
  }
  // Nobody got it: let the next pass try again.
  if (!sent) await ctx.redis.del(key)
  else ctx.log.info({ day, total: d.total, sent }, 'daily summary sent')
  return { sent }
}
