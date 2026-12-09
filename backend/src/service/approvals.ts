/**
 * Approving a computer's request on the phone, shared by every network: an approval is filed under
 * the prepared request's id, and whichever network submits that request records the outcome here,
 * so the computer only learns what the submit actually did.
 */
import type { Ctx } from '../configuration/context'

export const approvalKey = (id: string) => `st:appr:${id}`

export async function settleApproval(ctx: Ctx, prepId: string, out: { status: 'approved' | 'failed'; result?: unknown; error?: string }) {
  const id = await ctx.redis.get(`st:appr:prep:${prepId}`)
  if (!id) return
  const raw = await ctx.redis.get(approvalKey(id))
  if (!raw) return
  const ttl = await ctx.redis.ttl(approvalKey(id))
  await ctx.redis.set(approvalKey(id), JSON.stringify({ ...(JSON.parse(raw) as object), ...out }), 'EX', Math.max(120, ttl))
}
