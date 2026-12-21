/**
 * Addresses that need a memo: exchange deposit accounts shared by every customer, which tell deposits
 * apart only by the memo. Money sent there without one can be lost. Two sources: the account's own
 * SEP-29 flag (`config.memo_required` data entry), and stellar.expert's public directory of addresses
 * tagged memo-required (Binance and Kraken, for example, don't set the flag). Fails open: this is an
 * extra warning, and a payment is never held up because a lookup failed.
 */
import { xdr, Keypair } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import type { StellarDeployment } from './net'
import { server } from './core'

const KEY = 'st:memoRequired'
const DIRECTORY = 'https://api.stellar.expert/explorer/directory?tag[]=memo-required&limit=200'

interface DirPage {
  _embedded?: { records?: { address: string; name?: string }[] }
  _links?: { next?: { href?: string } }
}

/** address → name, from the directory. Cached a day; a failed fetch is retried after 10 minutes. */
async function directory(ctx: Ctx): Promise<Record<string, string>> {
  const cached = await ctx.redis.get(KEY).catch(() => null)
  if (cached) return JSON.parse(cached) as Record<string, string>
  const out: Record<string, string> = {}
  try {
    let url: string | undefined = DIRECTORY
    for (let page = 0; url && page < 10; page++) {
      const r = await ctx.fetch(url, { signal: AbortSignal.timeout(8_000) })
      if (!r.ok) throw new Error(`directory ${r.status}`)
      const d = (await r.json()) as DirPage
      const recs = d._embedded?.records ?? []
      for (const x of recs) if (/^G[A-Z2-7]{55}$/.test(x.address)) out[x.address] = (x.name ?? '').slice(0, 60)
      const next = d._links?.next?.href
      url = recs.length && next ? new URL(next, 'https://api.stellar.expert').toString() : undefined
    }
    await ctx.redis.set(KEY, JSON.stringify(out), 'EX', 86_400).catch(() => {})
  } catch (e) {
    ctx.log.warn({ err: (e as Error).message }, 'memo-required directory unavailable')
    await ctx.redis.set(KEY, JSON.stringify(out), 'EX', 600).catch(() => {})
  }
  return out
}

/** The account's own SEP-29 flag. */
async function flagged(n: StellarDeployment, g: string): Promise<boolean> {
  try {
    const key = xdr.LedgerKey.data(new xdr.LedgerKeyData({ accountId: Keypair.fromPublicKey(g).xdrAccountId(), dataName: 'config.memo_required' }))
    const r = await server(n).getLedgerEntries(key)
    return r.entries.length > 0
  } catch {
    return false
  }
}

/**
 * Plain G addresses among `addresses` that need a memo, with the exchange's name when known ('' if not).
 * M addresses carry their memo, and C addresses are contracts, so neither is checked.
 */
export async function memoRequired(ctx: Ctx, n: StellarDeployment, addresses: string[]): Promise<Record<string, string>> {
  const gs = [...new Set(addresses.filter((a) => /^G[A-Z2-7]{55}$/.test(a)))]
  if (!gs.length) return {}
  const dir = n.name === 'mainnet' ? await directory(ctx) : {}
  const out: Record<string, string> = {}
  await Promise.all(
    gs.map(async (g) => {
      if (g in dir) out[g] = dir[g]
      else if (await flagged(n, g)) out[g] = ''
    }),
  )
  return out
}
