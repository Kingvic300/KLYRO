/**
 * Pay by phone number. A wallet links a Nigerian mobile number by entering a 6-digit code sent to
 * it by SMS (Termii). Codes are made here with crypto.randomInt, stored only as an HMAC with the
 * OTP pepper, expire after 10 minutes and allow 5 tries. Looking a number up needs a signed-in
 * Klyro wallet and is rate-limited, so the list of numbers cannot be scraped; the answer is the
 * wallet address and @username, never anything else about the person.
 */
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, bad, notFound, unavailable } from '../lib/errors'
import { body, query } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'

const CODE_TTL_MIN = 10
const MAX_ATTEMPTS = 5

/** +2348012345678 for 08012345678, 2348012345678, +234 801 234 5678 and the like; null if not a Nigerian mobile number. */
export function normalizePhone(input: string): string | null {
  const d = input.replace(/[\s()-]/g, '')
  const m = /^(?:\+?234|0)([789][01]\d{8})$/.exec(d)
  return m ? `+234${m[1]}` : null
}

/** 0801•••5678 */
export const maskPhone = (p: string) => `0${p.slice(4, 7)}•••${p.slice(-4)}`

const digest = (pepper: string, id: string, code: string) => createHmac('sha256', pepper).update(`phone:${id}:${code}`).digest()

async function sendSms(ctx: Ctx, to: string, text: string) {
  if (!ctx.cfg.TERMII_API_KEY) throw unavailable('Phone numbers are not set up on this server.', 'phone_off')
  const r = await ctx.fetch(`${ctx.cfg.TERMII_BASE_URL.replace(/\/$/, '')}/api/sms/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // The DND route reaches numbers on Do-Not-Disturb, which most Nigerian lines are.
    body: JSON.stringify({ api_key: ctx.cfg.TERMII_API_KEY, to: to.slice(1), from: ctx.cfg.TERMII_SENDER_ID, sms: text, type: 'plain', channel: 'dnd' }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!r.ok) {
    ctx.log.warn({ status: r.status }, 'termii send failed')
    throw new ApiError(502, 'sms_failed', 'The text message could not be sent. Try again in a minute.')
  }
}

/** Texts the wallet's linked number, if it has one. Never throws: a text is a convenience, not part of the payment. */
export async function textLinkedPhone(ctx: Ctx, address: string, text: string) {
  if (!ctx.cfg.TERMII_API_KEY) return false
  try {
    const { rows } = await ctx.db.query('select phone from stellar_phones where address = $1', [address])
    if (!rows[0]) return false
    await sendSms(ctx, rows[0].phone, text)
    return true
  } catch (e) {
    ctx.log.warn({ err: (e as Error).message }, 'token text failed')
    return false
  }
}

export function phoneRoutes(ctx: Ctx, requireStellar: MiddlewareHandler) {
  const r = new Router<{ Variables: { stellarAddress: string; ipHash: string } }>()
  const phoneField = z.string().max(20)

  /** This wallet's number, if linked. */
  r.get('/accounts/:address/phone', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select phone, verified_at from stellar_phones where address = $1', [c.get('stellarAddress')])
    return c.json({ phone: rows[0]?.phone ?? null, verifiedAt: rows[0]?.verified_at ?? null, enabled: !!ctx.cfg.TERMII_API_KEY })
  })

  /** Texts a code to the number. */
  r.post('/accounts/:address/phone/start', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const phone = normalizePhone((await body(c, z.object({ phone: phoneField }))).phone)
    if (!phone) throw bad('Enter a Nigerian mobile number, like 0803 123 4567.', 'invalid_phone')
    if (!ctx.cfg.TERMII_API_KEY) throw unavailable('Phone numbers are not set up on this server.', 'phone_off')
    // Counted in Postgres so a Redis restart cannot reset them: 3 texts an hour per wallet, 5 a day per number.
    const sent = await ctx.db.query(
      `select (select count(*)::int from phone_codes where address = $1 and created_at > now() - interval '1 hour') as w,
              (select count(*)::int from phone_codes where phone = $2 and created_at > now() - interval '1 day') as p`,
      [address, phone],
    )
    if (sent.rows[0].w >= 3 || sent.rows[0].p >= 5) throw new ApiError(429, 'rate_limited', 'Too many codes sent. Wait a while before asking for another.')
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const id = randomUUID()
    await ctx.db.query(`update phone_codes set consumed_at = now() where address = $1 and consumed_at is null`, [address])
    await ctx.db.query(`insert into phone_codes (id, address, phone, code_hash, expires_at) values ($1,$2,$3,$4, now() + make_interval(mins => $5))`, [id, address, phone, digest(ctx.cfg.OTP_PEPPER, id, code), CODE_TTL_MIN])
    await sendSms(ctx, phone, `Your Klyro code is ${code}. It links this number to your wallet. Do not share it with anyone. Expires in ${CODE_TTL_MIN} minutes.`)
    return c.json({ sentTo: maskPhone(phone), expiresInMinutes: CODE_TTL_MIN })
  })

  /** Checks the code and links the number (moving it from any wallet that had it before). */
  r.post('/accounts/:address/phone/verify', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const i = await body(c, z.object({ phone: phoneField, code: z.string().regex(/^\d{6}$/, 'The code is 6 digits.') }))
    const phone = normalizePhone(i.phone)
    if (!phone) throw bad('Enter a Nigerian mobile number.', 'invalid_phone')
    const db = await ctx.db.connect()
    try {
      await db.query('begin')
      const row = (await db.query(`select * from phone_codes where address = $1 and phone = $2 and consumed_at is null order by created_at desc limit 1 for update`, [address, phone])).rows[0]
      if (!row || new Date(row.expires_at) < new Date()) throw bad('That code has expired. Ask for a new one.', 'code_expired')
      if (row.attempts >= MAX_ATTEMPTS) throw bad('Too many wrong tries. Ask for a new code.', 'code_locked')
      const ok = timingSafeEqual(Buffer.from(row.code_hash), digest(ctx.cfg.OTP_PEPPER, row.id, i.code))
      if (!ok) {
        await db.query('update phone_codes set attempts = attempts + 1 where id = $1', [row.id])
        await db.query('commit')
        throw bad(`Wrong code. ${MAX_ATTEMPTS - row.attempts - 1} tries left.`, 'code_wrong')
      }
      await db.query('update phone_codes set consumed_at = now() where id = $1', [row.id])
      await db.query('delete from stellar_phones where phone = $1 or address = $2', [phone, address])
      await db.query('insert into stellar_phones (phone, address) values ($1, $2)', [phone, address])
      await db.query('commit')
      return c.json({ phone })
    } catch (e) {
      await db.query('rollback').catch(() => {})
      throw e
    } finally {
      db.release()
    }
  })

  r.delete('/accounts/:address/phone', requireStellar, async (c) => {
    await ctx.db.query('delete from stellar_phones where address = $1', [c.get('stellarAddress')])
    return c.json({ ok: true })
  })

  /** The wallet behind a number, for a signed-in Klyro user paying it. */
  r.get('/accounts/:address/phone-lookup', requireStellar, async (c) => {
    const caller = c.get('stellarAddress')
    await rateLimit(ctx.redis, `ph:lk:${caller}`, 60, 3600)
    const phone = normalizePhone(query(c, z.object({ phone: phoneField })).phone)
    if (!phone) throw bad('Enter a Nigerian mobile number.', 'invalid_phone')
    const { rows } = await ctx.db.query(
      `select p.address, u.name from stellar_phones p left join stellar_usernames u on u.address = p.address and u.expires_at + interval '30 days' > now() where p.phone = $1`,
      [phone],
    )
    if (!rows[0]) throw notFound('That number is not linked to a Klyro wallet.')
    return c.json({ address: rows[0].address as string, name: (rows[0].name as string | null) ?? null })
  })

  return r
}
