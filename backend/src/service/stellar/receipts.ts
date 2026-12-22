/**
 * Email receipts for money received. For each wallet with a verified email and receipts on, reads
 * its incoming payments (the same scan as the app's "received" list) and mails one receipt per
 * payment that arrived after the email was verified. Each receipt is claimed in stellar_receipts
 * before it is sent, so a payment is never mailed twice; a failed send is not retried.
 */
import type { Ctx } from '../../configuration/context'
import { mails } from '../email/messages'
import { toUnits } from './actions'
import { scanIncoming } from './incoming'
import { explorerTx, stellarNet } from './net'
import { live } from '../ids/registry'

/** Below this, a payment is dust (often spam to fill inboxes): no receipt. */
const MIN = toUnits('0.01')
/** Wallets checked per run; each is checked again after the others. */
const PER_TICK = 10
const SEEN = 'st:rcpt:seen'

export async function receiptTick(ctx: Ctx) {
  const n = stellarNet(ctx)
  if (!n || !ctx.email) return 0
  const { rows: wallets } = await ctx.db.query<{ address: string; email: string; since: Date }>(
    `select address, email, receipts_since as since from stellar_emails where verified_at is not null and receipts`,
  )
  // Least recently checked first (Redis sorted set of last check times).
  const last = new Map<string, number>()
  if (wallets.length) {
    const scores = await ctx.redis.zmscore(SEEN, ...wallets.map((w) => w.address)).catch(() => [] as (string | null)[])
    wallets.forEach((w, i) => last.set(w.address, Number(scores[i] ?? 0)))
  }
  const due = wallets.sort((a, b) => last.get(a.address)! - last.get(b.address)!).slice(0, PER_TICK)
  let sent = 0
  for (const w of due) {
    await ctx.redis.zadd(SEEN, Date.now(), w.address).catch(() => {})
    try {
      await scanIncoming(ctx, n, w.address)
      sent += await mailNew(ctx, n, w)
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message }, 'receipts check failed')
    }
  }
  return sent
}

async function mailNew(ctx: Ctx, n: NonNullable<ReturnType<typeof stellarNet>>, w: { address: string; email: string; since: Date }) {
  // A forwarded deposit arrives from Klyro's deposit account: name who actually paid, as the app does.
  // A swap's output also lands here: it gets a "Swap successful" receipt instead of "You received".
  const { rows } = await ctx.db.query<{ tx: string; asset: string; from_address: string; payer: string; amount: string; at: Date; name: string | null; swap_in: string | null; swap_from: string | null }>(
    `select i.tx, i.asset, i.from_address, coalesce(d.from_address, i.from_address) as payer, i.amount, i.at, u.name, s.amount as swap_in, s.from_asset as swap_from
       from stellar_incoming i
       left join lateral (select detail->'action'->>'amount' as amount, detail->'action'->>'from' as from_asset from stellar_events
                           where address = i.address and kind = 'swap' and tx_hash = i.tx and status = 'confirmed' limit 1) s on true
       left join lateral (select from_address from stellar_deposits where forward_tx = i.tx and address = i.address and from_address is not null limit 1) d on true
       left join lateral (select name from stellar_usernames where address = coalesce(d.from_address, i.from_address) and ${live()} limit 1) u on true
      where i.address = $1 and i.at >= $2
        and not exists (select 1 from stellar_receipts r where r.address = i.address and r.tx = i.tx and r.asset = i.asset and r.from_address = i.from_address)
      order by i.at limit 20`,
    [w.address, w.since],
  )
  let sent = 0
  for (const r of rows) {
    const dust = toUnits(r.amount) < MIN
    const claim = await ctx.db.query(
      `insert into stellar_receipts (address, tx, asset, from_address, status, error) values ($1,$2,$3,$4,$5,$6) on conflict do nothing returning tx`,
      [w.address, r.tx, r.asset, r.from_address, dust ? 'skipped' : 'sending', dust ? 'below 0.01' : null],
    )
    if (!claim.rowCount || dust) continue
    const key = [w.address, r.tx, r.asset, r.from_address]
    try {
      await ctx.email!.send({
        to: w.email,
        ...(r.swap_in && r.swap_from
          ? mails.swapDone(ctx.cfg.APP_URL, { amountIn: r.swap_in, assetIn: r.swap_from, amountOut: r.amount, assetOut: r.asset, address: w.address, at: new Date(r.at), tx: r.tx, explorer: explorerTx(n, r.tx) })
          : mails.paymentReceived(ctx.cfg.APP_URL, { amount: r.amount, asset: r.asset, from: r.payer, fromName: r.name ? `@${r.name}` : null, address: w.address, at: new Date(r.at), tx: r.tx, explorer: explorerTx(n, r.tx) })),
      })
      await ctx.db.query(`update stellar_receipts set status = 'sent' where address = $1 and tx = $2 and asset = $3 and from_address = $4`, key)
      sent++
    } catch (e) {
      await ctx.db.query(`update stellar_receipts set status = 'failed', error = $5 where address = $1 and tx = $2 and asset = $3 and from_address = $4`, [...key, (e as Error).message.slice(0, 300)])
    }
  }
  return sent
}
