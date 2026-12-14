/**
 * "Can I really cash this out?" A token's listed price times the amount held is not what selling it
 * would fetch. This estimates the sale from the money pooled behind the token and reads the warning
 * signs, all from CoinGecko's onchain data. An estimate, not a quote.
 */
import type { Ctx } from '../configuration/context'
import { ApiError } from '../exception/errors'
import { cached, gecko } from './market'

/** Regulated dollars (USDC, USDT): their issuers can mint and freeze by design, which is not a warning sign. */
const ISSUED_DOLLARS = new Set(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'])

interface Info {
  gt_score?: number | null
  holders?: { count?: number | null; distribution_percentage?: { top_10?: string | null } | null } | null
  mint_authority?: string | null
  freeze_authority?: string | null
  is_honeypot?: string | boolean | null
}
interface Pool {
  attributes: { reserve_in_usd: string | null; pool_created_at: string | null; volume_usd?: { h24?: string } }
}

export interface SellFacts {
  priceUsd: number
  paperUsd: number
  liquidityUsd: number
  volume24hUsd: number
  ageDays: number | null
  top10Pct: number | null
  holders: number | null
  mintable: boolean
  freezable: boolean
  honeypot: boolean
}
export type Verdict = 'sellable' | 'risky' | 'worthless'

/**
 * What a sale of `paperUsd` would fetch against `liquidityUsd` of pooled money, half of it on the
 * paying side: each unit sold moves the price down (constant product). Real routes can do better.
 */
export const estimateSale = (paperUsd: number, liquidityUsd: number) => {
  const side = liquidityUsd / 2
  return side > 0 && paperUsd > 0 ? (side * paperUsd) / (side + paperUsd) : 0
}

export function judge(f: SellFacts) {
  const estimateUsd = f.honeypot ? 0 : estimateSale(f.paperUsd, f.liquidityUsd)
  const lost = f.paperUsd > 0 ? 1 - estimateUsd / f.paperUsd : 1
  const warnings: string[] = []
  if (f.honeypot) warnings.push('Flagged as a honeypot: it can be bought but not sold.')
  if (f.freezable) warnings.push('Whoever made it can freeze your tokens.')
  if (f.mintable) warnings.push('More of it can be created at any time, which can crash the price.')
  if (f.liquidityUsd < 10_000) warnings.push('Very little money is pooled behind it.')
  if (lost > 0.05) warnings.push(`Selling your whole amount would move the price: you would lose about ${Math.round(lost * 100)}%.`)
  if (f.volume24hUsd < 1_000) warnings.push('Almost nobody traded it in the last day.')
  if (f.ageDays !== null && f.ageDays < 7) warnings.push('Its market is less than a week old.')
  if (f.top10Pct !== null && f.top10Pct > 50) warnings.push(`Ten wallets hold ${Math.round(f.top10Pct)}% of it.`)
  const verdict: Verdict = f.honeypot || lost > 0.8 || f.liquidityUsd < 500 ? 'worthless' : warnings.length ? 'risky' : 'sellable'
  return { estimateUsd, verdict, warnings }
}

export async function sellCheck(ctx: Ctx, mint: string, amount: number) {
  const facts = await cached(ctx, `mkt:sell:${mint}`, 120, async () => {
    const at = `/onchain/networks/solana/tokens/${mint}`
    const [token, pools, info] = await Promise.all([
      gecko<{ data: { attributes: { price_usd: string | null; total_reserve_in_usd: string | null; volume_usd?: { h24?: string } } } }>(ctx, at),
      gecko<{ data: Pool[] }>(ctx, `${at}/pools?page=1`),
      // Safety details are not there for every token; the rest still stands without them.
      gecko<{ data: { attributes: Info } }>(ctx, `${at}/info`).then((r) => r.data.attributes, () => null),
    ])
    const a = token.data.attributes
    const born = pools.data.map((p) => Date.parse(p.attributes.pool_created_at ?? '')).filter(Number.isFinite)
    const pct = info?.holders?.distribution_percentage?.top_10
    return {
      priceUsd: Number(a.price_usd ?? 0),
      liquidityUsd: Number(a.total_reserve_in_usd ?? 0),
      volume24hUsd: Number(a.volume_usd?.h24 ?? 0),
      ageDays: born.length ? Math.floor((Date.now() - Math.min(...born)) / 86_400_000) : null,
      top10Pct: pct == null ? null : Number(pct),
      holders: info?.holders?.count ?? null,
      mintable: !ISSUED_DOLLARS.has(mint) && info?.mint_authority === 'yes',
      freezable: !ISSUED_DOLLARS.has(mint) && info?.freeze_authority === 'yes',
      honeypot: info?.is_honeypot === true || info?.is_honeypot === 'yes',
      score: info?.gt_score ?? null,
      checked: !!info,
    }
  })
  if (!(facts.priceUsd > 0)) throw new ApiError(404, 'no_price', 'CoinGecko has no price for this token.')
  const paperUsd = amount * facts.priceUsd
  return { mint, amount, ...facts, paperUsd, ...judge({ ...facts, paperUsd }) }
}
