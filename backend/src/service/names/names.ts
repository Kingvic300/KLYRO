/**
 * .sol name resolution through the SPL Name Service on mainnet (names only exist there).
 * Cached 1 hour in Redis; unregistered names 5 minutes. When the RPC fails, the last known
 * answer is returned marked stale; with none, the request fails. Owners of tokenized
 * (NFT-wrapped) domains resolve to the wrapper's escrow, not the holder.
 */
import { findProgramAddress } from '@klyro/sdk'
import { base58, base64 } from '@scure/base'
import type { Ctx } from '../../configuration/context'
import { sha256 } from '../../utils/encoding'
import { ApiError, bad } from '../../exception/errors'

const NAME_PROGRAM = 'namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX'
const SOL_TLD = '58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx'
export const NAME_TTL = 3600
const NEGATIVE_TTL = 300
const STALE_TTL = 7 * 24 * 3600

export interface NameResult {
  name: string
  owner: string | null
  registered: boolean
  source: 'sns'
  checkedAt: string
  cached: boolean
  stale: boolean
}

export function normalizeName(input: string) {
  const n = input.trim().toLowerCase().replace(/\.sol$/, '')
  if (!/^[a-z0-9_-]{1,63}$/.test(n)) throw bad('Not a supported .sol name (letters, digits, - and _ only).', 'invalid_request')
  return n
}

export function nameAccount(label: string) {
  return findProgramAddress([sha256('SPL Name Service' + label), new Uint8Array(32), base58.decode(SOL_TLD)], NAME_PROGRAM)[0]
}

async function cacheGet(ctx: Ctx, k: string) {
  try {
    const v = await ctx.redis.get(k)
    return v ? JSON.parse(v) : null
  } catch {
    return null // a cache outage only costs an RPC call
  }
}
async function cacheSet(ctx: Ctx, k: string, v: unknown, ttl: number) {
  try {
    await ctx.redis.set(k, JSON.stringify(v), 'EX', ttl)
  } catch {
    /* ignore */
  }
}

export async function resolveName(ctx: Ctx, input: string, opts: { fresh?: boolean } = {}): Promise<NameResult> {
  const label = normalizeName(input)
  const name = `${label}.sol`
  if (!opts.fresh) {
    const hit = await cacheGet(ctx, `name:${label}`)
    if (hit) return { name, owner: hit.owner, registered: !!hit.owner, source: 'sns', checkedAt: hit.at, cached: true, stale: false }
  }
  try {
    const res = await ctx.fetch(ctx.cfg.NAME_RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [nameAccount(label), { encoding: 'base64', commitment: 'confirmed' }] }),
      signal: AbortSignal.timeout(8_000),
    })
    if (res.status === 429) throw new ApiError(429, 'rate_limited', 'The name service RPC is rate-limiting us.', { retryAfterSeconds: Number(res.headers.get('retry-after')) || 10 })
    if (!res.ok) throw new ApiError(502, 'provider_error', `The name service RPC returned ${res.status}.`)
    const body = (await res.json()) as { result?: { value: { data: [string, string] } | null }; error?: unknown }
    if (body.error || !body.result) throw new ApiError(502, 'provider_error', 'The name service RPC returned an error.')
    const data = body.result.value?.data?.[0]
    const owner = data ? base58.encode(base64.decode(data).slice(32, 64)) : null
    const at = new Date().toISOString()
    await cacheSet(ctx, `name:${label}`, { owner, at }, owner ? NAME_TTL : NEGATIVE_TTL)
    if (owner) await cacheSet(ctx, `name:stale:${label}`, { owner, at }, STALE_TTL)
    return { name, owner, registered: !!owner, source: 'sns', checkedAt: at, cached: false, stale: false }
  } catch (e) {
    const old = await cacheGet(ctx, `name:stale:${label}`)
    if (old) return { name, owner: old.owner, registered: true, source: 'sns', checkedAt: old.at, cached: true, stale: true }
    if (e instanceof ApiError) throw e
    const timeout = (e as Error).name === 'TimeoutError'
    throw new ApiError(timeout ? 504 : 502, timeout ? 'provider_timeout' : 'provider_unreachable', 'Could not reach the name service.')
  }
}
