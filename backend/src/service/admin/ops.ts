/** Admin overview numbers, health and search. Everything here is read from recorded rows or checked live. */
import type { Ctx } from '../../configuration/context'
import { networkReadiness } from '../health.service'
import { server } from '../stellar/core'
import { stellarNet } from '../stellar/net'
import { browse, type ResourceKey } from './browse'

const TX_KINDS = ['transfer', 'bill', 'cashout', 'bridge', 'deposit']

/** The period against the one before it. Volume is per asset: assets are never added together. */
export async function metrics(ctx: Ctx, days: number, kind: string, from?: string, to?: string) {
  // A custom range is its own length, ending on its last day.
  const span = from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 : days
  const d = Math.min(Math.max(span || 1, 1), 180)
  const last = from && to && Date.parse(to) < Date.now() ? to : new Date().toISOString().slice(0, 10)
  const kinds = TX_KINDS.includes(kind) ? [kind] : TX_KINDS
  const rows = async (sql: string, args: unknown[] = [d, last]) => (await ctx.db.query(sql, args)).rows
  const period = `case when %t >= $2::date + 1 - make_interval(days => $1) then 'now' else 'before' end`
  const within = `%t >= $2::date + 1 - make_interval(days => $1 * 2) and %t < $2::date + 1`
  const p = (t: string) => period.replace('%t', t)
  const w = (t: string) => within.replaceAll('%t', t)
  const [series, totals, volume, naira, fees] = await Promise.all([
    rows(
      `select to_char(s.g, 'YYYY-MM-DD') as day,
              count(e.id) filter (where e.status = 'confirmed' and e.at::date = s.g::date)::int as ok,
              count(e.id) filter (where e.status = 'failed' and e.at::date = s.g::date)::int as failed,
              count(e.id) filter (where e.status = 'confirmed' and e.at::date <> s.g::date)::int as ok_before,
              count(e.id) filter (where e.status = 'failed' and e.at::date <> s.g::date)::int as failed_before
         from generate_series($2::date - ($1::int - 1), $2::date, interval '1 day') s(g)
         left join stellar_events e on e.at::date in (s.g::date, s.g::date - $1::int) and e.kind = any($3)
        group by s.g order by s.g`,
      [d, last, kinds],
    ),
    rows(
      `select ${p('at')} as p, count(*) filter (where status = 'confirmed')::int as ok, count(*) filter (where status = 'failed')::int as failed,
              count(distinct address)::int as active
         from stellar_events where ${w('at')} and kind = any($3) group by 1`,
      [d, last, kinds],
    ),
    rows(
      `select detail->'action'->>'asset' as asset, ${p('at')} as p, sum((detail->'action'->>'amount')::numeric)::text as total
         from stellar_events
        where ${w('at')} and kind = 'transfer' and status = 'confirmed' and detail->'action'->>'amount' ~ '^[0-9]+(\\.[0-9]+)?$' and detail->'action'->>'asset' is not null
        group by 1, 2`,
    ),
    rows(
      `select 'bought' as k, ${p('created_at')} as p, coalesce(sum(amount_ngn::numeric), 0)::text as total from onramp_orders where ${w('created_at')} and status = 'delivered' group by 2
       union all
       select 'cashed', ${p('created_at')}, coalesce(sum(amount_ngn::numeric), 0)::text from cashout_orders where ${w('created_at')} and status = 'success' group by 2`,
    ),
    rows(
      `select p, sum(fee)::text as total from (
         select ${p('created_at')} as p, fee_usdc::numeric as fee from cashout_orders where ${w('created_at')} and status = 'success' and fee_usdc ~ '^[0-9.]+$'
         union all
         select ${p('created_at')}, klyro_fee::numeric from payment_requests where ${w('created_at')} and status = 'paid' and klyro_fee ~ '^[0-9.]+$'
       ) f group by p`,
    ),
  ])
  return { days: d, series, totals, volume, naira, fees }
}

type State = 'operational' | 'degraded' | 'down'
interface Check {
  name: string
  state: State
  detail: string
}

export async function health(ctx: Ctx) {
  const timed = async (name: string, f: () => Promise<unknown>): Promise<Check> => {
    const t = Date.now()
    try {
      await f()
      const ms = Date.now() - t
      return { name, state: ms > 3000 ? 'degraded' : 'operational', detail: `${ms} ms` }
    } catch (e) {
      return { name, state: 'down', detail: (e as Error).message.slice(0, 200) }
    }
  }
  /** A provider is judged by what went wrong with its orders in the last day. */
  const errors = async (name: string, sql: string): Promise<Check> => {
    const r = (await ctx.db.query(sql)).rows[0] as { n: number; last: string | null }
    return { name, state: r.n ? 'degraded' : 'operational', detail: r.n ? `${r.n} failed in 24h. Latest: ${String(r.last).slice(0, 160)}` : 'No errors recorded in 24h' }
  }
  const from = (table: string, where: string, col: string) => `select count(*)::int as n, (array_agg(${col} order by created_at desc))[1] as last from ${table} where created_at > now() - interval '24 hours' and ${where}`
  const n = stellarNet(ctx)
  const checks = await Promise.all([
    timed('Database', () => ctx.db.query('select 1')),
    timed('Redis', () => ctx.redis.ping()),
    ...(n
      ? [
          timed('Stellar RPC', () => server(n).getLatestLedger()),
          timed('Stellar Horizon', async () => {
            const r = await ctx.fetch(n.name === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org', { signal: AbortSignal.timeout(10_000) })
            if (!r.ok) throw new Error(`HTTP ${r.status}`)
          }),
        ]
      : []),
    errors('Naira purchases', from('onramp_orders', `error is not null and status <> 'delivered'`, 'error')),
    errors('Cash-outs', from('cashout_orders', `error is not null and status not in ('success', 'refunded', 'expired')`, 'error')),
    errors('Webhook delivery', from('webhook_deliveries', `status = 'dead'`, 'last_error')),
  ])
  const solana = await networkReadiness(ctx).catch(() => ({}))
  for (const [name, s] of Object.entries(solana)) checks.push({ name: `Solana ${name}`, state: !s.rpc ? 'down' : s.relay ? 'operational' : 'degraded', detail: !s.rpc ? 'RPC unreachable' : s.relay ? 'Relay ready' : 'Relay not ready: check program and paymaster balance' })
  return { checkedAt: new Date().toISOString(), checks }
}

const SEARCHED: ResourceKey[] = ['users', 'events', 'payments', 'deposits', 'cashout', 'onramp', 'disputes', 'merchants', 'apps']

/** The same search each table uses, over the things staff look for. */
export async function search(ctx: Ctx, q: string) {
  const term = q.trim()
  if (term.length < 3) return { groups: [] }
  const groups = await Promise.all(
    SEARCHED.map(async (key) => ({ key, items: (await browse(ctx, key, { q: term, limit: 4 }).catch(() => ({ items: [] }))).items as Record<string, unknown>[] })),
  )
  return { groups: groups.filter((g) => g.items.length) }
}
