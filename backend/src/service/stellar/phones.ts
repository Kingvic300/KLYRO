/**
 * Pay by phone number. A wallet links a Nigerian mobile number by entering a 6-digit code sent to
 * it by SMS (Termii). Codes are made here with crypto.randomInt, stored only as an HMAC with the
 * OTP pepper, expire after 10 minutes and allow 5 tries. Looking a number up needs a signed-in
 * Klyro wallet and is rate-limited, so the list of numbers cannot be scraped; the answer is the
 * wallet address and @username, never anything else about the person.
 */
import { createHmac } from 'node:crypto'
import type { Ctx } from '../../configuration/context'
import { ApiError, unavailable } from '../../exception/errors'

export const CODE_TTL_MIN = 10
export const MAX_ATTEMPTS = 5

/** +2348012345678 for 08012345678, 2348012345678, +234 801 234 5678 and the like; null if not a Nigerian mobile number. */
export function normalizePhone(input: string): string | null {
  const d = input.replace(/[\s()-]/g, '')
  const m = /^(?:\+?234|0)([789][01]\d{8})$/.exec(d)
  return m ? `+234${m[1]}` : null
}

/** 0801•••5678 */
export const maskPhone = (p: string) => `0${p.slice(4, 7)}•••${p.slice(-4)}`

export const digest = (pepper: string, id: string, code: string) => createHmac('sha256', pepper).update(`phone:${id}:${code}`).digest()

export async function sendSms(ctx: Ctx, to: string, text: string) {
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

