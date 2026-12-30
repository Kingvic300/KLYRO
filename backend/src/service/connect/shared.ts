/**
 * Reading an account its owner shared with an app (the popup's `share` step): its balance and its payments. Only amounts, addresses,
 * times and transactions, all of which are public on Stellar: never names, notes, bills, banks or limits. The owner can take it
 * back in Security, and the app is refused from then on.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError, notFound, unavailable } from '../../exception/errors'
import { fromUnits, toUnits } from '../stellar/actions'
import { scanIncoming } from '../stellar/incoming'
import { findKlyroWallet } from '../stellar/klyro-payouts'
import { stellarNet } from '../stellar/net'
import { balancesOf } from '../stellar/state'
import type { DevApp } from './connect'

/** `networks`: every network, not only Stellar. Agreeing to less later doesn't take it back: that is `unshare`. */
export async function share(ctx: Ctx, address: string, appId: string, networks = false) {
  const { rowCount } = await ctx.db.query('insert into app_account_access (app_id, address, networks) select id, $2, $3 from dev_apps where id = $1 and revoked_at is null on conflict (app_id, address) do update set networks = app_account_access.networks or excluded.networks', [appId, address, networks])
  if (!rowCount) throw notFound('No such app.')
  return { ok: true }
}

export async function unshare(ctx: Ctx, address: string, appId: string) {
  await ctx.db.query('delete from app_account_access where app_id = $1 and address = $2', [appId, address])
  return { ok: true }
}

export async function sharedWith(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query('select a.app_id, d.name, a.networks, a.created_at from app_account_access a join dev_apps d on d.id = a.app_id where a.address = $1 and d.revoked_at is null order by a.created_at desc', [address])
  return { items: rows.map((r) => ({ appId: r.app_id as string, name: r.name as string, networks: r.networks as boolean, since: new Date(r.created_at).toISOString() })) }
}

/** The account, by address or Klyro ID, if its owner shared it with this app. */
export async function sharedAccount(ctx: Ctx, app: DevApp, who: string) {
  const n = stellarNet(ctx)
  if (!n) throw unavailable('Stellar is not enabled on this deployment.')
  const w = await findKlyroWallet(ctx, n.name, who.trim())
  const given = w && (await ctx.db.query<{ networks: boolean }>('select networks from app_account_access where app_id = $1 and address = $2', [app.id, w.address])).rows[0]
  if (!w || !given)
    throw new ApiError(403, 'not_shared', 'This account has not been shared with your app. Ask its owner with shareAccount() in the Klyro popup.')
  return { n, address: w.address, networks: given.networks }
}

export async function sharedBalance(ctx: Ctx, app: DevApp, who: string) {
  const { n, address } = await sharedAccount(ctx, app, who)
  const b = await balancesOf(n, address)
  return { address, balances: { USDC: fromUnits(BigInt(b.USDC ?? '0')), XLM: fromUnits(BigInt(b.XLM ?? '0')) } }
}

export interface HistoryItem {
  hash: string
  direction: 'in' | 'out'
  asset: string
  amount: string
  counterparty: string | null
  at: string
}

/** Money in and out, newest first. `before` is the `at` of the last item already seen. */
export async function sharedHistory(ctx: Ctx, app: DevApp, who: string, q: { before?: string; limit: number }) {
  const { n, address } = await sharedAccount(ctx, app, who)
  await scanIncoming(ctx, n, address).catch((e: Error) => ctx.log.warn({ err: e.message }, 'incoming scan failed; showing what is saved'))
  const before = q.before ?? new Date(Date.now() + 60_000).toISOString()
  const { rows } = await ctx.db.query(
    `select * from (
       select e.tx_hash as hash, e.at, x->>'asset' as asset, x->>'delta' as delta, x->>'counterparty' as counterparty
         from stellar_events e cross join lateral jsonb_array_elements(e.detail->'effects') x
        where e.address = $1 and e.kind in ('transfer', 'swap') and e.status = 'confirmed' and e.tx_hash is not null and jsonb_typeof(e.detail->'effects') = 'array' and e.at < $2
       union all
       select i.tx, i.at, i.asset, i.amount, i.from_address from stellar_incoming i
        where i.address = $1 and i.at < $2 and not exists (select 1 from stellar_events s where s.address = i.address and s.kind = 'swap' and s.tx_hash = i.tx)
     ) h order by at desc, hash limit $3`,
    [address, before, q.limit + 1],
  )
  const page = rows.slice(0, q.limit)
  const items: HistoryItem[] = page.map((r) => {
    const out = String(r.delta).startsWith('-')
    return { hash: r.hash, direction: out ? 'out' : 'in', asset: r.asset, amount: fromUnits(toUnits(String(r.delta).replace(/^[-+]/, ''))), counterparty: r.counterparty ?? null, at: new Date(r.at).toISOString() }
  })
  return { address, items, before: rows.length > q.limit ? items[items.length - 1].at : null }
}
