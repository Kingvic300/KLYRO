/** Looks over naira orders for patterns the money laundering law asks about, and opens alerts. It reads orders and never stops or moves one. */
import type { Ctx } from '../../configuration/context'
import { mails } from '../email/messages'
import { listStates, refreshLists } from './lists'
import { openAlert, rescreen } from './screen'

/** Who an order belongs to: an app's customer, an app that named none, or a wallet. */
const WHO = `address, app_id, app_customer_ref`
const OUT = `status in ('deposited', 'processing', 'success')`
const IN = `status in ('received', 'processing', 'delivered')`
const ngn = (n: unknown) => `₦${Math.round(Number(n)).toLocaleString('en-US')}`

export async function monitorTick(ctx: Ctx) {
  if (!ctx.cfg.SANCTIONS_SCREENING) return null
  const q = async (sql: string, args: unknown[]) => (await ctx.db.query(sql, args)).rows as Record<string, any>[]
  const day = new Date().toISOString().slice(0, 10)
  const week = Math.floor(Date.now() / (7 * 86_400_000))
  const both = (since: string) => `(
    select 'out' as side, id, ${WHO}, amount_ngn::numeric as ngn, amount_usdc::numeric as usdc, created_at from cashout_orders where ${OUT} and created_at > now() - interval '${since}'
    union all select 'in', id, ${WHO}, amount_ngn::numeric, amount_usdc::numeric, created_at from onramp_orders where ${IN} and created_at > now() - interval '${since}') o`
  const open = (kind: string, period: string | number, r: Record<string, any>, summary: string, detail: Record<string, unknown>) => {
    // An app's own orders all carry its settlement address, so the address names a person only without an app.
    const who = r.app_id ? `${r.app_id}:${r.app_customer_ref ?? ''}` : r.address
    return openAlert(ctx, { kind, address: r.app_id ? null : r.address, appId: r.app_id, customerRef: r.app_customer_ref, summary, detail, dedupe: `${kind}|${who}|${period}` })
  }
  const by = `group by (case when app_id is null then address end), app_id, app_customer_ref`
  const pick = `(case when app_id is null then address end) as address, app_id, app_customer_ref`

  for (const r of await q(`select ${pick}, sum(ngn) as total, count(*)::int as n from ${both('24 hours')} ${by} having sum(ngn) >= $1`, [ctx.cfg.AML_DAY_NGN]))
    await open('large_total', day, r, `${ngn(r.total)} in and out within 24 hours`, { totalNgn: String(r.total), orders: r.n })

  for (const r of await q(
    `select ${pick}, side, sum(ngn) as total, count(*)::int as n from ${both('24 hours')} where ngn >= (case when side = 'out' then $1 else $2 end)::numeric * 0.8 ${by}, side having count(*) >= 3`,
    [ctx.cfg.LINQ_MAX_NGN, ctx.cfg.LINQ_ONRAMP_MAX_NGN],
  ))
    await open('split', `${day}:${r.side}`, r, `${r.n} ${r.side === 'out' ? 'cash-outs' : 'purchases'} just under the limit within 24 hours`, { side: r.side, totalNgn: String(r.total), orders: r.n })

  for (const r of await q(
    `select ${pick}, sum(ngn) filter (where side = 'in') as came, sum(ngn) filter (where side = 'out') as went from ${both('24 hours')} ${by}
      having sum(ngn) filter (where side = 'in') >= 1000000 and sum(ngn) filter (where side = 'out') >= 0.7 * sum(ngn) filter (where side = 'in')`,
    [],
  ))
    await open('in_and_out', day, r, `${ngn(r.came)} bought and ${ngn(r.went)} cashed out within 24 hours`, { boughtNgn: String(r.came), cashedOutNgn: String(r.went) })

  // Linked payments worth $1,000 or more need the person's identity (Money Laundering Act 2022, s.4).
  for (const r of await q(
    `select ${pick}, sum(usdc) as total, count(*)::int as n from ${both('7 days')} where side = 'out'
        and not exists (select 1 from linq_customers c where o.app_id is null and c.address = o.address and c.verified_at is not null)
        and not exists (select 1 from connect_naira_customers k where k.app_id = o.app_id and k.customer_ref = o.app_customer_ref and k.verified_at is not null)
      ${by} having sum(usdc) >= $1`,
    [ctx.cfg.AML_UNIDENTIFIED_USD],
  ))
    await open('unidentified', week, r, `$${Math.round(Number(r.total)).toLocaleString('en-US')} cashed out in 7 days with no identity check`, { totalUsdc: String(r.total), orders: r.n })

  for (const r of await q(
    `select account_key, max(bank_name) as bank, max(account_last4) as last4, max(account_name) as holder, count(distinct coalesce(app_id || ':' || app_customer_ref, address))::int as people, sum(amount_ngn::numeric) as total
       from cashout_orders where account_key is not null and ${OUT} and created_at > now() - interval '30 days' group by account_key
      having count(distinct coalesce(app_id || ':' || app_customer_ref, address)) >= 3`,
    [],
  ))
    await openAlert(ctx, { kind: 'shared_account', summary: `${r.people} accounts paid one bank account in 30 days: ${r.holder}, ${r.bank} ••${r.last4}`, detail: { people: r.people, totalNgn: String(r.total), holder: r.holder, bank: r.bank, last4: r.last4, accountKey: r.account_key }, dedupe: `shared_account|${r.account_key}|${day.slice(0, 7)}` })

  for (const r of await q('select address, first_name, last_name, bank_account_name, flagged_at from linq_customers where flagged_at is not null and verified_at is not null', []))
    await openAlert(ctx, { kind: 'name_differs', address: r.address, summary: `Typed ${r.first_name} ${r.last_name}; the bank says ${r.bank_account_name}`, detail: { typed: `${r.first_name} ${r.last_name}`, bank: r.bank_account_name }, dedupe: `name_differs|${r.address}|${new Date(r.flagged_at).toISOString()}` })

  // A list nobody has tried to load yet is still starting up, not missing.
  for (const l of await listStates(ctx))
    if (l.loadedAt ? Date.now() - new Date(l.loadedAt).getTime() > 3 * 86_400_000 : l.triedAt)
      await openAlert(ctx, { kind: 'list_old', summary: `${l.name} ${l.loadedAt ? 'has not updated for over 3 days' : 'has never loaded, so nobody is checked against it'}`, detail: { list: l.id, error: l.error }, dedupe: `list_old|${l.id}|${week}` })

  return tellStaff(ctx)
}

/** Loads the lists that are due, then checks everyone again when one changed. */
export async function sanctionsTick(ctx: Ctx) {
  if (!ctx.cfg.SANCTIONS_SCREENING) return null
  const loaded = await refreshLists(ctx)
  if (!loaded.length) return { loaded }
  const r = await rescreen(ctx).catch((e: Error) => (ctx.log.warn({ err: e.message }, 'rescreening failed'), null))
  ctx.log.info({ loaded, people: r?.people }, 'sanctions lists loaded')
  return { loaded }
}

/** One email for what is new, to owners and compliance staff only. It names nobody. */
async function tellStaff(ctx: Ctx) {
  const fresh = (await ctx.db.query(`select id, kind from aml_alerts where told_at is null and status = 'open' limit 500`)).rows as { id: string; kind: string }[]
  const ids = fresh.map((a) => a.id)
  const lists = fresh.filter((a) => a.kind === 'list_old').length
  if (!ids.length || !ctx.email) return { told: 0 }
  const rows = (await ctx.db.query(`select email from staff_emails where role in ('owner', 'compliance')`)).rows.map((r) => r.email as string)
  let sent = 0
  for (const to of new Set([...ctx.cfg.STAFF_EMAILS, ...rows].map((e) => e.trim().toLowerCase()).filter(Boolean)))
    await ctx.email.send({ to, ...mails.amlForStaff(ctx.cfg.APP_URL, ctx.cfg.ADMIN_ORIGINS[0] ?? ctx.cfg.APP_URL, ids.length - lists, lists) }).then(() => sent++, (e: Error) => ctx.log.warn({ err: e.message }, 'compliance email not sent to one address'))
  if (sent) await ctx.db.query('update aml_alerts set told_at = now() where id = any($1)', [ids])
  return { told: sent ? ids.length : 0 }
}
