/** Sends from the wallet's own Base, Monad, Ethereum and Sui accounts: recorded here, and listed for its history. */
import type { Hex } from 'viem'
import type { Ctx } from '../configuration/context'
import { evmNet, operationResult, publicClient, wentThrough } from '../gateway/evm-wallet'

/** One send on a chain Klyro has no other record of. Never fails the send it is recording. */
export async function chainEvent(ctx: Ctx, e: { chain: string; network?: string; wallet: string; from?: string; to?: string; asset?: string; amount?: string; txHash?: string | null; /** An operation a bundler took, to look it up by while its transaction is not known. */ opHash?: string | null; status: 'pending' | 'confirmed' | 'failed'; error?: string }) {
  await ctx.db
    .query('insert into chain_events (chain, network, wallet, from_address, to_address, asset, amount, tx_hash, status, error, op_hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [e.chain, e.network ?? null, e.wallet, e.from ?? null, e.to ?? null, e.asset ?? null, e.amount ?? null, e.txHash || null, e.status, e.error?.slice(0, 500) ?? null, e.opHash ?? null])
    .catch((err: Error) => ctx.log.warn({ err: err.message, chain: e.chain }, 'could not record a chain event'))
}

interface Sent {
  id: string
  network: string
  to_address: string
  asset: string
  amount: string
  tx_hash: string | null
  op_hash: string | null
  status: 'pending' | 'confirmed' | 'failed'
  at: Date
  /** A claim link's state, when the money went into one. */
  link: 'open' | 'claimed' | 'cancelled' | 'preparing' | null
}

/** A send that was still waiting when it was recorded: asks the network how it ended. Unknown stays pending. */
async function settled(ctx: Ctx, r: Sent): Promise<Sent> {
  const n = evmNet(ctx, r.network)
  if (r.status !== 'pending' || !n) return r
  if (r.op_hash) {
    const end = await operationResult(n, r.op_hash as Hex)
    if (!end) return r
    const status = end.success ? 'confirmed' : 'failed'
    await ctx.db.query(`update chain_events set status = $2, tx_hash = $3 where id = $1 and status = 'pending'`, [r.id, status, end.hash])
    return { ...r, status, tx_hash: end.hash }
  }
  if (!r.tx_hash) return r
  const receipt = await publicClient(n).getTransactionReceipt({ hash: r.tx_hash as Hex }).catch(() => null)
  if (!receipt) return r
  const status = wentThrough(receipt) ? 'confirmed' : 'failed'
  await ctx.db.query(`update chain_events set status = $2 where id = $1 and status = 'pending'`, [r.id, status])
  return { ...r, status }
}

/**
 * The wallet's latest sends to someone on those networks, newest first. Left out: a payment to a swap's one-time address (the swap
 * has its own line), and anything with no recipient (a move to the wallet's own Stellar account, a new recovery code).
 */
export async function sendsOf(ctx: Ctx, wallet: string) {
  const { rows } = await ctx.db.query<Sent>(
    `select e.id::text, coalesce(e.network, e.chain) as network, e.to_address, e.asset, e.amount, e.tx_hash, e.op_hash, e.status, e.at, coalesce(l.status, x.status) as link from chain_events e
      left join sui_links l on l.wallet = e.wallet and l.key = lower(e.to_address)
      left join evm_links x on x.wallet = e.wallet and x.address = lower(e.to_address)
      where e.wallet = $1 and e.to_address is not null and e.asset is not null and e.amount is not null and lower(e.to_address) is distinct from lower(e.from_address)
        and not exists (select 1 from bridge_orders b where b.address = $1 and lower(b.deposit_address) = lower(e.to_address))
        and not exists (select 1 from bridge_in_orders b where b.address = $1 and lower(b.deposit_address) = lower(e.to_address))
      order by e.id desc limit 100`,
    [wallet],
  )
  const items = await Promise.all(rows.map((r) => settled(ctx, r)))
  return {
    items: items.map((r) => {
      const evm = evmNet(ctx, r.network)
      const sui = r.network === 'mainnet' || r.network === 'testnet'
      return {
        id: r.id,
        network: evm?.name ?? (sui ? 'Sui' : r.network),
        to: r.to_address,
        asset: r.asset,
        amount: r.amount,
        tx: r.tx_hash,
        status: r.status,
        at: r.at.toISOString(),
        ...(r.link ? { link: r.link } : {}),
        explorer: !r.tx_hash ? null : evm ? `${evm.explorer}/tx/${r.tx_hash}` : sui ? `https://suiscan.xyz/${r.network}/tx/${r.tx_hash}` : null,
      }
    }),
  }
}
