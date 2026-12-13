/**
 * Klyro Admin: staff routes for running Klyro day to day, under /v1/admin. Staff sign in with a
 * code sent to their email; the session token is the Bearer.
 * Lists what needs attention (merchants, deposits, naira orders, apps) and the
 * few actions that need a person: forwarding or resolving a deposit, revoking an app. Reviews of
 * merchants use their existing routes; developer requests live in connect/access.ts.
 */
import type { Role } from './roles'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { unauthorized, unavailable } from '../../exception/errors'
import type { Ctx } from '../../configuration/context'
import { safeEqual } from '../../utils/encoding'
import { stellarNet } from '../stellar/net'
import { mails } from '../email/messages'

export const HORIZON = { mainnet: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' } as const
export const n0 = (r: { rows: { n: number }[] }) => r.rows[0]?.n ?? 0

export async function balances(ctx: Ctx, account: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  // One retry: Horizon blips. Only a 404 means the account really doesn't exist.
  let r: Response | null = null
  for (let i = 0; i < 2 && !(r && (r.ok || r.status === 404)); i++) r = await ctx.fetch(`${HORIZON[n.name]}/accounts/${account}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (r?.status === 404) return { exists: false, xlm: null, usdc: null }
  if (!r?.ok) return { exists: null, xlm: null, usdc: null }
  const j = (await r.json()) as { balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[] }
  return {
    exists: true,
    xlm: j.balances.find((b) => b.asset_type === 'native')?.balance ?? '0',
    usdc: j.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === n.usdcIssuer)?.balance ?? null,
  }
}

/* ---------------------------------------------------------------- staff sign-in (email code) */

const CODE_TTL = 600 // a code lasts 10 minutes
const SESSION_TTL = 12 * 3600 // a sign-in lasts 12 hours
const sha = (v: string) => createHash('sha256').update(v).digest('hex')
export const normEmail = (e: string) => e.trim().toLowerCase()

/** Staff: an address in STAFF_EMAILS (can't be removed from the app) or one added by staff. */
/** Emails fixed on the server are always Owner, so the team cannot lock itself out. */
export async function roleOf(ctx: Ctx, email: string): Promise<Role> {
  const e = normEmail(email)
  if (ctx.cfg.STAFF_EMAILS.map(normEmail).includes(e)) return 'owner'
  return (await ctx.db.query('select role from staff_emails where email = $1', [e])).rows[0]?.role ?? 'analyst'
}

export async function isStaffEmail(ctx: Ctx, email: string) {
  const e = normEmail(email)
  if (ctx.cfg.STAFF_EMAILS.map(normEmail).includes(e)) return true
  return !!(await ctx.db.query('select 1 from staff_emails where email = $1', [e])).rowCount
}

/**
 * Emails a 6-digit code to a staff address. Says nothing about whether the address is staff, so the
 * form can't be used to find out who works at Klyro.
 */
export async function startStaffLogin(ctx: Ctx, email: string) {
  const e = normEmail(email)
  if (!(await isStaffEmail(ctx, e))) return
  if (!ctx.email) throw unavailable('Email is not set up on this server, so staff codes cannot be sent.', 'email_off')
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  await ctx.redis.set(`adm:code:${sha(e)}`, JSON.stringify({ h: sha(`${e}:${code}`), tries: 0 }), 'EX', CODE_TTL)
  await ctx.email.send({ to: e, ...mails.adminCode(ctx.cfg.APP_URL, code) })
}

/** Checks the code (5 tries) and returns a session token for 12 hours. */
export async function verifyStaffLogin(ctx: Ctx, email: string, code: string) {
  const e = normEmail(email)
  const key = `adm:code:${sha(e)}`
  const raw = await ctx.redis.get(key)
  const saved = raw ? (JSON.parse(raw) as { h: string; tries: number }) : null
  if (!saved || saved.tries >= 5) throw unauthorized('That code has expired. Ask for a new one.')
  if (!safeEqual(new TextEncoder().encode(sha(`${e}:${code.trim()}`)), new TextEncoder().encode(saved.h))) {
    await ctx.redis.set(key, JSON.stringify({ ...saved, tries: saved.tries + 1 }), 'KEEPTTL')
    throw unauthorized('That code is not right.')
  }
  await ctx.redis.del(key)
  if (!(await isStaffEmail(ctx, e))) throw unauthorized('This email is no longer staff.')
  return { token: await createStaffSession(ctx, e), email: e, expiresIn: SESSION_TTL }
}

/** A staff session token for this email (also used by tests). */
export async function createStaffSession(ctx: Ctx, email: string) {
  const token = randomBytes(32).toString('base64url')
  await ctx.redis.set(`adm:sess:${sha(token)}`, normEmail(email), 'EX', SESSION_TTL)
  return token
}

export async function endStaffSession(ctx: Ctx, authorization: string | undefined) {
  const got = (authorization ?? '').replace(/^Bearer /, '')
  if (got) await ctx.redis.del(`adm:sess:${sha(got)}`)
}

/** Who is calling as staff: a signed-in staff email, still on the staff list. Null otherwise. */
export async function staffOf(ctx: Ctx, authorization: string | undefined): Promise<{ email: string; role: Role } | null> {
  const got = (authorization ?? '').replace(/^Bearer /, '')
  if (!got) return null
  const email = await ctx.redis.get(`adm:sess:${sha(got)}`).catch(() => null)
  if (!email || !(await isStaffEmail(ctx, email))) return null
  return { email, role: await roleOf(ctx, email) }
}
