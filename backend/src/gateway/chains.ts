/**
 * Watch-only networks added in rollout order (docs/CROSS_CHAIN_SETTLEMENT_PLAN.md, "Networks"):
 *   1. Bitcoin    2. BNB Smart Chain, Tron, Arbitrum, Polygon, Optimism, Avalanche, Aptos
 * Klyro only reads balances here, through public endpoints with no key: it holds no keys and
 * cannot send on these networks. Every source was checked live before it was added.
 */
import type { Address } from 'viem'
import { EVM_USDT } from '@klyro/sdk/verify/evm'
import { balancesOn, evmNet } from './evm-wallet'
import { createHash } from 'node:crypto'
import type { Ctx } from '../configuration/context'

export const EXTRA_CHAINS = ['bitcoin', 'bnb', 'tron', 'arbitrum', 'polygon', 'optimism', 'avalanche', 'aptos', 'monad'] as const
export type ExtraChain = (typeof EXTRA_CHAINS)[number]
export const isExtra = (c: string): c is ExtraChain => (EXTRA_CHAINS as readonly string[]).includes(c)

export interface Holding {
  symbol: string
  amount: number
  coingeckoId: string
  /** Set when one address is read on several networks at once (`evm`). */
  network?: string
}

/* ---------------------------------------------------------------- address checks (with checksums) */

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const sha = (b: Buffer) => createHash('sha256').update(b).digest()

/** Base58Check payload (version byte included), or null when the checksum is wrong. */
export function base58check(s: string): Buffer | null {
  let n = 0n
  for (const ch of s) {
    const i = B58.indexOf(ch)
    if (i < 0) return null
    n = n * 58n + BigInt(i)
  }
  let hex = n.toString(16)
  if (hex.length % 2) hex = '0' + hex
  const lead = s.match(/^1*/)![0].length
  const raw = Buffer.concat([Buffer.alloc(lead), n ? Buffer.from(hex, 'hex') : Buffer.alloc(0)])
  if (raw.length < 5) return null
  const body = raw.subarray(0, -4)
  return sha(sha(body)).subarray(0, 4).equals(raw.subarray(-4)) ? body : null
}

const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
function polymod(v: number[]) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
  let chk = 1
  for (const x of v) {
    const top = chk >>> 25
    chk = ((chk & 0x1ffffff) << 5) ^ x
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]
  }
  return chk >>> 0
}
/** A mainnet segwit address (bc1…): Bech32 for v0, Bech32m for v1+ (BIP-173, BIP-350). */
function segwit(a: string) {
  const s = a.toLowerCase()
  if (a !== s && a !== a.toUpperCase()) return false
  if (!/^bc1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{8,87}$/.test(s)) return false
  const data = [...s.slice(3)].map((c) => BECH.indexOf(c))
  const hrp = [...'bc'].map((c) => c.charCodeAt(0))
  const pm = polymod([...hrp.map((c) => c >> 5), 0, ...hrp.map((c) => c & 31), ...data])
  const version = data[0]
  if (version > 16) return false
  if (pm !== (version === 0 ? 1 : 0x2bc830a3)) return false
  const bytes = Math.floor(((data.length - 7) * 5) / 8)
  return version === 0 ? bytes === 20 || bytes === 32 : bytes >= 2 && bytes <= 40
}

const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/
export const EXTRA_FORMATS: Record<ExtraChain, (a: string) => boolean> = {
  bitcoin: (a) => segwit(a) || (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a) && [0x00, 0x05].includes(base58check(a)?.[0] ?? -1) && base58check(a)!.length === 21),
  tron: (a) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) && base58check(a)?.[0] === 0x41 && base58check(a)!.length === 21,
  aptos: (a) => /^0x[0-9a-fA-F]{1,64}$/.test(a),
  bnb: (a) => EVM_ADDR.test(a),
  arbitrum: (a) => EVM_ADDR.test(a),
  monad: (a) => EVM_ADDR.test(a),
  polygon: (a) => EVM_ADDR.test(a),
  optimism: (a) => EVM_ADDR.test(a),
  avalanche: (a) => EVM_ADDR.test(a),
}

/* ---------------------------------------------------------------- balances */

type EvmChain = 'bnb' | 'arbitrum' | 'polygon' | 'optimism' | 'avalanche' | 'monad'
/** Native coin and USDC per EVM network. Decimals read from each USDC contract (BNB's is 18). */
export const EVM: Record<EvmChain, { name: string; rpc: string; native: { symbol: string; gecko: string }; usdc: { address: string; decimals: number; symbol: string } }> = {
  bnb: { name: 'BNB Smart Chain', rpc: 'https://bsc-rpc.publicnode.com', native: { symbol: 'BNB', gecko: 'binancecoin' }, usdc: { address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', decimals: 18, symbol: 'USDC (Binance-Peg)' } },
  arbitrum: { name: 'Arbitrum One', rpc: 'https://arbitrum-one-rpc.publicnode.com', native: { symbol: 'ETH', gecko: 'ethereum' }, usdc: { address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6, symbol: 'USDC' } },
  polygon: { name: 'Polygon PoS', rpc: 'https://polygon-bor-rpc.publicnode.com', native: { symbol: 'POL', gecko: 'polygon-ecosystem-token' }, usdc: { address: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', decimals: 6, symbol: 'USDC' } },
  optimism: { name: 'Optimism', rpc: 'https://optimism-rpc.publicnode.com', native: { symbol: 'ETH', gecko: 'ethereum' }, usdc: { address: '0x0b2c639c533813f4aa9d7837caf62653d097ff85', decimals: 6, symbol: 'USDC' } },
  // Circle's native USDC on Monad mainnet (chain 143): symbol and 6 decimals read on-chain 2026-12-11.
  monad: { name: 'Monad', rpc: 'https://rpc.monad.xyz', native: { symbol: 'MON', gecko: 'monad' }, usdc: { address: '0x754704bc059f8c67012fed69bc8a327a5aafb603', decimals: 6, symbol: 'USDC' } },
  avalanche: { name: 'Avalanche C-Chain', rpc: 'https://avalanche-c-chain-rpc.publicnode.com', native: { symbol: 'AVAX', gecko: 'avalanche-2' }, usdc: { address: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e', decimals: 6, symbol: 'USDC' } },
}
/** Tether on the same networks. BNB Chain's has 18 decimals, like its USDC. */
const USDT: Record<EvmChain, { address: string; decimals: number }> = {
  bnb: { address: '0x55d398326f99059ff775485246999027b3197955', decimals: 18 },
  arbitrum: { address: EVM_USDT[42161]!, decimals: 6 },
  polygon: { address: EVM_USDT[137]!, decimals: 6 },
  optimism: { address: EVM_USDT[10]!, decimals: 6 },
  monad: { address: EVM_USDT[143]!, decimals: 6 },
  avalanche: { address: EVM_USDT[43114]!, decimals: 6 },
}
const TRON_RPC = 'https://tron-evm-rpc.publicnode.com'
const TRON_USDT = '0xa614f803b6fd780986a42c78ec9c7f77e6ded13c' // TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t
const MEMPOOL = 'https://mempool.space/api'
const APTOS = 'https://fullnode.mainnet.aptoslabs.com/v1'
const APTOS_USDC = '0xbae207659db88bea0cbead6da0ed00aac12edcdda169e591cd41c94180b46f3b'

async function rpc(ctx: Ctx, url: string, method: string, params: unknown, timeoutMs = 10_000): Promise<string> {
  const r = await ctx.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs) })
  const j = (await r.json()) as { result?: string; error?: { message: string } }
  if (j.error || j.result === undefined) throw new Error(j.error?.message ?? `${method} gave no result`)
  return j.result
}
const big = (hex: string) => BigInt(!hex || hex === '0x' ? 0 : hex)
const units = (raw: bigint, decimals: number) => Number(raw) / 10 ** decimals
const balanceOf = (holder: string) => `0x70a08231${holder.replace(/^0x/, '').toLowerCase().padStart(64, '0')}`

/** Last good read per network and address: a slow or failing RPC shows its last balance instead of delaying or dropping the list. */
const lastEvm = new Map<string, { at: number; h: Holding[] }>()
const inflightEvm = new Map<string, Promise<Holding[]>>()

/** How long a read stays good. Base, Monad and Injective are where Klyro accounts receive money, so a deposit must show quickly; the others are only watched. */
const evmFreshMs = (chain: EvmChain | 'ethereum' | 'base' | 'injective') => (['base', 'monad', 'injective', 'ethereum', 'arbitrum', 'optimism'].includes(chain) ? 4_000 : 30_000)

function evmBalances(ctx: Ctx, chain: EvmChain, address: string): Promise<Holding[]> {
  const c = EVM[chain]
  return sharedEvmRead(chain, address, async () => {
    const token = (to: string) => rpc(ctx, c.rpc, 'eth_call', [{ to, data: balanceOf(address) }, 'latest'], 4_000)
    const [native, usdc, usdt] = await Promise.all([rpc(ctx, c.rpc, 'eth_getBalance', [address, 'latest'], 4_000), token(c.usdc.address), token(USDT[chain].address)])
    return [
      { symbol: c.native.symbol, amount: units(big(native), 18), coingeckoId: c.native.gecko },
      { symbol: c.usdc.symbol, amount: units(big(usdc), c.usdc.decimals), coingeckoId: 'usd-coin' },
      { symbol: chain === 'bnb' ? 'USDT (Binance-Peg)' : 'USDT', amount: units(big(usdt), USDT[chain].decimals), coingeckoId: 'tether' },
    ]
  })
}

/** The next read of this address asks the networks again: its balance just changed. The last good read stays, for when a network fails, and a read already under way may be older than the change, so it is not shared. */
export function forgetEvm(address: string) {
  const mine = (k: string) => k.endsWith(`:${address.toLowerCase()}`)
  for (const [k, v] of lastEvm) if (mine(k)) lastEvm.set(k, { ...v, at: 0 })
  for (const k of inflightEvm.keys()) if (mine(k)) inflightEvm.delete(k)
}

async function sharedEvmRead(chain: EvmChain | 'ethereum' | 'base' | 'injective', address: string, read: () => Promise<Holding[]>): Promise<Holding[]> {
  const key = `${chain}:${address.toLowerCase()}`
  const hit = lastEvm.get(key)
  if (hit && Date.now() - hit.at < evmFreshMs(chain)) return hit.h
  // Shared read per network and address; a slow RPC keeps running in the background and fills the cache for the next ask.
  let p = inflightEvm.get(key)
  if (!p) {
    const mine: Promise<Holding[]> = read()
      .then((h) => {
        if (inflightEvm.get(key) === mine) lastEvm.set(key, { at: Date.now(), h })
        return h
      })
      .finally(() => {
        if (inflightEvm.get(key) === mine) inflightEvm.delete(key)
      })
    p = mine
    inflightEvm.set(key, p)
  }
  const wait = new Promise<Holding[]>((_, no) => setTimeout(() => no(new Error(`${chain} is slow`)), 2_500))
  try {
    return await Promise.race([p, wait])
  } catch (e) {
    if (hit) return hit.h
    throw e
  }
}

async function aptosView(ctx: Ctx, fn: string, typeArgs: string[], args: string[]) {
  const r = await ctx.fetch(`${APTOS}/view`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ function: fn, type_arguments: typeArgs, arguments: args }), signal: AbortSignal.timeout(10_000) })
  if (!r.ok) throw new Error(`Aptos answered ${r.status}`)
  return ((await r.json()) as string[])[0]
}

export async function extraBalances(ctx: Ctx, chain: ExtraChain, address: string): Promise<Holding[]> {
  switch (chain) {
    case 'bitcoin': {
      const r = await ctx.fetch(`${MEMPOOL}/address/${address}`, { signal: AbortSignal.timeout(10_000) })
      if (!r.ok) throw new Error(`mempool.space answered ${r.status}`)
      const j = (await r.json()) as Record<'chain_stats' | 'mempool_stats', { funded_txo_sum: number; spent_txo_sum: number }>
      // Confirmed plus unconfirmed, as wallets show it.
      const sats = j.chain_stats.funded_txo_sum - j.chain_stats.spent_txo_sum + j.mempool_stats.funded_txo_sum - j.mempool_stats.spent_txo_sum
      return [{ symbol: 'BTC', amount: sats / 1e8, coingeckoId: 'bitcoin' }]
    }
    case 'tron': {
      const hex = `0x${base58check(address)!.subarray(1).toString('hex')}`
      const [trx, usdt] = await Promise.all([rpc(ctx, TRON_RPC, 'eth_getBalance', [hex, 'latest']), rpc(ctx, TRON_RPC, 'eth_call', [{ to: TRON_USDT, data: balanceOf(hex) }, 'latest'])])
      return [
        { symbol: 'TRX', amount: units(big(trx), 6), coingeckoId: 'tron' },
        { symbol: 'USDT', amount: units(big(usdt), 6), coingeckoId: 'tether' },
      ]
    }
    case 'aptos': {
      const [apt, usdc] = await Promise.all([
        aptosView(ctx, '0x1::coin::balance', ['0x1::aptos_coin::AptosCoin'], [address]).catch(() => '0'), // an account that never received APT has no store
        aptosView(ctx, '0x1::primary_fungible_store::balance', ['0x1::fungible_asset::Metadata'], [address, APTOS_USDC]),
      ])
      return [
        { symbol: 'APT', amount: units(BigInt(apt), 8), coingeckoId: 'aptos' },
        { symbol: 'USDC', amount: units(BigInt(usdc), 6), coingeckoId: 'usd-coin' },
      ]
    }
    default:
      return evmBalances(ctx, chain, address)
  }
}

/** One 0x address on every EVM network Klyro reads, nonzero holdings only, each labelled with its network. */
export async function allEvmBalances(ctx: Ctx, address: string, core: (chain: 'ethereum' | 'base') => Promise<Holding[]>) {
  // Injective is read only where wallets are switched on there.
  const inj = ctx.cfg.EVM_WALLETS_ENABLED ? evmNet(ctx, 'injective') : null
  const names: Record<string, string> = { ethereum: 'Ethereum', base: 'Base', ...Object.fromEntries(Object.entries(EVM).map(([k, v]) => [k, v.name])), ...(inj ? { injective: inj.name } : {}) }
  const all = await Promise.allSettled([
    ...(['ethereum', 'base'] as const).map((c) => sharedEvmRead(c, address, () => core(c)).then((h) => h.map((x) => ({ ...x, network: names[c] })))),
    ...(Object.keys(EVM) as EvmChain[]).map((c) => evmBalances(ctx, c, address).then((h) => h.map((x) => ({ ...x, network: names[c] })))),
    ...(inj
      ? [
          sharedEvmRead('injective', address, async () => {
            const b = await balancesOn(inj, address as Address)
            return [{ symbol: 'INJ', amount: units(b.native, 18), coingeckoId: inj.native.gecko }, { symbol: 'USDC', amount: units(b.usdc, 6), coingeckoId: 'usd-coin' }]
          }).then((h) => h.map((x) => ({ ...x, network: inj.name }))),
        ]
      : []),
  ])
  if (all.every((r) => r.status === 'rejected')) throw new Error('No EVM network answered.')
  return {
    holdings: all.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).filter((h) => h.amount > 0),
    unavailable: all.flatMap((r, i) => (r.status === 'rejected' ? [Object.values(names)[i]] : [])),
  }
}

export async function extraPing(ctx: Ctx, chain: ExtraChain) {
  if (chain === 'bitcoin') {
    const r = await ctx.fetch(`${MEMPOOL}/blocks/tip/height`, { signal: AbortSignal.timeout(8_000) })
    if (!r.ok) throw new Error(`mempool.space answered ${r.status}`)
    return
  }
  if (chain === 'aptos') {
    const r = await ctx.fetch(APTOS, { signal: AbortSignal.timeout(8_000) })
    if (!r.ok) throw new Error(`Aptos answered ${r.status}`)
    return
  }
  await rpc(ctx, chain === 'tron' ? TRON_RPC : EVM[chain].rpc, 'eth_blockNumber', [])
}
