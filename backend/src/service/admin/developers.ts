/** Each developer with everything about them: account, apps, usage, failed calls, balance, top-ups. No key hashes or webhook secrets. */
import type { Ctx } from '../../configuration/context'

/** Klyro's fees on what each app did, refunds taken off: the books for naira, bills and cross-chain, the request itself for payments. */
const EARNED = `
  with o as (
    select 'cashout' as source, id::text as id, coalesce(app_id, via_app_id) as app_id from cashout_orders where coalesce(app_id, via_app_id) is not null
    union all select 'bridge_in', bridge_in_id::text, app_id from cashout_orders where app_id is not null and bridge_in_id is not null
    union all select 'onramp', id::text, app_id from onramp_orders where app_id is not null
    union all select 'bill', id::text, app_id from bill_orders where app_id is not null
    union all select 'bridge_in', bridge_in_id::text, app_id from app_swaps where bridge_in_id is not null
    union all select 'bridge', id::text, via_app_id from bridge_orders where via_app_id is not null
  ), f as (
    select o.app_id, p.currency as asset, p.amount as kept, j.created_at as at
      from o join ledger_journals j on j.source = o.source and j.source_id = o.id join ledger_postings p on p.journal_id = j.id and p.account = 'klyro:fees'
    union all select app_id, asset, klyro_fee::numeric, paid_at from payment_requests where app_id is not null and status = 'paid' and klyro_fee ~ '^[0-9]+([.][0-9]+)?$'
  )
  select app_id, asset, trim_scale(sum(kept))::text as total, trim_scale(coalesce(sum(kept) filter (where at > now() - interval '30 days'), 0))::text as recent
    from f group by app_id, asset having sum(kept) <> 0 order by asset`

export async function developers(ctx: Ctx) {
  const q = async (sql: string) => (await ctx.db.query(sql)).rows as Record<string, any>[]
  const [owners, apps, usage, topups, failures, calls, wallets, earned, unchosen] = await Promise.all([
    q(`select o.owner, a.company, a.approved_at, r.name as contact, r.email, r.website, r.use_case, b.usd::text as balance_usd, b.topup_memo
         from (select address as owner from dev_accounts union select owner from dev_apps) o
         left join dev_accounts a on a.address = o.owner
         left join dev_access_requests r on r.id = a.request_id
         left join dev_balances b on b.owner = o.owner
        order by a.approved_at desc nulls last limit 200`),
    q(`select id, owner, name, origins, key_prefix, read_key_prefix, settlement_address, fee_paid_by, webhook_url, created_at, revoked_at, settle_required from dev_apps order by created_at desc`),
    q(`select app_id, metric, sum(count)::int as count, sum(amount)::text as amount from dev_usage where day > current_date - 30 group by app_id, metric order by metric`),
    q(`select owner, usd::text as usd, tx_hash, created_at from dev_topups order by created_at desc limit 500`),
    // Grouped by what went wrong, so one mistake in a loop is one line.
    q(`select meta->>'app' as app_id, method, regexp_replace(path, '/[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]{11,}', '/:id', 'g') as path, status, meta->>'code' as code, (array_agg(meta->>'reason' order by id desc))[1] as reason, count(*)::int as count, max(at) as last_at
         from server_logs where at > now() - interval '7 days' and status >= 400 and meta->>'app' is not null
        group by 1, 2, 3, 4, 5 order by max(at) desc limit 1000`),
    q(`select app_id, to_char(day, 'YYYY-MM-DD') as day, sum(count)::int as n from dev_usage where metric = 'call' and day > current_date - 30 group by app_id, day order by day`),
    q(`select app_id, count(*)::int as n, count(*) filter (where created_at > now() - interval '30 days')::int as recent from stellar_accounts where app_id is not null group by app_id`),
    q(EARNED),
    // Naira orders that did not say who gets the USDC, so the app's own account did.
    q(`select app_id, count(*)::int as n from onramp_orders where app_id is not null and settle_choice is null and created_at > now() - interval '30 days' group by app_id`),
  ])
  return {
    items: owners.map((o) => ({
      ...o,
      apps: apps.filter((a) => a.owner === o.owner).map((a) => ({ ...a, unchosen: unchosen.find((u) => u.app_id === a.id)?.n ?? 0, wallets: wallets.find((w) => w.app_id === a.id)?.n ?? 0, wallets30: wallets.find((w) => w.app_id === a.id)?.recent ?? 0, calls: calls.filter((c) => c.app_id === a.id).map(({ day, n }) => ({ day, n })), usage: usage.filter((u) => u.app_id === a.id), earned: earned.filter((e) => e.app_id === a.id).map(({ asset, total, recent }) => ({ asset, total, recent })), failures: failures.filter((f) => f.app_id === a.id).slice(0, 10) })),
      topups: topups.filter((t) => t.owner === o.owner).slice(0, 5),
    })),
  }
}
