/**
 * Money that stopped part way, found within minutes instead of in the next daily summary: a naira purchase not
 * delivered, a send to another chain or a coin coming in that has sat in one state too long, a bridge that finished
 * without naming its delivery, or USDC burned through Circle and not minted. Staff get one email per stuck order.
 */
import type { Ctx } from '../../configuration/context'
import { mails } from '../email/messages'
import { staffEmails } from './digest'

interface Stuck {
  id: string
  what: string
  since: Date
}

export async function findStuck(ctx: Ctx): Promise<Stuck[]> {
  const q = (sql: string) => ctx.db.query<{ id: string; what: string; since: Date }>(sql).then((r) => r.rows)
  const all = await Promise.all([
    q(`select id, 'Naira purchase not delivered (' || status || ')' as what, updated_at as since from onramp_orders
        where dest_asset is not null and status in ('received','processing') and updated_at < now() - interval '30 minutes'
          and (delivered_tx is null or delivered_tx = 'bridging' or error is not null) limit 20`),
    q(`select id, 'Naira paid after the account was deleted: refund it' as what, updated_at as since from onramp_orders where status = 'expired' and error is not null limit 20`),
    q(`select id, 'Send to ' || dest_chain || ' still ' || status as what, updated_at as since from bridge_orders
        where status in ('deposited','processing','incomplete','refunding') and updated_at < now() - interval '30 minutes' and created_at > now() - interval '7 days' limit 20`),
    q(`select id, 'Bridge finished but named no delivery' as what, updated_at as since from bridge_orders
        where status = 'success' and dest_tx is null and updated_at < now() - interval '30 minutes' and created_at > now() - interval '7 days' limit 20`),
    q(`select id, origin_symbol || ' coming in, still ' || status as what, updated_at as since from bridge_in_orders
        where status in ('deposited','processing','received','incomplete','requires_attention') and created_at > now() - interval '7 days'
          and updated_at < now() - (case when origin_chain = 'btc' then interval '3 hours' else interval '30 minutes' end) limit 20`),
    q(`select id, 'USDC to ' || to_chain || coalesce(' to swap to ' || swap_asset || ' (' || swap_state || ')', '') || ', ' || status as what, created_at as since from cctp_transfers
        where (status = 'requires_attention' or (status in ('paid','burned','attested') and created_at < now() - interval '1 hour')) and created_at > now() - interval '7 days' limit 20`),
    q(`select id, 'USDC through Circle, ' || status as what, created_at as since from cctp_burns
        where (status = 'failed' or (status in ('burning','minting') and created_at < now() - interval '3 hours')) and created_at > now() - interval '7 days' limit 20`),
    q(`select id, 'INJ to USDC, still ' || status as what, created_at as since from injective_swaps
        where status <> 'done' and created_at < now() - interval '1 hour' limit 20`),
    q(`select 'giveaway-' || id as id, 'Giveaway share still on its way' as what, at as since from giveaway_claims
        where status = 'sending' and at < now() - interval '30 minutes' limit 20`),
  ])
  return all.flat()
}

/** Every 5 minutes: email staff about orders that became stuck since the last look, each one once. */
export async function stuckTick(ctx: Ctx) {
  if (!ctx.email) return null
  const fresh: Stuck[] = []
  for (const s of await findStuck(ctx)) if (await ctx.redis.set(`stuck:told:${s.id}`, '1', 'EX', 7 * 86_400, 'NX')) fresh.push(s)
  if (!fresh.length) return { told: 0 }
  const adminUrl = ctx.cfg.ADMIN_ORIGINS[0] ?? ctx.cfg.APP_URL
  let sent = 0
  for (const to of await staffEmails(ctx)) {
    try {
      await ctx.email.send({ to, ...mails.stuckForStaff(ctx.cfg.APP_URL, adminUrl, fresh) })
      sent++
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message }, 'stuck alert not sent to one address')
    }
  }
  // Nobody was told: forget them so the next pass tries again.
  if (!sent) for (const s of fresh) await ctx.redis.del(`stuck:told:${s.id}`)
  ctx.log.warn({ stuck: fresh.map((s) => s.id), sent }, 'payments stuck part way')
  return { told: fresh.length }
}
