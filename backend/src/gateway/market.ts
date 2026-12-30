/**
 * Market data for portfolio, watchlist and net-worth history (CoinGecko, cached in Redis),
 * and watch-only balances on other chains through public RPCs. Nothing here signs anything.
 */
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { bad, unavailable } from '../exception/errors'
import { logCall } from './coingecko-log'
import { EVM_USDT } from '@klyro/sdk/verify/evm'
import { EXTRA_CHAINS, EXTRA_FORMATS, allEvmBalances, extraBalances, extraPing, isExtra, type ExtraChain } from './chains'
import { SuiGrpcClient } from '@mysten/sui/grpc'
import { normalizeStructTag } from '@mysten/sui/utils'

const SUI_TYPE = normalizeStructTag('0x2::sui::SUI')
let suiClient: SuiGrpcClient | null = null
const suiMainnet = () => (suiClient ??= new SuiGrpcClient({ network: 'mainnet', baseUrl: RPCS.sui }))

export const id = z.string().regex(/^[a-z0-9-]{1,60}$/)

/** Reads under way, per app (by its Redis client), so two apps in one process never share an answer. */
const underWay = new WeakMap<object, Map<string, Promise<unknown>>>()
/**
 * For values that are shown, never charged: answers at once with the last good copy and refreshes it behind
 * the answer once it is older than `fresh` seconds. Only a value older than `keep` seconds makes anyone wait, and `keep` 0 always waits.
 * Many asks at once share one upstream call. A quote or an order must read the live value instead.
 */
export async function shown<T>(ctx: Ctx, key: string, fresh: number, keep: number, fn: () => Promise<T>): Promise<T> {
  const k = `shown:${key}`
  const raw = await ctx.redis.get(k).catch(() => null)
  const hit = raw ? (JSON.parse(raw) as { at: number; v: T }) : null
  if (hit && Date.now() - hit.at < fresh * 1000) return hit.v
  const refreshing = underWay.get(ctx.redis) ?? new Map<string, Promise<unknown>>()
  underWay.set(ctx.redis, refreshing)
  let p = refreshing.get(k) as Promise<T> | undefined
  if (!p) {
    p = (async () => {
      const v = await fn()
      await ctx.redis.set(k, JSON.stringify({ at: Date.now(), v }), 'EX', keep || 120).catch(() => {})
      return v
    })().finally(() => refreshing.delete(k))
    refreshing.set(k, p)
  }
  if (!hit || !keep) return p
  p.catch((e: Error) => ctx.log.warn({ key, err: e.message }, 'background refresh failed; the last value is still shown'))
  return hit.v
}

export async function cached<T>(ctx: Ctx, key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const hit = await ctx.redis.get(key).catch(() => null)
  if (hit) return JSON.parse(hit) as T
  const v = await fn()
  await ctx.redis.set(key, JSON.stringify(v), 'EX', ttl).catch(() => {})
  return v
}

export async function gecko<T>(ctx: Ctx, path: string): Promise<T> {
  const get = (base: string, key?: Record<string, string>) => ctx.fetch(`${base}${path}`, { headers: { accept: 'application/json', ...key }, signal: AbortSignal.timeout(10_000) })
  const key = ctx.cfg.COINGECKO_API_KEY
  const t0 = Date.now()
  let tier: 'pro' | 'public' = 'pro'
  let r = key ? await get('https://pro-api.coingecko.com/api/v3', { 'x-cg-pro-api-key': key }).catch(() => null) : null
  // No key, or one that stopped working (it can expire): the public tier still answers.
  if (!r?.ok) {
    tier = 'public'
    r = await get(ctx.cfg.PRICE_API_URL)
  }
  void logCall(ctx, path, tier, r.status, Date.now() - t0)
  if (!r.ok) throw unavailable(`Price service answered ${r.status}.`, 'price_unavailable')
  return (await r.json()) as T
}

/* ---------------------------------------------------------------- other chains (watch-only) */

type CoreChain = 'stellar' | 'solana' | 'ethereum' | 'base' | 'starknet' | 'sui'
export type ChainId = CoreChain | ExtraChain
/** Every network Klyro reads, in rollout order (src/gateway/chains.ts). */
export const CHAIN_IDS: ChainId[] = ['stellar', 'solana', 'ethereum', 'base', 'starknet', 'sui', ...EXTRA_CHAINS]
const RPCS: Record<Exclude<CoreChain, 'stellar'>, string> = {
  solana: 'https://api.mainnet-beta.solana.com',
  ethereum: 'https://ethereum-rpc.publicnode.com',
  base: 'https://base-rpc.publicnode.com',
  starknet: 'https://starknet-rpc.publicnode.com',
  sui: 'https://fullnode.mainnet.sui.io:443',
}
const HORIZON = 'https://horizon.stellar.org'
const EVM_USDC: Record<'ethereum' | 'base', string> = { ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', base: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' }
const STARK_TOKENS = { ETH: '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7', STRK: '0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d' }
const STARK_BALANCE_OF = '0x2e4263afad30923c891518314c3c95dbe830a16874e8abc5777a9a20b54c76e'
const SUI_USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'

const CORE_FORMATS: Record<CoreChain, RegExp> = {
  stellar: /^[GC][A-Z2-7]{55}$/,
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  ethereum: /^0x[0-9a-fA-F]{40}$/,
  base: /^0x[0-9a-fA-F]{40}$/,
  starknet: /^0x[0-9a-fA-F]{1,64}$/,
  sui: /^0x[0-9a-fA-F]{64}$/,
}
export const validAddress = (chain: ChainId, a: string) => (isExtra(chain) ? EXTRA_FORMATS[chain](a) : CORE_FORMATS[chain].test(a))

async function jsonRpc(ctx: Ctx, url: string, method: string, params: unknown) {
  const r = await ctx.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) })
  const j = (await r.json()) as { result?: unknown; error?: { message: string } }
  if (j.error) throw new Error(j.error.message)
  return j.result
}
const units = (raw: bigint, decimals: number) => Number(raw) / 10 ** decimals

export type { Holding } from './chains'
import type { Holding } from './chains'

export async function chainBalances(ctx: Ctx, chain: ChainId, address: string): Promise<Holding[]> {
  if (!validAddress(chain, address)) throw bad(`That is not a ${chain} address.`, 'network_mismatch')
  if (isExtra(chain)) return extraBalances(ctx, chain, address)
  switch (chain) {
    case 'stellar': {
      const r = await ctx.fetch(`${HORIZON}/accounts/${address}`, { signal: AbortSignal.timeout(10_000) })
      if (r.status === 404) return []
      const j = (await r.json()) as { balances: { asset_type: string; asset_code?: string; balance: string }[] }
      return j.balances.flatMap((b) => (b.asset_type === 'native' ? [{ symbol: 'XLM', amount: Number(b.balance), coingeckoId: 'stellar' }] : b.asset_code === 'USDC' ? [{ symbol: 'USDC', amount: Number(b.balance), coingeckoId: 'usd-coin' }] : []))
    }
    case 'solana': {
      const r = (await jsonRpc(ctx, RPCS.solana, 'getBalance', [address])) as { value: number }
      return [{ symbol: 'SOL', amount: r.value / 1e9, coingeckoId: 'solana' }]
    }
    case 'ethereum':
    case 'base': {
      const token = (to: string) => jsonRpc(ctx, RPCS[chain], 'eth_call', [{ to, data: `0x70a08231${address.slice(2).toLowerCase().padStart(64, '0')}` }, 'latest']) as Promise<string>
      const [eth, usdc, usdt] = await Promise.all([
        jsonRpc(ctx, RPCS[chain], 'eth_getBalance', [address, 'latest']) as Promise<string>,
        token(EVM_USDC[chain]),
        token(EVM_USDT[chain === 'base' ? 8453 : 1]!),
      ])
      return [
        { symbol: 'ETH', amount: units(BigInt(eth), 18), coingeckoId: 'ethereum' },
        { symbol: 'USDC', amount: units(BigInt(usdc === '0x' ? 0 : usdc), 6), coingeckoId: 'usd-coin' },
        { symbol: 'USDT', amount: units(BigInt(usdt === '0x' ? 0 : usdt), 6), coingeckoId: 'tether' },
      ]
    }
    case 'starknet': {
      const out: Holding[] = []
      for (const [symbol, token] of Object.entries(STARK_TOKENS)) {
        try {
          const r = (await jsonRpc(ctx, RPCS.starknet, 'starknet_call', { request: { contract_address: token, entry_point_selector: STARK_BALANCE_OF, calldata: [address] }, block_id: 'latest' })) as string[]
          out.push({ symbol, amount: units(BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n), 18), coingeckoId: symbol === 'ETH' ? 'ethereum' : 'starknet' })
        } catch {
          out.push({ symbol, amount: 0, coingeckoId: symbol === 'ETH' ? 'ethereum' : 'starknet' })
        }
      }
      return out
    }
    case 'sui': {
      // Public full nodes dropped JSON-RPC: gRPC. Balances count coins and the address balance together.
      const { balances } = await suiMainnet().listBalances({ owner: address })
      return balances.flatMap((b) => {
        const t = normalizeStructTag(b.coinType)
        return t === SUI_TYPE ? [{ symbol: 'SUI', amount: units(BigInt(b.balance), 9), coingeckoId: 'sui' }] : t === normalizeStructTag(SUI_USDC) ? [{ symbol: 'USDC', amount: units(BigInt(b.balance), 6), coingeckoId: 'usd-coin' }] : []
      })
    }
  }
}

/** One 0x address on every EVM network at once. */
export function evmEverywhere(ctx: Ctx, address: string) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw bad('That is not an EVM (0x) address.', 'network_mismatch')
  return allEvmBalances(ctx, address, (c) => chainBalances(ctx, c, address))
}

export async function ping(ctx: Ctx, chain: ChainId) {
  const t = Date.now()
  try {
    if (chain === 'stellar') {
      const r = await ctx.fetch(HORIZON, { signal: AbortSignal.timeout(8_000) })
      const j = (await r.json()) as { history_latest_ledger: number; core_latest_ledger: number }
      return { chain, ok: r.ok && j.core_latest_ledger - j.history_latest_ledger < 10, latencyMs: Date.now() - t }
    }
    if (isExtra(chain)) {
      await extraPing(ctx, chain)
      return { chain, ok: true, latencyMs: Date.now() - t, degraded: Date.now() - t > 2_500 }
    }
    if (chain === 'sui') await suiMainnet().core.getChainIdentifier()
    else await jsonRpc(ctx, RPCS[chain], { solana: 'getHealth', ethereum: 'eth_blockNumber', base: 'eth_blockNumber', starknet: 'starknet_blockNumber' }[chain], [])
    const ms = Date.now() - t
    return { chain, ok: true, latencyMs: ms, degraded: ms > 2_500 }
  } catch (e) {
    return { chain, ok: false, latencyMs: Date.now() - t, error: (e as Error).message.slice(0, 100) }
  }
}

/** USD price of one coin (cached 60 s); null when the price service is down. */
export async function usdPrice(ctx: Ctx, coin: string): Promise<number | null> {
  if (coin === 'usd-coin') return 1
  try {
    const v = await cached(ctx, `mkt:p:${coin}`, 60, () => gecko<Record<string, { usd: number }>>(ctx, `/simple/price?ids=${coin}&vs_currencies=usd`))
    const p = v[coin]?.usd
    if (p) await ctx.redis.set(`mkt:last:${coin}`, String(p), 'EX', 7 * 86_400).catch(() => {})
    return p ?? null
  } catch {
    // XLM has a native fallback: the mid price of XLM/USDC on Stellar's own DEX.
    if (coin === 'stellar') {
      const dex = await xlmFromDex(ctx)
      if (dex) return dex
    }
    const last = await ctx.redis.get(`mkt:last:${coin}`).catch(() => null)
    return last ? Number(last) : null
  }
}

export async function xlmFromDex(ctx: Ctx): Promise<number | null> {
  try {
    const r = await ctx.fetch(`${HORIZON}/order_book?selling_asset_type=native&buying_asset_type=credit_alphanum4&buying_asset_code=USDC&buying_asset_issuer=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN&limit=1`, { signal: AbortSignal.timeout(8_000) })
    const j = (await r.json()) as { bids: { price: string }[]; asks: { price: string }[] }
    const bid = Number(j.bids[0]?.price)
    const ask = Number(j.asks[0]?.price)
    return bid > 0 && ask > 0 ? (bid + ask) / 2 : null
  } catch {
    return null
  }
}
