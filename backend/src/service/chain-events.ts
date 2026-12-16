import type { Ctx } from '../configuration/context'

/** One send on a chain Klyro has no other record of. Never fails the send it is recording. */
export async function chainEvent(ctx: Ctx, e: { chain: string; network?: string; wallet: string; from?: string; to?: string; asset?: string; amount?: string; txHash?: string | null; status: 'pending' | 'confirmed' | 'failed'; error?: string }) {
  await ctx.db
    .query('insert into chain_events (chain, network, wallet, from_address, to_address, asset, amount, tx_hash, status, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [e.chain, e.network ?? null, e.wallet, e.from ?? null, e.to ?? null, e.asset ?? null, e.amount ?? null, e.txHash ?? null, e.status, e.error?.slice(0, 500) ?? null])
    .catch((err: Error) => ctx.log.warn({ err: err.message, chain: e.chain }, 'could not record a chain event'))
}
