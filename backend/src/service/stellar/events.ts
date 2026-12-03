import type { Ctx } from '../../configuration/context'

/** One line on a Stellar wallet's timeline. */
export async function event(ctx: Ctx, e: { address: string; kind: string; title: string; detail?: unknown; txHash?: string | null; status?: 'pending' | 'confirmed' | 'failed'; ipHash?: string }) {
  await ctx.db.query('insert into stellar_events (address, kind, title, detail, tx_hash, status, ip_hash) values ($1,$2,$3,$4,$5,$6,$7)', [
    e.address,
    e.kind,
    e.title,
    e.detail === undefined ? null : JSON.stringify(e.detail),
    e.txHash ?? null,
    e.status ?? 'confirmed',
    e.ipHash ?? null,
  ])
}
