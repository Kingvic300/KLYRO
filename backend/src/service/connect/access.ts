/**
 * Developer access by invitation (like Linq's): a developer applies, Klyro staff review the request
 * (a signed-in staff member), and an approved applicant receives a one-time invite code by email. Entering
 * the code in the developer console unlocks it for that Klyro wallet: only then can it create apps.
 * Codes are stored hashed, expire after 30 days and work once.
 */
import { createHash, randomInt } from 'node:crypto'
import type { Ctx } from '../../configuration/context'

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O or 1/I
export const newCode = () => `KLY-${Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}-${Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`
export const hashCode = (c: string) => createHash('sha256').update(c.trim().toUpperCase()).digest('hex')

/** Whether this Klyro wallet may use the developer console. */
export async function isDeveloper(ctx: Ctx, address: string) {
  return !!(await ctx.db.query('select 1 from dev_accounts where address = $1', [address])).rowCount
}

export const view = (r: Record<string, any>) => ({
  id: r.id,
  name: r.name,
  company: r.company,
  email: r.email,
  website: r.website,
  useCase: r.use_case,
  volume: r.volume,
  status: r.status,
  note: r.note,
  createdAt: r.created_at,
  reviewedAt: r.reviewed_at,
  redeemedAt: r.redeemed_at,
})

export async function mail(ctx: Ctx, to: string, m: { subject: string; text: string; html?: string }) {
  if (!ctx.email) return false
  return ctx.email.send({ to, ...m }).then(
    () => true,
    (e: Error) => (ctx.log.warn({ err: e.message }, 'developer access email failed'), false),
  )
}

/** Public application and staff review, mounted at /v1/connect. */

/** Redeeming an invite code for a Klyro wallet, mounted inside /v1/stellar behind the passkey sign-in. */

