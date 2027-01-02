/**
 * Sanctions checks on naira orders. A close match refuses the new order and opens an alert for staff; it never touches
 * money already in an account. The person is told only that the order can't be taken: the law forbids saying more.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { hash } from '../stellar/kyc'
import { LISTS, listed, type ListId } from './lists'
import { findHits } from './names'

interface Who {
  address?: string | null
  appId?: string | null
  customerRef?: string | null
}
const refused = () => new ApiError(403, 'order_refused', 'Klyro can’t take this naira order. Write to Support if you need help.')

/** One way to open an alert. The same `dedupe` is never opened twice, so one staff cleared stays cleared. */
export async function openAlert(ctx: Ctx, a: Who & { kind: string; summary: string; detail?: Record<string, unknown>; dedupe: string; blocks?: boolean }) {
  const { rows } = await ctx.db.query(
    `insert into aml_alerts (id, kind, blocks, address, app_id, customer_ref, summary, detail, dedupe) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (dedupe) do update set blocks = aml_alerts.blocks or (excluded.blocks and coalesce(aml_alerts.detail->>'bornDiffers', 'false') <> 'true')
     returning status, blocks`,
    [`aml_${randomToken(8)}`, a.kind, a.blocks ?? false, a.address ?? null, a.appId ?? null, a.customerRef ?? null, a.summary, JSON.stringify(a.detail ?? {}), a.dedupe],
  )
  return rows[0] as { status: string; blocks: boolean }
}

/** Checks names that belong to one subject. Returns true when a match still stands in the way. */
async function check(ctx: Ctx, p: Who & { kind: 'sanctions_customer' | 'sanctions_payee'; subject: string; names: string[]; birthYear?: number; detail?: Record<string, unknown> }) {
  const all = await listed(ctx)
  const best = new Map<string, ReturnType<typeof findHits>[number] & { name: string }>()
  for (const name of new Set(p.names.filter((n) => n.trim())))
    for (const h of findHits(all, name, p.birthYear)) {
      const key = `${h.list}:${h.ref}`
      if (!best.has(key) || (h.strong && !best.get(key)!.strong)) best.set(key, { ...h, name })
    }
  let stop = false
  for (const [key, h] of best) {
    const a = await openAlert(ctx, {
      ...p,
      summary: `${h.name} ${h.strong ? 'closely matches' : 'partly matches'} ${h.listed} on the ${LISTS[h.list as ListId]}`,
      detail: { ...p.detail, name: h.name, list: h.list, ref: h.ref, listed: h.listed, matched: h.matched, bornDiffers: h.bornDiffers },
      dedupe: `${p.kind}|${p.subject}|${key}`,
      blocks: h.strong,
    })
    if (a.blocks && a.status !== 'cleared') stop = true
  }
  return stop
}

/** Before a person is verified for naira: the name they typed and the one their bank holds. */
export async function screenPerson(ctx: Ctx, p: Who & { ninHash: string; names: string[]; birthYear?: number }) {
  if (!ctx.cfg.SANCTIONS_SCREENING) return
  if (await check(ctx, { ...p, kind: 'sanctions_customer', subject: `nin:${p.ninHash}` })) throw refused()
}

/** The same person, known by their naira provider reference, each time they buy. */
export async function screenBuyer(ctx: Ctx, linqRef: string) {
  if (!ctx.cfg.SANCTIONS_SCREENING) return
  if (await checkKnown(ctx, linqRef)) throw refused()
}

async function checkKnown(ctx: Ctx, linqRef: string) {
  const people = (
    await ctx.db.query(
      `select address, null as app_id, null as customer_ref, first_name, last_name, bank_account_name from linq_customers where customer_ref = $1
       union all select null, app_id, customer_ref, first_name, last_name, null from connect_naira_customers where coalesce(shared_ref, linq_ref) = $1`,
      [linqRef],
    )
  ).rows
  if (!people.length) return false
  const nin = (await ctx.db.query('select nin_hash from linq_identities where linq_ref = $1', [linqRef])).rows[0]?.nin_hash as string | undefined
  const p = people[0]!
  return check(ctx, {
    kind: 'sanctions_customer',
    subject: nin ? `nin:${nin}` : `linq:${linqRef}`,
    address: p.address,
    appId: p.app_id,
    customerRef: p.customer_ref,
    names: people.flatMap((x) => [`${x.first_name} ${x.last_name}`, (x.bank_account_name as string | null) ?? '']),
  })
}

/** A one-way code for a bank account, so it can be recognised again without keeping the number. */
export const accountKey = (ctx: Ctx, bankCode: string, accountNumber: string) => hash(ctx, 'bank', `${bankCode}:${accountNumber}`)

/** Before a payout is priced or opened: the holder's name as the bank gives it, and the Klyro account paying. */
export async function screenPayout(ctx: Ctx, p: Who & { bankCode: string; accountNumber: string; accountName: string }) {
  if (!ctx.cfg.SANCTIONS_SCREENING) return
  const payer = p.appId
    ? p.customerRef && (await ctx.db.query(`select 1 from aml_alerts where kind = 'sanctions_customer' and blocks and status <> 'cleared' and app_id = $1 and customer_ref = $2`, [p.appId, p.customerRef])).rowCount
    : (await ctx.db.query(`select 1 from aml_alerts where kind = 'sanctions_customer' and blocks and status <> 'cleared' and address = $1`, [p.address])).rowCount
  const stop = await check(ctx, {
    kind: 'sanctions_payee',
    subject: `bank:${accountKey(ctx, p.bankCode, p.accountNumber)}`,
    address: p.address,
    appId: p.appId,
    customerRef: p.customerRef,
    names: [p.accountName],
    detail: { bankCode: p.bankCode, accountLast4: p.accountNumber.slice(-4) },
  })
  if (payer || stop) throw refused()
}

/** Everyone already verified, checked again after a list changed. */
export async function rescreen(ctx: Ctx) {
  const refs = (await ctx.db.query('select customer_ref as ref from linq_customers union select coalesce(shared_ref, linq_ref) from connect_naira_customers')).rows as { ref: string }[]
  let found = 0
  for (const { ref } of refs) if (await checkKnown(ctx, ref)) found++
  return { people: refs.length, found }
}
