/**
 * What a Solana address holds, priced by CoinGecko: its token accounts are read from Solana, and every
 * mint (long-tail ones included) is looked up in CoinGecko's onchain data.
 */
import type { Ctx } from '../configuration/context'
import { unavailable } from '../exception/errors'
import { cached, gecko } from './market'

const RPC = 'https://api.mainnet-beta.solana.com'
const PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']
export const WSOL = 'So11111111111111111111111111111111111111112'
/** Below this much pooled money, a quoted price is not something you could sell at. */
export const THIN_USD = 10_000
/** Mints looked up per request, and how many requests: enough for a real wallet, bounded for a spam one. */
const BATCH = 30
const MAX_MINTS = 90

export async function solanaRpc<T>(ctx: Ctx, method: string, params: unknown[]): Promise<T> {
  const r = await ctx.fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) }).catch(() => null)
  const j = r?.ok ? ((await r.json().catch(() => null)) as { result?: T } | null) : null
  if (j?.result === undefined) throw unavailable('Solana did not answer. Try again in a moment.', 'solana_unavailable')
  return j.result
}

/** Mint → amount held, plus native SOL under wrapped SOL's mint. NFTs (no decimals) are left out. */
async function holdings(ctx: Ctx, owner: string) {
  const [sol, ...accounts] = await Promise.all([
    solanaRpc<{ value: number }>(ctx, 'getBalance', [owner]),
    ...PROGRAMS.map((programId) => solanaRpc<{ value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null; decimals: number } } } } } }[] }>(ctx, 'getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }])),
  ])
  const out = new Map<string, number>()
  if (sol.value > 0) out.set(WSOL, sol.value / 1e9)
  for (const a of accounts.flatMap((x) => x.value)) {
    const { mint, tokenAmount } = a.account.data.parsed.info
    if (tokenAmount.decimals > 0 && tokenAmount.uiAmount) out.set(mint, (out.get(mint) ?? 0) + tokenAmount.uiAmount)
  }
  return out
}

interface Token {
  attributes: { address: string; name: string; symbol: string; image_url: string | null; coingecko_coin_id: string | null; price_usd: string | null; total_reserve_in_usd: string | null }
  relationships?: { top_pools?: { data: { id: string }[] } }
}
interface Pool {
  id: string
  attributes: { price_change_percentage?: { h24?: string } }
  relationships?: { base_token?: { data: { id: string } } }
}

export interface SolanaToken {
  mint: string
  symbol: string
  name: string
  image: string | null
  coinId: string | null
  /** The pool its price chart comes from, when it has no CoinGecko coin. */
  pool: string | null
  amount: number
  usd: number
  value: number
  change24h: number | null
  thin: boolean
}

async function describe(ctx: Ctx, mints: string[]) {
  const tokens: Token[] = []
  const pools = new Map<string, Pool>()
  for (let i = 0; i < mints.length; i += BATCH) {
    const j = await gecko<{ data: Token[]; included?: Pool[] }>(ctx, `/onchain/networks/solana/tokens/multi/${mints.slice(i, i + BATCH).join(',')}?include=top_pools`)
    tokens.push(...j.data)
    for (const p of j.included ?? []) pools.set(p.id, p)
  }
  return { tokens, pools }
}

export async function solanaPortfolio(ctx: Ctx, owner: string) {
  return cached(ctx, `mkt:sol:${owner}`, 60, async () => {
    const held = await holdings(ctx, owner)
    // SOL first, so a wallet full of spam never pushes it past the limit.
    const mints = [...held.keys()].sort((a, b) => Number(b === WSOL) - Number(a === WSOL)).slice(0, MAX_MINTS)
    const { tokens, pools } = mints.length ? await describe(ctx, mints) : { tokens: [], pools: new Map<string, Pool>() }
    // Listed coins have a market-wide 24h change; the rest use their own pool's.
    const ids = [...new Set(tokens.map((t) => t.attributes.coingecko_coin_id).filter((x): x is string => !!x))]
    if (held.has(WSOL)) ids.push('solana')
    const market = ids.length ? await gecko<Record<string, { usd?: number; usd_24h_change?: number }>>(ctx, `/simple/price?ids=${ids.join(',')}&vs_currencies=usd&include_24hr_change=true`).catch(() => ({}) as Record<string, { usd?: number; usd_24h_change?: number }>) : {}

    const list: SolanaToken[] = []
    for (const t of tokens) {
      const a = t.attributes
      const native = a.address === WSOL
      const coinId = native ? 'solana' : a.coingecko_coin_id
      const usd = Number((native ? market.solana?.usd : undefined) ?? a.price_usd ?? 0)
      const amount = held.get(a.address)
      if (!amount || !(usd > 0)) continue
      // Only a pool where this token is the one being priced gives its change, not its partner's.
      const pool = (t.relationships?.top_pools?.data ?? []).map((p) => pools.get(p.id)).find((p) => p?.relationships?.base_token?.data.id === `solana_${a.address}`)
      const change = (coinId ? market[coinId]?.usd_24h_change : undefined) ?? (pool ? Number(pool.attributes.price_change_percentage?.h24) : NaN)
      list.push({
        mint: a.address,
        symbol: native ? 'SOL' : a.symbol,
        name: native ? 'Solana' : a.name,
        image: a.image_url?.startsWith('https://') ? a.image_url : null,
        coinId,
        pool: coinId ? null : (pool?.id.replace(/^solana_/, '') ?? null),
        amount,
        usd,
        value: amount * usd,
        change24h: Number.isFinite(change) ? change : null,
        thin: !coinId && Number(a.total_reserve_in_usd ?? 0) < THIN_USD,
      })
    }
    list.sort((a, b) => Number(a.thin) - Number(b.thin) || b.value - a.value)
    const solid = list.filter((t) => !t.thin)
    return {
      address: owner,
      tokens: list,
      totalUsd: solid.reduce((n, t) => n + t.value, 0),
      dayChangeUsd: solid.reduce((n, t) => n + (t.change24h === null || t.change24h <= -100 ? 0 : t.value - t.value / (1 + t.change24h / 100)), 0),
      /** Mints CoinGecko has no price for, and any past the limit. */
      unpriced: held.size - list.length,
    }
  })
}

/** 30 daily prices of a token with no CoinGecko coin, from its pool. */
export async function solanaPoolHistory(ctx: Ctx, pool: string, mint: string) {
  return cached(ctx, `mkt:solh:${pool}:${mint}`, 900, async () => {
    const j = await gecko<{ data: { attributes: { ohlcv_list: number[][] } } }>(ctx, `/onchain/networks/solana/pools/${pool}/ohlcv/day?limit=30&currency=usd&token=${mint}`)
    return { prices: j.data.attributes.ohlcv_list.map(([t, , , , close]) => [t * 1000, close] as [number, number]).reverse() }
  })
}
