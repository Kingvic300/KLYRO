/** Giveaways: one share per wallet, never more than the shares, and a lost answer never pays twice. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

type OnSigned = (hash: string, maxTime: number) => Promise<void>
const chain = vi.hoisted(() => ({ session: null as null | Record<string, unknown>, sent: [] as { to: string; amount: string }[], mode: 'ok' as 'ok' | 'refused' | 'lost' | 'short', fate: 'unknown' as 'sent' | 'dead' | 'unknown' }))
const N = vi.hoisted(() => ({ name: 'testnet', xlmSac: 'CXLM', usdcSac: 'CUSDC', paymaster: { publicKey: () => 'GKLYRO' } }))
vi.mock('../../src/service/stellar/net', async (orig) => ({ ...(await orig<object>()), stellarNet: () => N }))
vi.mock('../../src/service/stellar/state', async (orig) => ({ ...(await orig<object>()), readSession: async () => chain.session }))
vi.mock('../../src/service/stellar/payouts', async (orig) => ({ ...(await orig<object>()), fate: async (_c: unknown, _n: unknown, p: { hash: string | null }) => (p.hash ? chain.fate : 'dead') }))
vi.mock('../../src/service/stellar/recurring', async (orig) => ({
  ...(await orig<object>()),
  sendWithSession: async (_c: unknown, _n: unknown, _a: string, _s: string, action: { to: string; amount: string }, onSigned: OnSigned) => {
    if (chain.mode === 'refused') throw new Error('simulation failed')
    if (chain.mode === 'short') throw new Error('balance is not sufficient to spend')
    const hash = `h${chain.sent.length}-${action.to}`
    await onSigned(hash, 1)
    if (chain.mode === 'lost') throw new Error('socket closed')
    chain.sent.push(action)
    return { hash, feeCharged: '100' }
  },
}))
const { claimGiveaway, createGiveaway, listGiveaways, publicGiveaway, stopGiveaway } = await import('../../src/service/stellar/giveaways')

let ctx: Ctx
const GIVER = 'CGIVER'
let id = ''
const allow = (limit: string, more = {}) => ({ token: 'CUSDC', limit, spent: '0', expiresAt: Math.floor(Date.now() / 1000) + 3600, recipient: null, epoch: 0, ...more })
const make = async (shares = 3) => {
  chain.session = allow(String(20_000_000n * BigInt(shares)))
  return (await createGiveaway(ctx, GIVER, { asset: 'USDC', share: '2', shares, note: 'Merry Christmas', sessionSecret: Keypair.random().secret() })).id
}
const clean = async () => {
  await ctx.db.query(`delete from giveaway_claims where giveaway_id in (select id from giveaways where address = $1)`, [GIVER])
  await ctx.db.query(`delete from giveaways where address = $1`, [GIVER])
}
beforeAll(async () => {
  ctx = await testCtx()
})
afterAll(async () => {
  await clean()
  await closeCtx(ctx)
})
beforeEach(async () => {
  await clean()
  Object.assign(chain, { sent: [], mode: 'ok', fate: 'unknown' })
  id = await make()
})

describe('giveaways', () => {
  it('needs an approval for exactly the total, for anyone, in that coin', async () => {
    const make1 = () => createGiveaway(ctx, GIVER, { asset: 'USDC', share: '2', shares: 3, sessionSecret: Keypair.random().secret() })
    for (const s of [null, allow('70000000'), allow('50000000'), allow('60000000', { token: 'CXLM' }), allow('60000000', { recipient: 'CX' }), allow('60000000', { spent: '1' })]) {
      chain.session = s
      await expect(make1()).rejects.toMatchObject({ status: 400 })
    }
  })
  it('gives each wallet one share, and says when all are taken', async () => {
    expect(await publicGiveaway(ctx, id)).toMatchObject({ state: 'open', amount: '2', shares: 3, left: 3, note: 'Merry Christmas' })
    const a = await claimGiveaway(ctx, id, 'CA')
    expect(await claimGiveaway(ctx, id, 'CA')).toEqual(a)
    expect(chain.sent).toEqual([{ type: 'transfer', asset: 'USDC', to: 'CA', amount: '2' }])
    await claimGiveaway(ctx, id, 'CB')
    await claimGiveaway(ctx, id, 'CC')
    await expect(claimGiveaway(ctx, id, 'CD')).rejects.toMatchObject({ code: 'claimed', status: 409 })
    expect(await publicGiveaway(ctx, id)).toMatchObject({ state: 'claimed', left: 0 })
    expect((await listGiveaways(ctx, GIVER)).items[0]).toMatchObject({ claimed: 3, total: '6', state: 'claimed' })
  })
  it('a crowd at the same moment never gets more than the shares', async () => {
    const all = await Promise.allSettled([...Array.from({ length: 12 }, (_, i) => `CW${i}`), 'CW0', 'CW1'].map((w) => claimGiveaway(ctx, id, w)))
    expect(chain.sent).toHaveLength(3)
    expect(new Set(chain.sent.map((s) => s.to)).size).toBe(3)
    expect(all.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(3)
  })
  it('a refused payment leaves the share there to try again', async () => {
    chain.mode = 'refused'
    await expect(claimGiveaway(ctx, id, 'CA')).rejects.toMatchObject({ code: 'refused' })
    chain.mode = 'short'
    await expect(claimGiveaway(ctx, id, 'CA')).rejects.toMatchObject({ code: 'giver_short' })
    expect((await publicGiveaway(ctx, id)).left).toBe(3)
    chain.mode = 'ok'
    expect(await claimGiveaway(ctx, id, 'CA')).toMatchObject({ amount: '2' })
  })
  it('a lost answer holds the share until Stellar says what happened', async () => {
    chain.mode = 'lost'
    await expect(claimGiveaway(ctx, id, 'CA')).rejects.toMatchObject({ code: 'claim_pending' })
    chain.mode = 'ok'
    await expect(claimGiveaway(ctx, id, 'CA')).rejects.toMatchObject({ code: 'claim_pending' })
    expect(chain.sent).toHaveLength(0)
    chain.fate = 'sent'
    expect(await claimGiveaway(ctx, id, 'CA')).toMatchObject({ hash: 'h0-CA' })
    expect(chain.sent).toHaveLength(0)
  })
  it('a payment that certainly never went out can be claimed again', async () => {
    chain.mode = 'lost'
    await expect(claimGiveaway(ctx, id, 'CA')).rejects.toMatchObject({ code: 'claim_pending' })
    chain.mode = 'ok'
    chain.fate = 'dead'
    await claimGiveaway(ctx, id, 'CA')
    expect(chain.sent).toHaveLength(1)
  })
  it('stops when cancelled, only by its owner, and never pays the giver', async () => {
    await expect(claimGiveaway(ctx, id, GIVER)).rejects.toMatchObject({ code: 'own_link' })
    expect(await stopGiveaway(ctx, 'CTHIEF', id)).toBeNull()
    expect(await stopGiveaway(ctx, GIVER, id)).toMatchObject({ ok: true })
    await expect(claimGiveaway(ctx, id, 'CA')).rejects.toMatchObject({ code: 'cancelled', status: 410 })
    expect((await ctx.db.query('select session_secret_enc from giveaways where id = $1', [id])).rows[0].session_secret_enc).toBe('')
  })
  it('stops at its end date', async () => {
    await ctx.db.query(`update giveaways set ends_at = now() - interval '1 minute' where id = $1`, [id])
    await expect(claimGiveaway(ctx, id, 'CA')).rejects.toMatchObject({ code: 'expired' })
  })
})
