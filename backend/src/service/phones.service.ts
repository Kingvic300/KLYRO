/** Linking a phone number to a wallet, and finding a wallet by phone number. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { live } from './ids/registry'
import { CODE_TTL_MIN, MAX_ATTEMPTS, digest, maskPhone, normalizePhone, sendSms } from './stellar/phones'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  const phoneField = z.string().max(20)
  return { phoneField }
}

@Injectable()
export class PhonesService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** This wallet's number, if linked. */
  async getAccountsByAddressPhone(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select phone, verified_at from stellar_phones where address = $1', [wallet])
    return { phone: rows[0]?.phone ?? null, verifiedAt: rows[0]?.verified_at ?? null, enabled: !!ctx.cfg.TERMII_API_KEY }
  }

  /** Texts a code to the number. */
  async postAccountsByAddressPhoneStart(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { phoneField } = helpers(ctx)
    const address = wallet
    const phone = normalizePhone((body(z.object({ phone: phoneField }))).phone)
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
    return { sentTo: maskPhone(phone), expiresInMinutes: CODE_TTL_MIN }
  }

  /** Checks the code and links the number (moving it from any wallet that had it before). */
  async postAccountsByAddressPhoneVerify(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { phoneField } = helpers(ctx)
    const address = wallet
    const i = body(z.object({ phone: phoneField, code: z.string().regex(/^\d{6}$/, 'The code is 6 digits.') }))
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
      return ({ phone })
    } catch (e) {
      await db.query('rollback').catch(() => {})
      throw e
    } finally {
      db.release()
    }
  }

  async deleteAccountsByAddressPhone(wallet: string) {
    const ctx = this.ctx
    await ctx.db.query('delete from stellar_phones where address = $1', [wallet])
    return { ok: true }
  }

  /** The wallet behind a number, for a signed-in Klyro user paying it. */
  async getAccountsByAddressPhoneLookup(wallet: string, query: Reader) {
    const ctx = this.ctx
    const { phoneField } = helpers(ctx)
    const caller = wallet
    await rateLimit(ctx.redis, `ph:lk:${caller}`, 60, 3600)
    const phone = normalizePhone(query(z.object({ phone: phoneField })).phone)
    if (!phone) throw bad('Enter a Nigerian mobile number.', 'invalid_phone')
    const { rows } = await ctx.db.query(
      `select p.address, u.name from stellar_phones p left join stellar_usernames u on u.address = p.address and ${live('u')} where p.phone = $1`,
      [phone],
    )
    if (!rows[0]) throw notFound('That number is not linked to a Klyro wallet.')
    return { address: rows[0].address as string, name: (rows[0].name as string | null) ?? null }
  }
}
