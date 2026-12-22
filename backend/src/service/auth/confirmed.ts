/**
 * "Confirmed just now": a sign-in lasts 30 days, which is too long to trust for a change that moves where people's
 * money goes. Those routes need a sign-in made with the passkey in the last few minutes; the app asks again when told
 * `confirm_identity`.
 */
import { createHash } from 'node:crypto'
import type { Ctx } from '../../configuration/context'
import { ApiError } from '../../exception/errors'

const SECONDS = 300
const key = (token: string) => `st:fresh:${createHash('sha256').update(token).digest('hex')}`

export const markConfirmed = (ctx: Ctx, token: string) => ctx.redis.set(key(token), '1', 'EX', SECONDS)

export async function isConfirmed(ctx: Ctx, authorization: string | undefined) {
  const token = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1]
  return !!token && (await ctx.redis.exists(key(token))) === 1
}

export async function assertConfirmed(ctx: Ctx, authorization: string | undefined) {
  if (!(await isConfirmed(ctx, authorization))) throw new ApiError(403, 'confirm_identity', 'Confirm it’s you with your fingerprint or face first.')
}
