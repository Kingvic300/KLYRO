/**
 * Fee sponsorship. Caps live in Postgres, not Redis, so a Redis restart cannot reset them.
 * A reservation (tx count + estimated fee) is taken atomically under row locks before the
 * paymaster signs, and reconciled to the fee the chain actually charged afterwards.
 * Fees of transactions that landed and failed are charged, never refunded.
 */
import type { Ctx } from '../../configuration/context'
import type { NetworkName } from '../../configuration/config'
import type { Tx } from '../../data/db'
import { sha256 } from '../../utils/encoding'

export interface Sponsor {
  id: number
  name: string
  max_fee_lamports: string
  daily_tx_per_user: number
  daily_tx_per_app: number
  daily_lamports_per_app: string
  enabled: boolean
}

/** The sponsor for a request: the app key's sponsor, or the default (first-party web app) sponsor. */
export async function sponsorFor(ctx: Ctx, appKey: string | undefined | { sponsorId: number } | null): Promise<Sponsor | null> {
  if (appKey && typeof appKey === 'object') return (await ctx.db.query<Sponsor>('select * from sponsors where id = $1', [appKey.sponsorId])).rows[0] ?? null
  const { rows } = appKey
    ? await ctx.db.query<Sponsor>(
        `select s.* from sponsors s where s.api_key_hash = $1
         union all select s.* from sponsors s join app_keys k on k.sponsor_id = s.id
           where k.key_hash = $1 and k.revoked_at is null and (k.expires_at is null or k.expires_at > now()) and 'relay' = any(k.scopes)`,
        [Buffer.from(sha256(appKey))],
      )
    : await ctx.db.query<Sponsor>('select * from sponsors where is_default')
  return rows[0] ?? null
}

export type ReserveResult = { ok: true } | { ok: false; cap: 'user' | 'app' | 'app_lamports' | 'disabled' }

const DAY = `(now() at time zone 'utc')::date`

/** Must run inside a transaction. Either both the per-user and per-app reservations succeed, or neither. */
export async function reserve(c: Tx, s: Sponsor, accountId: number, fee: bigint): Promise<ReserveResult> {
  if (!s.enabled) return { ok: false, cap: 'disabled' }
  if (s.daily_tx_per_user <= 0) return { ok: false, cap: 'user' }
  if (s.daily_tx_per_app <= 0) return { ok: false, cap: 'app' }
  const user = await c.query(
    `insert into sponsor_usage (sponsor_id, account_id, day, tx_count, lamports_reserved) values ($1, $2, ${DAY}, 1, $3)
     on conflict (sponsor_id, account_id, day) do update
       set tx_count = sponsor_usage.tx_count + 1, lamports_reserved = sponsor_usage.lamports_reserved + excluded.lamports_reserved
     where sponsor_usage.tx_count < $4
     returning tx_count`,
    [s.id, accountId, fee.toString(), s.daily_tx_per_user],
  )
  if (!user.rowCount) return { ok: false, cap: 'user' }
  const app = await c.query(
    `insert into sponsor_daily (sponsor_id, day, tx_count, lamports_reserved) values ($1, ${DAY}, 1, $2)
     on conflict (sponsor_id, day) do update
       set tx_count = sponsor_daily.tx_count + 1, lamports_reserved = sponsor_daily.lamports_reserved + excluded.lamports_reserved
     where sponsor_daily.tx_count < $3
       and sponsor_daily.lamports_reserved + sponsor_daily.lamports_spent + excluded.lamports_reserved <= $4
     returning tx_count, lamports_reserved + lamports_spent as lamports`,
    [s.id, fee.toString(), s.daily_tx_per_app, s.daily_lamports_per_app],
  )
  if (!app.rowCount) {
    const cur = await c.query(`select tx_count from sponsor_daily where sponsor_id = $1 and day = ${DAY}`, [s.id])
    return { ok: false, cap: cur.rows[0] && cur.rows[0].tx_count >= s.daily_tx_per_app ? 'app' : 'app_lamports' }
  }
  if (fee > BigInt(s.daily_lamports_per_app)) return { ok: false, cap: 'app_lamports' }
  return { ok: true }
}

/**
 * Moves a job's reservation to spent. `charged` is the fee the chain took (0 when the
 * transaction provably never landed). The tx count is never given back.
 */
export async function settle(c: Tx, sponsorId: number, accountId: number, day: string, reserved: bigint, charged: bigint) {
  await c.query(
    `update sponsor_usage set lamports_reserved = greatest(0, lamports_reserved - $4), lamports_spent = lamports_spent + $5
      where sponsor_id = $1 and account_id = $2 and day = $3`,
    [sponsorId, accountId, day, reserved.toString(), charged.toString()],
  )
  await c.query(
    `update sponsor_daily set lamports_reserved = greatest(0, lamports_reserved - $3), lamports_spent = lamports_spent + $4
      where sponsor_id = $1 and day = $2`,
    [sponsorId, day, reserved.toString(), charged.toString()],
  )
}

const balances = new Map<NetworkName, { at: number; lamports: bigint }>()

/** Paymaster balance, cached 15 s. Logs an alert under PAYMASTER_ALERT_LAMPORTS. */
export async function paymasterBalance(ctx: Ctx, network: NetworkName): Promise<bigint | null> {
  const chain = ctx.chains[network]
  if (!chain?.paymaster) return null
  const hit = balances.get(network)
  if (hit && Date.now() - hit.at < 15_000) return hit.lamports
  try {
    const lamports = BigInt(await chain.conn.getBalance(chain.paymaster.publicKey, 'confirmed'))
    balances.set(network, { at: Date.now(), lamports })
    if (lamports < ctx.cfg.PAYMASTER_ALERT_LAMPORTS) ctx.log.warn({ alert: 'paymaster_float_low', network, lamports: lamports.toString() }, 'paymaster float below alert threshold')
    return lamports
  } catch {
    return null
  }
}

export async function paymasterHealthy(ctx: Ctx, network: NetworkName) {
  const b = await paymasterBalance(ctx, network)
  return b !== null && b >= ctx.cfg.PAYMASTER_MIN_BALANCE_LAMPORTS
}

export const clearBalanceCache = () => balances.clear()

/** App-level budget only (account creation: there is no account row yet). Inside a transaction. */
export async function reserveDaily(c: Tx, s: Sponsor, lamports: bigint) {
  if (!s.enabled || s.daily_tx_per_app <= 0) return false
  const r = await c.query(
    `insert into sponsor_daily (sponsor_id, day, tx_count, lamports_reserved) values ($1, ${DAY}, 1, $2)
     on conflict (sponsor_id, day) do update
       set tx_count = sponsor_daily.tx_count + 1, lamports_reserved = sponsor_daily.lamports_reserved + excluded.lamports_reserved
     where sponsor_daily.tx_count < $3
       and sponsor_daily.lamports_reserved + sponsor_daily.lamports_spent + excluded.lamports_reserved <= $4
     returning day::text`,
    [s.id, lamports.toString(), s.daily_tx_per_app, s.daily_lamports_per_app],
  )
  if (!r.rowCount || lamports > BigInt(s.daily_lamports_per_app)) return false
  return r.rows[0].day as string
}
export async function settleDaily(c: Tx | Ctx['db'], sponsorId: number, day: string, reserved: bigint, charged: bigint) {
  await c.query(
    `update sponsor_daily set lamports_reserved = greatest(0, lamports_reserved - $3), lamports_spent = lamports_spent + $4 where sponsor_id = $1 and day = $2`,
    [sponsorId, day, reserved.toString(), charged.toString()],
  )
}
