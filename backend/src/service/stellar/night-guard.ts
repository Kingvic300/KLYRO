/**
 * Night guard: between the hours an owner chose, only a set total in dollars can leave the wallet, on Stellar, Sui and
 * the EVM networks together. It is Klyro's server that refuses, not the account contract. New app keys and approvals are
 * refused in those hours too, because they could move money later without asking.
 *
 * A change made during the night waits until it ends. A payment put off to the morning is only a note: the owner is
 * reminded and approves it then, so nothing here can move money.
 */
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, notFound } from '../../exception/errors'
import { usdPrice } from '../../gateway/market'
import { randomToken } from '../../utils/encoding'
import { recipientAddress, amount as amountField, type StellarAction } from './actions'
import { pushTo } from './push'
import type { Risk } from './risk'
import { event } from './wallet'

const DAY = 1440
/** Payments one wallet can have waiting for the morning. */
const MAX_HELD = 20

const zone = z.string().max(60).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz })
    return true
  } catch {
    return false
  }
}, 'must be a time zone')
const minute = z.number().int().min(0).max(DAY - 1)

export const nightInput = z
  .object({ on: z.boolean(), startMin: minute, endMin: minute, tz: zone, limitUsd: z.string().regex(/^\d{1,7}(\.\d{1,2})?$/, 'must be dollars and cents') })
  .refine((i) => i.startMin !== i.endMin, 'the start and end must differ')
export const heldInput = z.object({ asset: z.enum(['XLM', 'USDC']), to: recipientAddress, amount: amountField })

interface Settings {
  on: boolean
  startMin: number
  endMin: number
  tz: string
  limitCents: number
}

const toCents = (usd: string) => {
  const [a, b = ''] = usd.split('.')
  return Number(a) * 100 + Number(b.padEnd(2, '0'))
}
const dollars = (cents: number) => (cents / 100).toFixed(2)

/** Whether `now` is inside the hours, when they end, and a name for this night (the local date it ends on). */
export function nightAt(s: Pick<Settings, 'startMin' | 'endMin' | 'tz'>, now = new Date()) {
  const f = (d: Date) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: s.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]))
  const p = f(now)
  const at = Number(p.hour) * 60 + Number(p.minute)
  const inside = s.startMin < s.endMin ? at >= s.startMin && at < s.endMin : at >= s.startMin || at < s.endMin
  const endsAt = new Date(Math.floor(now.getTime() / 60_000) * 60_000 + ((s.endMin - at + DAY) % DAY || DAY) * 60_000)
  const e = f(endsAt)
  return { inside, endsAt, night: `${e.year}-${e.month}-${e.day}` }
}

/** 'HH:MM' for a minute of the day. */
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

async function settings(ctx: Ctx, address: string) {
  // A change that waited for the night to end takes effect the first time anyone looks after that.
  await ctx.db.query(
    `update night_guards set is_on = (pending->>'on')::boolean, start_min = (pending->>'startMin')::int, end_min = (pending->>'endMin')::int, tz = pending->>'tz',
            limit_cents = (pending->>'limitCents')::bigint, pending = null, pending_at = null, updated_at = now()
      where address = $1 and pending is not null and pending_at <= now()`,
    [address],
  )
  const r = (await ctx.db.query('select * from night_guards where address = $1', [address])).rows[0]
  if (!r) return null
  return {
    now: { on: r.is_on, startMin: r.start_min, endMin: r.end_min, tz: r.tz, limitCents: Number(r.limit_cents) } as Settings,
    pending: r.pending ? { ...(r.pending as Settings), at: new Date(r.pending_at).toISOString() } : null,
  }
}

/** The night this wallet is in, or null when the guard is off or it is daytime. */
async function tonight(ctx: Ctx, address: string) {
  const s = await settings(ctx, address)
  if (!s?.now.on) return null
  const n = nightAt(s.now)
  return n.inside ? { ...n, ...s.now } : null
}

/** US cents a coin amount is worth, rounded up; null when there is no price. */
export async function centsOf(ctx: Ctx, amount: string, gecko: string | null) {
  const usd = gecko ? await usdPrice(ctx, gecko) : 1
  return usd ? Math.ceil(+(Number(amount) * usd * 100).toFixed(4)) : null
}

/** What leaves the wallet in a Stellar action, in cents; 'refuse' for one that hands out spending rights. */
async function stellarCents(ctx: Ctx, a: StellarAction): Promise<number | null | 'refuse'> {
  if (a.type === 'create_session' || a.type === 'approve') return 'refuse'
  let sum = 0
  for (const t of a.type === 'transfer' ? [a] : a.type === 'batch' ? a.transfers : []) {
    // Klyro's assets are USDC and XLM; anything else has no price here, so the night refuses it.
    const c = t.asset === 'USDC' ? await centsOf(ctx, t.amount, null) : t.asset === 'XLM' ? await centsOf(ctx, t.amount, 'stellar') : null
    if (c === null) return null
    sum += c
  }
  return sum
}

function why(t: Settings, spent: number, cents: number | null | 'refuse'): Risk {
  const until = clock(t.endMin)
  const text =
    cents === 'refuse'
      ? `New app keys, PINs and approvals can’t be made before ${until}. They could move money without asking you.`
      : cents === null
        ? `Klyro can’t work out what this is worth in dollars right now, so it can’t go out before ${until}.`
        : `You let $${dollars(t.limitCents)} leave your wallet between ${clock(t.startMin)} and ${until}, and $${dollars(spent)} already has. This is $${dollars(cents)}. Send it after ${until}.`
  return { level: 'block', code: 'night_guard', title: 'Your night guard is on', explain: text }
}

const spentIn = async (ctx: Ctx, address: string, night: string) => Number((await ctx.db.query('select cents from night_spend where address = $1 and night = $2', [address, night])).rows[0]?.cents ?? 0)

/** For the review: the reason tonight refuses this, or null. */
export async function nightRisk(ctx: Ctx, address: string, what: StellarAction | { cents: () => Promise<number | null> }): Promise<Risk | null> {
  const t = await tonight(ctx, address)
  if (!t) return null
  const cents = 'cents' in what ? await what.cents() : await stellarCents(ctx, what)
  if (cents === 0) return null
  const spent = await spentIn(ctx, address, t.night)
  return typeof cents === 'number' && spent + cents <= t.limitCents ? null : why(t, spent, cents)
}

/**
 * Takes the amount from tonight's total just before sending, in one statement, so payments prepared together cannot
 * all pass. Returns how to give it back; only call that when the payment certainly did not go out.
 */
export async function takeNight(ctx: Ctx, address: string, what: StellarAction | { cents: () => Promise<number | null> }): Promise<() => Promise<void>> {
  const nothing = async () => {}
  const t = await tonight(ctx, address)
  if (!t) return nothing
  const cents = 'cents' in what ? await what.cents() : await stellarCents(ctx, what)
  if (cents === 0) return nothing
  const taken =
    typeof cents === 'number' && cents <= t.limitCents
      ? (
          await ctx.db.query(
            `insert into night_spend (address, night, cents) values ($1, $2, $3)
             on conflict (address, night) do update set cents = night_spend.cents + excluded.cents where night_spend.cents + excluded.cents <= $4 returning cents`,
            [address, t.night, cents, t.limitCents],
          )
        ).rowCount
      : 0
  if (!taken) throw new ApiError(403, 'night_guard', why(t, await spentIn(ctx, address, t.night), cents).explain)
  return async () => {
    await ctx.db.query('update night_spend set cents = greatest(0, cents - $3) where address = $1 and night = $2', [address, t.night, cents]).catch((e: Error) => ctx.log.warn({ address, err: e.message }, 'night guard: could not give back a refused payment'))
  }
}

/** Whether a Stellar error means the payment certainly did not happen (a timeout does not). */
export const surelyRefused = (msg: string) => /simulation|Error\(Contract|ended as FAILED|send failed: ERROR/i.test(msg)

const heldOut = (r: Record<string, any>) => ({ id: r.id as string, asset: r.asset as 'XLM' | 'USDC', to: r.to_address as string, amount: r.amount as string, status: r.status as 'waiting' | 'ready', releaseAt: new Date(r.release_at).toISOString() })
const shown = (s: Settings) => ({ on: s.on, startMin: s.startMin, endMin: s.endMin, tz: s.tz, limitUsd: dollars(s.limitCents) })

export async function nightGuard(ctx: Ctx, address: string) {
  const s = await settings(ctx, address)
  const n = s?.now.on ? nightAt(s.now) : null
  const { rows } = await ctx.db.query(`select * from night_held where address = $1 and status in ('waiting', 'ready') and release_at > now() - interval '3 days' order by created_at desc`, [address])
  return {
    settings: s ? shown(s.now) : null,
    /** A change made during the night, and when it takes effect. */
    pending: s?.pending ? { ...shown(s.pending), at: s.pending.at } : null,
    tonight: n?.inside ? { endsAt: n.endsAt.toISOString(), spentUsd: dollars(await spentIn(ctx, address, n.night)) } : null,
    held: rows.map(heldOut),
  }
}

/** Saves the hours and the limit. During the night the change waits; sending the current settings drops a waiting one. */
export async function setNightGuard(ctx: Ctx, address: string, i: z.infer<typeof nightInput>, ipHash?: string) {
  const next: Settings = { on: i.on, startMin: i.startMin, endMin: i.endMin, tz: i.tz, limitCents: toCents(i.limitUsd) }
  const t = await tonight(ctx, address)
  const hours = `${clock(next.startMin)} to ${clock(next.endMin)}, $${dollars(next.limitCents)}`
  if (t) {
    const same = next.on === t.on && next.startMin === t.startMin && next.endMin === t.endMin && next.tz === t.tz && next.limitCents === t.limitCents
    await ctx.db.query('update night_guards set pending = $2, pending_at = $3 where address = $1', [address, same ? null : JSON.stringify(next), same ? null : t.endsAt])
    await event(ctx, { address, kind: 'session', title: same ? 'Night guard: change dropped' : next.on ? `Night guard changes when tonight ends: ${hours}` : 'Night guard turns off when tonight ends', ipHash })
  } else {
    await ctx.db.query(
      `insert into night_guards (address, is_on, start_min, end_min, tz, limit_cents) values ($1, $2, $3, $4, $5, $6)
       on conflict (address) do update set is_on = excluded.is_on, start_min = excluded.start_min, end_min = excluded.end_min, tz = excluded.tz, limit_cents = excluded.limit_cents, pending = null, pending_at = null, updated_at = now()`,
      [address, next.on, next.startMin, next.endMin, next.tz, next.limitCents],
    )
    await event(ctx, { address, kind: 'session', title: next.on ? `Night guard on: ${hours}` : 'Night guard off', ipHash })
  }
  return nightGuard(ctx, address)
}

/** Notes a payment to approve in the morning. */
export async function holdPayment(ctx: Ctx, address: string, i: z.infer<typeof heldInput>) {
  const t = await tonight(ctx, address)
  if (!t) throw bad('Your night guard is not on right now, so you can send this straight away.', 'night_over')
  const open = Number((await ctx.db.query(`select count(*) from night_held where address = $1 and status in ('waiting', 'ready') and release_at > now() - interval '3 days'`, [address])).rows[0].count)
  if (open >= MAX_HELD) throw bad(`${MAX_HELD} payments are already waiting. Cancel one first.`)
  const id = randomToken(9)
  const { rows } = await ctx.db.query('insert into night_held (id, address, asset, to_address, amount, release_at) values ($1, $2, $3, $4, $5, $6) returning *', [id, address, i.asset, i.to, i.amount, t.endsAt])
  return heldOut(rows[0])
}

export async function cancelHeld(ctx: Ctx, address: string, id: string) {
  if (!(await ctx.db.query(`update night_held set status = 'cancelled' where id = $1 and address = $2 and status in ('waiting', 'ready')`, [id, address])).rowCount) throw notFound('That payment is no longer waiting.')
  return { ok: true as const }
}

/** A payment went out: the oldest note for the same one is done. */
export async function settleHeld(ctx: Ctx, address: string, a: StellarAction) {
  if (a.type !== 'transfer') return
  await ctx.db.query(
    `update night_held set status = 'sent' where id = (select id from night_held where address = $1 and to_address = $2 and asset = $3 and amount = $4 and status in ('waiting', 'ready') order by created_at limit 1)`,
    [address, a.to, a.asset, a.amount],
  ).catch((e: Error) => ctx.log.warn({ address, err: e.message }, 'night guard: could not close a held payment'))
}

/** Reminds owners of payments whose night has ended (worker). Sends no money. */
export async function nightTick(ctx: Ctx) {
  const { rows } = await ctx.db.query(`update night_held set status = 'ready' where id in (select id from night_held where status = 'waiting' and release_at <= now() limit 50 for update skip locked) returning *`)
  for (const r of rows)
    await pushTo(ctx, r.address, { title: 'Ready to send', body: `${r.amount} ${r.asset} waited for the morning. Tap to review it or cancel it.`, url: '/app/security/lock', tag: `night-${r.id}`, ttl: 12 * 3600 })
  return rows.length
}
