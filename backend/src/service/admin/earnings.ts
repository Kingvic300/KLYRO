/**
 * What Klyro has made: every fee it kept, one row each, by day and by where it came from. The ledger books the fees on
 * naira, cash-outs, bills and cross-chain moves (a refund books them back); swaps, payments to apps and merchants,
 * Klyro IDs and INJ swaps are read from their own records. Assets are never added together. Network fees people pay
 * are not here: they cover what the networks charge.
 */
import type { Ctx } from '../../configuration/context'

const NUM = `'^[0-9]+(\\.[0-9]+)?$'`
const EARNED = `
  select j.created_at as at, j.source as source, p.currency as asset, p.amount as amount, j.tx_hash as tx
    from ledger_postings p join ledger_journals j on j.id = p.journal_id
   where p.account = 'klyro:fees'
  union all
  select at, 'swap', detail->'action'->>'from', (detail->>'swapFee')::numeric, tx_hash
    from stellar_events
   where kind = 'swap' and status = 'confirmed' and detail->>'swapFee' ~ ${NUM}
  union all
  select paid_at, 'payment', asset, klyro_fee::numeric, paid_tx
    from payment_requests where status = 'paid' and paid_at is not null and klyro_fee ~ ${NUM}
  union all
  select o.updated_at, 'klyro_id', 'USDC', o.price_usdc::numeric, r.paid_tx
    from username_orders o left join payment_requests r on r.id = o.request_id
   where o.status = 'granted' and o.price_usdc ~ ${NUM}
  union all
  select updated_at, 'inj_swap', 'USDC', fee_units::numeric / 1000000, null
    from injective_swaps where status = 'done' and fee_tx is not null and fee_units ~ '^[0-9]+$'`

export interface Earnings {
  days: number
  totals: { asset: string; all: string; period: string }[]
  sources: { source: string; asset: string; total: string; n: number }[]
  series: { day: string; usdc: string; xlm: string }[]
  history: { at: string; source: string; asset: string; amount: string; tx: string | null }[]
}

export async function earnings(ctx: Ctx, days: number): Promise<Earnings> {
  const d = Math.min(Math.max(Math.trunc(days) || 30, 1), 365)
  const since = `date_trunc('day', now()) - make_interval(days => $1 - 1)`
  const q = async (sql: string) => (await ctx.db.query(`with e as (select * from (${EARNED}) x where amount <> 0) ${sql}`, [d])).rows
  const [totals, sources, series, history] = await Promise.all([
    q(`select asset, trim_scale(sum(amount))::text as "all", trim_scale(coalesce(sum(amount) filter (where at >= ${since}), 0))::text as period from e group by 1 order by asset`),
    q(`select source, asset, trim_scale(sum(amount))::text as total, count(*) filter (where amount > 0)::int as n from e where at >= ${since} group by 1, 2 order by asset, sum(amount) desc`),
    q(`select to_char(g, 'YYYY-MM-DD') as day,
              trim_scale(coalesce(sum(amount) filter (where asset = 'USDC'), 0))::text as usdc,
              trim_scale(coalesce(sum(amount) filter (where asset = 'XLM'), 0))::text as xlm
         from generate_series(${since}, now(), interval '1 day') g left join e on e.at >= g and e.at < g + interval '1 day' group by g order by g`),
    q(`select at, source, asset, trim_scale(amount)::text as amount, tx from e where at >= ${since} order by at desc limit 200`),
  ])
  return { days: d, totals, sources, series, history } as Earnings
}
