import { describe, expect, it, vi } from 'vitest'
import { Keypair, xdr } from '@stellar/stellar-sdk'
import type { Ctx } from '../../src/configuration/context'
import type { StellarDeployment } from '../../src/service/stellar/net'

const flagged = new Set<string>()
vi.mock('../../src/service/stellar/core', async (orig) => ({
  ...(await orig<object>()),
  // Answers with an entry only for accounts that set the SEP-29 flag.
  server: () => ({ getLedgerEntries: async (k: { toXDR: (f: 'base64') => string }) => ({ entries: flagged.has(k.toXDR('base64')) ? [{}] : [] }) }),
}))
const { memoRequired } = await import('../../src/service/stellar/memo-required')

const binance = Keypair.random().publicKey()
const sep29 = Keypair.random()
const plain = Keypair.random().publicKey()
flagged.add(xdr.LedgerKey.data(new xdr.LedgerKeyData({ accountId: sep29.xdrAccountId(), dataName: 'config.memo_required' })).toXDR('base64'))

const make = (fetch: () => Promise<Response>) => {
  const store = new Map<string, string>()
  return {
    ctx: { redis: { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => void store.set(k, v) }, fetch: vi.fn(fetch), log: { warn: vi.fn() } } as unknown as Ctx,
    store,
  }
}
const n = { name: 'mainnet' } as StellarDeployment
const page = () => Promise.resolve(new Response(JSON.stringify({ _embedded: { records: [{ address: binance, name: 'Binance Deposits' }] }, _links: { next: { href: '/explorer/directory?cursor=1' } } })))

describe('which addresses need a memo', () => {
  it('uses the directory and the SEP-29 flag, and skips M and C addresses', async () => {
    let calls = 0
    const { ctx } = make(() => (calls++ === 0 ? page() : Promise.resolve(new Response(JSON.stringify({ _embedded: { records: [] } })))))
    const r = await memoRequired(ctx, n, [binance, sep29.publicKey(), plain, 'M' + 'A'.repeat(68), 'C' + 'A'.repeat(55)])
    expect(r).toEqual({ [binance]: 'Binance Deposits', [sep29.publicKey()]: '' })
    // Cached: a second check does not fetch the directory again.
    await memoRequired(ctx, n, [binance])
    expect(ctx.fetch).toHaveBeenCalledTimes(2)
  })
  it('lets the payment through when the directory is down', async () => {
    const { ctx } = make(() => Promise.reject(new Error('down')))
    expect(await memoRequired(ctx, n, [binance])).toEqual({})
  })
})
