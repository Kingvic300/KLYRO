/**
 * Six-digit email codes. Generated with crypto.randomInt, stored only as HMAC-SHA256 with a
 * server pepper, bound to (account, address, purpose, recovery request). 10-minute expiry,
 * 5 attempts, 3 sends per hour per account and purpose (counted in Postgres, so a Redis
 * restart cannot reset it). Verification locks the row, so a code is consumed exactly once.
 */
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'
import { ApiError } from '../../exception/errors'
import { metrics } from '../../utils/metrics'

export type Purpose = 'verify_email' | 'recovery_approval'
export const CODE_TTL_SEC = 600
export const MAX_ATTEMPTS = 5
export const SENDS_PER_HOUR = 3

const digest = (pepper: string, id: string, code: string) => createHmac('sha256', pepper).update(`${id}:${code}`).digest()

/** Who a code belongs to: a Solana account (by id) or a Stellar wallet (by address). */
type Owner = { accountId: number; stellar?: undefined } | { accountId?: undefined; stellar: string }
const ownerCol = (o: Owner) => (o.stellar ? 'stellar_address' : 'account_id')
const ownerVal = (o: Owner) => o.stellar ?? o.accountId!

export async function issueCode(ctx: Ctx, o: Owner & { address: string; purpose: Purpose; recoveryId?: string }) {
  if (!ctx.email) throw new ApiError(503, 'not_configured', 'Email is not configured on this deployment.')
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const id = randomUUID()
  await tx(ctx.db, async (c) => {
    // Serialize sends per account so the hourly count cannot be raced.
    if (o.stellar) await c.query('select pg_advisory_xact_lock(hashtext($1))', [o.stellar])
    else await c.query('select pg_advisory_xact_lock($1)', [o.accountId])
    const { rows } = await c.query(`select count(*)::int as n, min(created_at) as first from email_codes where ${ownerCol(o)} = $1 and purpose = $2 and created_at > now() - interval '1 hour'`, [ownerVal(o), o.purpose])
    if (rows[0].n >= SENDS_PER_HOUR) {
      const wait = Math.max(1, Math.ceil((new Date(rows[0].first).getTime() + 3_600_000 - Date.now()) / 1000))
      throw new ApiError(429, 'veil_rate_limited', 'Too many codes sent. Wait before asking for another.', { retryAfterSeconds: wait })
    }
    // A new code replaces any earlier one for the same purpose.
    await c.query(`update email_codes set consumed_at = now() where ${ownerCol(o)} = $1 and purpose = $2 and recovery_id is not distinct from $3 and consumed_at is null`, [ownerVal(o), o.purpose, o.recoveryId ?? null])
    await c.query(
      `insert into email_codes (id, account_id, stellar_address, address, purpose, recovery_id, code_hash, expires_at) values ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(secs => $8))`,
      [id, o.accountId ?? null, o.stellar ?? null, o.address, o.purpose, o.recoveryId ?? null, digest(ctx.cfg.OTP_PEPPER, id, code), CODE_TTL_SEC],
    )
  })
  const subject = o.purpose === 'verify_email' ? 'Your Klyro verification code' : 'Klyro: approve an account recovery'
  const text =
    o.purpose === 'verify_email'
      ? `Your Klyro code is ${code}. It expires in 10 minutes. If you did not ask for it, ignore this email.`
      : `Someone asked Klyro's email guardian to approve recovery ${o.recoveryId} of your account. Your code is ${code} (10 minutes).\n\nOnly enter it if YOU are recovering your account. If not, ignore this email and cancel the recovery from the app.`
  try {
    await ctx.email.send({ to: o.address, subject, text })
    metrics.inc('email_codes_sent_total', { purpose: o.purpose })
  } catch {
    await ctx.db.query('update email_codes set consumed_at = now() where id = $1', [id])
    metrics.inc('provider_errors_total', { provider: 'email' })
    throw new ApiError(502, 'provider_error', 'The email could not be sent. Try again shortly.')
  }
}

/** Checks a code and consumes it. Returns the address the code was sent to. */
export async function verifyCode(ctx: Ctx, o: Owner & { purpose: Purpose; recoveryId?: string; code: string }): Promise<string> {
  if (!/^\d{6}$/.test(o.code)) throw new ApiError(400, 'invalid_code', 'Codes are 6 digits.')
  const out = await tx(ctx.db, async (c) => {
    const { rows } = await c.query(
      `select id, address, code_hash, attempts, expires_at from email_codes
        where ${ownerCol(o)} = $1 and purpose = $2 and recovery_id is not distinct from $3 and consumed_at is null
        order by created_at desc limit 1 for update`,
      [ownerVal(o), o.purpose, o.recoveryId ?? null],
    )
    const r = rows[0]
    if (!r || new Date(r.expires_at) <= new Date()) return { err: new ApiError(400, 'code_expired', 'That code has expired or was already used. Ask for a new one.') }
    if (r.attempts >= MAX_ATTEMPTS) {
      await c.query('update email_codes set consumed_at = now() where id = $1', [r.id])
      return { err: new ApiError(429, 'veil_rate_limited', 'Too many wrong codes. Ask for a new one.') }
    }
    const ok = timingSafeEqual(digest(ctx.cfg.OTP_PEPPER, r.id, o.code), r.code_hash)
    if (!ok) {
      const attempts = r.attempts + 1
      await c.query(`update email_codes set attempts = $2::int, consumed_at = case when $2::int >= $3::int then now() else null end where id = $1`, [r.id, attempts, MAX_ATTEMPTS])
      return { err: new ApiError(400, 'invalid_code', attempts >= MAX_ATTEMPTS ? 'Wrong code. That was the last attempt; ask for a new one.' : `Wrong code. ${MAX_ATTEMPTS - attempts} attempts left.`) }
    }
    await c.query('update email_codes set consumed_at = now() where id = $1', [r.id])
    return { address: r.address as string }
  })
  if ('err' in out) throw out.err
  return out.address
}
