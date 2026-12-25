/**
 * Wallet intelligence from the account's own records: spending totals, top recipients and
 * a natural-language activity search. Everything is computed from decoded transfers on the
 * timeline; nothing is guessed by a model.
 */
import type { Ctx } from '../../configuration/context'
import { usdPrice } from '../../gateway/market'

interface Row {
  id: string
  kind: string
  title: string
  detail: { effects?: { asset: string; delta: string; counterparty: string }[] } | null
  tx_hash: string | null
  status: string
  at: Date
}

async function prices(ctx: Ctx) {
  return { XLM: (await usdPrice(ctx, 'stellar')) ?? 0, USDC: 1 } as Record<string, number>
}

export async function insights(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query<Row>(`select id, kind, title, detail, tx_hash, status, at from stellar_events where address = $1 and kind = 'transfer' and status = 'confirmed' and at > now() - interval '90 days' order by at`, [address])
  const px = await prices(ctx)
  const now = Date.now()
  const day = 86_400_000
  const weekStart = now - 7 * day
  const monthStart = now - 30 * day
  const weeks = Array.from({ length: 8 }, (_, i) => ({ start: new Date(now - (8 - i) * 7 * day).toISOString().slice(0, 10), usd: 0, count: 0 }))
  let week = 0
  let month = 0
  let prevWeek = 0
  const byRecipient: Record<string, { usd: number; count: number }> = {}
  const byAsset: Record<string, { amount: number; usd: number }> = {}
  for (const r of rows) {
    const t = r.at.getTime()
    for (const e of r.detail?.effects ?? []) {
      const amt = Math.abs(Number(e.delta))
      const usd = amt * (px[e.asset] ?? 0)
      if (t >= weekStart) week += usd
      else if (t >= weekStart - 7 * day) prevWeek += usd
      if (t >= monthStart) {
        month += usd
        byRecipient[e.counterparty] ??= { usd: 0, count: 0 }
        byRecipient[e.counterparty].usd += usd
        byRecipient[e.counterparty].count++
        byAsset[e.asset] ??= { amount: 0, usd: 0 }
        byAsset[e.asset].amount += amt
        byAsset[e.asset].usd += usd
      }
      const w = Math.floor((t - (now - 8 * 7 * day)) / (7 * day))
      if (w >= 0 && w < 8) {
        weeks[w].usd += usd
        weeks[w].count++
      }
    }
  }
  const lines: string[] = []
  lines.push(`You spent $${week.toFixed(2)} this week${prevWeek ? `, ${week >= prevWeek ? 'up' : 'down'} ${Math.abs(Math.round(((week - prevWeek) / prevWeek) * 100))}% on last week` : ''}.`)
  const top = Object.entries(byRecipient).sort((a, b) => b[1].usd - a[1].usd)[0]
  if (top) lines.push(`Your biggest recipient this month is ${top[0].slice(0, 4)}…${top[0].slice(-4)}: $${top[1].usd.toFixed(2)} over ${top[1].count} payment${top[1].count === 1 ? '' : 's'}.`)
  return {
    weekUsd: week,
    monthUsd: month,
    previousWeekUsd: prevWeek,
    weeks,
    byAsset,
    topRecipients: Object.entries(byRecipient).sort((a, b) => b[1].usd - a[1].usd).slice(0, 5).map(([address, v]) => ({ address, ...v })),
    sentences: lines,
    prices: px,
  }
}

export interface SearchFilter {
  kinds?: string[]
  from?: string
  to?: string
  minUsd?: number
  maxUsd?: number
  asset?: string
  counterparty?: string
  status?: string
  hash?: string
}

/** "every payment I made last month over $20" -> a filter. Deterministic; unknown words are ignored. */
export function parseQuery(q: string, now = new Date()): SearchFilter {
  const s = q.toLowerCase()
  const f: SearchFilter = {}
  const day = 86_400_000
  const iso = (d: Date) => d.toISOString()
  const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const hash = /\b[0-9a-f]{64}\b/.exec(s)
  if (hash) f.hash = hash[0]
  const addr = /\b[gc][a-z2-7]{55}\b/i.exec(q)
  if (addr) f.counterparty = addr[0].toUpperCase()
  else {
    const partial = /\b(?:to|from)\s+([gc][a-z2-7]{3,8})\b/i.exec(q)
    if (partial) f.counterparty = partial[1].toUpperCase()
  }
  if (/\b(payment|payments|paid|sent|send|transfer|transfers|spent)\b/.test(s)) f.kinds = ['transfer']
  if (/\b(login|logins|sign[- ]?ins?|signed in)\b/.test(s)) f.kinds = ['sign_in']
  if (/\b(device|devices|passkey|passkeys)\b/.test(s)) f.kinds = ['device']
  if (/\b(lock|locked|unlock)\b/.test(s)) f.kinds = ['lock']
  if (/\b(session|sessions|app permission)\b/.test(s)) f.kinds = ['session']
  if (/\b(recovery|guardian)\b/.test(s)) f.kinds = ['recovery']
  if (/\b(failed|refused|rejected)\b/.test(s)) f.status = 'failed'
  if (/\busdc\b|\bdollars?\b/.test(s) && !/\$\s*\d/.test(s)) f.asset = 'USDC'
  if (/\bxlm\b|\blumens?\b/.test(s)) f.asset = 'XLM'
  const money = (re: RegExp) => {
    const m = re.exec(s)
    return m ? Number(m[1].replace(/,/g, '')) : undefined
  }
  f.minUsd = money(/(?:over|above|more than|greater than|at least|>)\s*\$?\s*([\d,]+(?:\.\d+)?)/)
  f.maxUsd = money(/(?:under|below|less than|at most|<)\s*\$?\s*([\d,]+(?:\.\d+)?)/)
  const today = startOfDay(now)
  if (/\btoday\b/.test(s)) f.from = iso(today)
  else if (/\byesterday\b/.test(s)) [f.from, f.to] = [iso(new Date(today.getTime() - day)), iso(today)]
  else if (/\bthis week\b/.test(s)) f.from = iso(new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * day))
  else if (/\blast week\b/.test(s)) {
    const mon = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * day)
    ;[f.from, f.to] = [iso(new Date(mon.getTime() - 7 * day)), iso(mon)]
  } else if (/\bthis month\b/.test(s)) f.from = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)))
  else if (/\blast month\b/.test(s)) [f.from, f.to] = [iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))), iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)))]
  else {
    const n = /\b(?:last|past)\s+(\d{1,3})\s+days?\b/.exec(s)
    if (n) f.from = iso(new Date(today.getTime() - Number(n[1]) * day))
  }
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as SearchFilter
}

export async function search(ctx: Ctx, address: string, q: string) {
  const f = parseQuery(q)
  const { rows } = await ctx.db.query<Row>(
    `select id, kind, title, detail, tx_hash, status, at from stellar_events where address = $1
       and ($2::text[] is null or kind = any($2)) and ($3::timestamptz is null or at >= $3) and ($4::timestamptz is null or at < $4)
       and ($5::text is null or status = $5) and ($6::text is null or tx_hash = $6)
     order by id desc limit 500`,
    [address, f.kinds ?? null, f.from ?? null, f.to ?? null, f.status ?? null, f.hash ?? null],
  )
  const px = await prices(ctx)
  const items = rows
    .map((r) => {
      const effects = r.detail?.effects ?? []
      const usd = effects.reduce((a, e) => a + Math.abs(Number(e.delta)) * (px[e.asset] ?? 0), 0)
      return { id: String(r.id), kind: r.kind, title: r.title, tx: r.tx_hash, status: r.status, at: r.at.toISOString(), usd, effects }
    })
    .filter((r) => (f.minUsd === undefined || r.usd > f.minUsd) && (f.maxUsd === undefined || r.usd < f.maxUsd))
    .filter((r) => !f.asset || r.effects.some((e) => e.asset === f.asset))
    .filter((r) => !f.counterparty || r.effects.some((e) => e.counterparty.startsWith(f.counterparty!) || e.counterparty === f.counterparty))
  return { filter: f, items: items.slice(0, 100), totalUsd: items.reduce((a, r) => a + r.usd, 0) }
}

export type MonthKind = 'people' | 'airtime' | 'bills' | 'cashout' | 'other'

/**
 * One calendar month (UTC) of money in and out. Out comes from Klyro's own records of payments
 * this wallet made, sorted by what they paid for; in comes from transfers seen arriving (kept
 * by the incoming check, and by Klyro's refunds as it sends them). Swaps count on neither side.
 */
export async function monthSummary(ctx: Ctx, address: string, month?: string) {
  const start = month ? new Date(`${month}-01T00:00:00Z`) : new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1))
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
  const px = await prices(ctx)
  const { rows } = await ctx.db.query<Row & { bill: string | null; cashout: string | null; extra: string | null }>(
    `select e.detail, e.at, b.category as bill, c.id as cashout, coalesce(u.id, br.id, gd.id) as extra
       from stellar_events e
       left join payment_requests p on p.paid_tx = e.tx_hash and p.paid_by = e.address
       left join bill_orders b on b.request_id = p.id
       left join cashout_orders c on c.request_id = p.id
       left join username_orders u on u.request_id = p.id
       left join bridge_orders br on br.request_id = p.id
       left join gno_desk_orders gd on gd.request_id = p.id
      where e.address = $1 and e.kind = 'transfer' and e.status = 'confirmed' and e.at >= $2 and e.at < $3`,
    [address, start, end],
  )
  const out: Record<MonthKind, { usd: number; count: number }> = { people: { usd: 0, count: 0 }, airtime: { usd: 0, count: 0 }, bills: { usd: 0, count: 0 }, cashout: { usd: 0, count: 0 }, other: { usd: 0, count: 0 } }
  for (const r of rows) {
    const kind: MonthKind = r.bill ? (r.bill === 'airtime' || r.bill === 'data' ? 'airtime' : 'bills') : r.cashout ? 'cashout' : r.extra ? 'other' : 'people'
    let usd = 0
    for (const e of r.detail?.effects ?? []) if (Number(e.delta) < 0) usd += -Number(e.delta) * (px[e.asset] ?? 0)
    if (!usd) continue
    out[kind].usd += usd
    out[kind].count++
  }
  // A swap only changes the form of money already held: what it bought is not money in (and what
  // it sold is not money out), even when the transfer-event scan saw the pool pay the wallet.
  const { rows: ins } = await ctx.db.query<{ asset: string; amount: string }>(
    `select i.asset, i.amount from stellar_incoming i
      where i.address = $1 and i.at >= $2 and i.at < $3
        and not exists (select 1 from stellar_events s where s.address = i.address and s.kind = 'swap' and s.tx_hash = i.tx)`,
    [address, start, end],
  )
  // A token bought with naira lands on another chain, never passing this account: still money in,
  // counted (in dollars delivered) once it has arrived.
  const { rows: buys } = await ctx.db.query<{ usdc: string }>(
    `select o.deliver_usdc as usdc from onramp_orders o left join bridge_orders b on b.id = o.bridge_id
      where o.address = $1 and o.dest_asset is not null
        and ((b.status = 'success' and b.updated_at >= $2 and b.updated_at < $3)
          or (o.settle_address is not null and o.status = 'delivered' and o.updated_at >= $2 and o.updated_at < $3))`,
    [address, start, end],
  )
  const inUsd = ins.reduce((n, r) => n + Number(r.amount) * (px[r.asset] ?? 0), 0) + buys.reduce((n, r) => n + Number(r.usdc) * (px.USDC ?? 1), 0)
  const inCount = ins.length + buys.length
  return {
    month: start.toISOString().slice(0, 7),
    inUsd,
    inCount,
    outUsd: Object.values(out).reduce((n, v) => n + v.usd, 0),
    out,
  }
}

/**
 * A year of the account in one summary ("Klyro Wrapped"): money out from its own signed transfers, money in
 * from recorded incoming payments (a swap's pool payment is not money in). Bills, cash-outs and other orders
 * count as money out but not as people paid. XLM is valued at today's price, USDC at $1. Read-only.
 */
/** `notPeople`: Klyro's own addresses, left out of the senders ranking (money still counts as money in). */
export async function wrapped(ctx: Ctx, address: string, year: number, notPeople: string[] = []) {
  const from = new Date(Date.UTC(year, 0, 1))
  const to = new Date(Date.UTC(year + 1, 0, 1))
  const [out, inc, sw, px] = await Promise.all([
    ctx.db.query<Row & { order_id: string | null }>(
      `select e.detail, e.at, coalesce(b.id, c.id, u.id, br.id, gd.id)::text as order_id
         from stellar_events e
         left join payment_requests p on p.paid_tx = e.tx_hash and p.paid_by = e.address
         left join bill_orders b on b.request_id = p.id
         left join cashout_orders c on c.request_id = p.id
         left join username_orders u on u.request_id = p.id
         left join bridge_orders br on br.request_id = p.id
         left join gno_desk_orders gd on gd.request_id = p.id
        where e.address = $1 and e.kind = 'transfer' and e.status = 'confirmed' and e.at >= $2 and e.at < $3 order by e.at`,
      [address, from, to],
    ),
    ctx.db.query<{ asset: string; from_address: string; amount: string; at: Date }>(
      `select i.asset, i.from_address, i.amount, i.at from stellar_incoming i
        where i.address = $1 and i.at >= $2 and i.at < $3
          and not exists (select 1 from stellar_events s where s.address = i.address and s.kind = 'swap' and s.tx_hash = i.tx)
        order by i.at`,
      [address, from, to],
    ),
    ctx.db.query<{ n: number }>(`select count(*)::int as n from stellar_events where address = $1 and kind = 'swap' and status = 'confirmed' and at >= $2 and at < $3`, [address, from, to]),
    prices(ctx),
  ])
  const months = Array.from({ length: 12 }, () => ({ inUsd: 0, outUsd: 0, count: 0 }))
  const people: Record<string, { usd: number; count: number }> = {}
  const senders: Record<string, { usd: number; count: number }> = {}
  let sentUsd = 0
  let sentCount = 0
  let biggest: { usd: number; asset: string; amount: string; at: string } | null = null
  let first: Date | null = null
  for (const r of out.rows) {
    let usd = 0
    for (const e of r.detail?.effects ?? []) {
      const amt = -Number(e.delta)
      if (!(amt > 0)) continue
      const v = amt * (px[e.asset] ?? 0)
      usd += v
      if (!r.order_id) {
        people[e.counterparty] ??= { usd: 0, count: 0 }
        people[e.counterparty].usd += v
        people[e.counterparty].count++
      }
      if (!biggest || v > biggest.usd) biggest = { usd: v, asset: e.asset, amount: String(amt), at: r.at.toISOString() }
    }
    if (!usd) continue
    first ??= r.at
    const m = r.at.getUTCMonth()
    sentUsd += usd
    sentCount++
    months[m].outUsd += usd
    months[m].count++
  }
  let receivedUsd = 0
  let receivedCount = 0
  for (const r of inc.rows) {
    const usd = Math.abs(Number(r.amount)) * (px[r.asset] ?? 0)
    if (!(usd > 0)) continue
    if (!first || r.at < first) first = r.at
    receivedUsd += usd
    receivedCount++
    const m = r.at.getUTCMonth()
    months[m].inUsd += usd
    months[m].count++
    if (notPeople.includes(r.from_address)) continue
    senders[r.from_address] ??= { usd: 0, count: 0 }
    senders[r.from_address].usd += usd
    senders[r.from_address].count++
  }
  const busiest = months.reduce((b, x, i) => (x.count > months[b].count ? i : b), 0)
  const top = (t: Record<string, { usd: number; count: number }>, n: number) =>
    Object.entries(t)
      .sort((a, b) => b[1].usd - a[1].usd)
      .slice(0, n)
      .map(([address, v]) => ({ address, usd: v.usd, count: v.count }))
  return {
    year,
    sentUsd,
    sentCount,
    receivedUsd,
    receivedCount,
    swaps: sw.rows[0]?.n ?? 0,
    people: Object.keys(people).length,
    topRecipients: top(people, 5),
    topSender: top(senders, 1)[0] ?? null,
    topSenders: top(senders, 5),
    busiestMonth: months[busiest].count ? { month: busiest, count: months[busiest].count } : null,
    biggest,
    firstAt: first ? first.toISOString() : null,
    months,
    xlmUsd: px.XLM,
  }
}
