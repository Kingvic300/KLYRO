/** Counts sponsored transactions per chain per day, which the treasury uses to share out gas money. */
import type { Ctx } from '../../configuration/context'

const day = (d = new Date()) => d.toISOString().slice(0, 10)
const key = (chain: string, d: string) => `treasury:ops:${chain}:${d}`

/** Counts one sponsored transaction on `chain` (EVM networks, Sui), for the treasury's shares. Never throws. */
export async function countOp(ctx: Ctx, chain: string) {
  const k = key(chain, day())
  await ctx.redis.multi().incr(k).expire(k, 100 * 86_400).exec().catch(() => {})
}

/** Sponsored transactions per chain over the last `days` days. Stellar's come from its own activity records. */
export async function opsOver(ctx: Ctx, chains: string[], days: number): Promise<Record<string, number>> {
  const dates = Array.from({ length: days }, (_, i) => day(new Date(Date.now() - i * 86_400_000)))
  const out: Record<string, number> = {}
  for (const c of chains) {
    if (c === 'stellar') {
      const { rows } = await ctx.db.query<{ n: string }>(`select count(*) as n from stellar_events where status = 'confirmed' and tx_hash is not null and at > now() - make_interval(days => $1)`, [days])
      out[c] = Number(rows[0]?.n ?? 0)
      continue
    }
    const vals = await ctx.redis.mget(...dates.map((d) => key(c, d)))
    out[c] = vals.reduce((s, v) => s + Number(v ?? 0), 0)
  }
  return out
}
