/** Rule-based automations: when each kind fires, how much it sends, and that a trigger acts once. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const chain = vi.hoisted(() => ({
  session: null as null | {
    token: string
    limit: string
    spent: string
    expiresAt: number
    recipient: string | null
    epoch: number
  },
  balances: {} as Record<string, string>,
  price: 0.3 as number | null,
  sent: [] as { address: string; to: string; asset: string; amount: string }[],
  fail: false,
}))
const N = vi.hoisted(() => ({
  name: 'testnet',
  xlmSac: 'CXLM',
  usdcSac: 'CUSDC',
}))

vi.mock('../../src/service/stellar/net', async (orig) => ({
  ...(await orig<object>()),
  stellarNet: () => N,
}))
vi.mock('../../src/service/stellar/state', async (orig) => ({
  ...(await orig<object>()),
  readSession: async () => chain.session,
  balancesOf: async () => chain.balances,
}))
vi.mock('../../src/service/stellar/incoming', () => ({
  scanIncoming: async () => {},
}))
vi.mock('../../src/gateway/market', async (orig) => ({
  ...(await orig<object>()),
  usdPrice: async () => chain.price,
}))
vi.mock('../../src/service/stellar/recurring', async (orig) => ({
  ...(await orig<object>()),
  sendWithSession: async (_ctx: unknown, _n: unknown, address: string, _s: string, a: { to: string; asset: string; amount: string }) => {
    if (chain.fail) throw new Error('HostError: resulting balance is not within the allowed range')
    chain.sent.push({ address, to: a.to, asset: a.asset, amount: a.amount })
    return { hash: `h${chain.sent.length}`, feeCharged: '100' }
  },
}))

const { automationTick, createRule, listRules, stopRule } = await import('../../src/service/stellar/automations')

const OWNER = Keypair.random().publicKey()
const TO = Keypair.random().publicKey()
const SENDER = Keypair.random().publicKey()
const units = (s: string) => (BigInt(s.split('.')[0]) * 10_000_000n + BigInt((s.split('.')[1] ?? '').padEnd(7, '0'))).toString()
const session = (limit: string, asset = 'USDC', recipient: string | null = TO) => ({
  token: asset === 'USDC' ? 'CUSDC' : 'CXLM',
  limit: units(limit),
  spent: '0',
  expiresAt: Math.floor(Date.now() / 1000) + 86_400,
  recipient,
  epoch: 0,
})

describe('automation rules', () => {
  let ctx: Ctx
  beforeAll(async () => {
    ctx = await testCtx()
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    chain.sent = []
    chain.fail = false
    chain.price = 0.3
    await ctx.db.query('delete from automation_rules where address = $1', [OWNER])
    await ctx.db.query('delete from stellar_incoming where address = $1', [OWNER])
  })
  const rule = (extra: Record<string, unknown>) =>
    createRule(ctx, OWNER, {
      to: TO,
      asset: 'USDC',
      sessionSecret: Keypair.random().secret(),
      ...extra,
    } as never)
  const due = () => ctx.db.query(`update automation_rules set next_check_at = now() - interval '1 second' where address = $1`, [OWNER])
  const incoming = (tx: string, amount: string, from = SENDER) =>
    ctx.db.query(`insert into stellar_incoming (address, tx, asset, from_address, amount, at) values ($1,$2,'USDC',$3,$4, now() + interval '1 second')`, [OWNER, tx, from, amount])

  it('refuses a session key that is not fixed to the recipient and token', async () => {
    chain.session = session('100', 'USDC', null)
    await expect(rule({ kind: 'split_incoming', percent: 10 })).rejects.toThrow(/fixed to this recipient/)
    chain.session = session('100', 'XLM')
    await expect(rule({ kind: 'split_incoming', percent: 10 })).rejects.toThrow(/another token/)
    chain.session = null
    await expect(rule({ kind: 'split_incoming', percent: 10 })).rejects.toThrow(/session key on your account first/)
  })

  it('splits each incoming payment once, exactly, never the recipient’s own money', async () => {
    chain.session = session('100')
    const r = await rule({ kind: 'split_incoming', percent: 12.5 })
    expect(r.summary).toMatch(/12.5% of incoming USDC/)
    await incoming('tx-a', '40')
    await incoming('tx-b', '0.3333333')
    await incoming('tx-back', '50', TO) // from the recipient: never split back
    await due()
    await automationTick(ctx)
    expect(chain.sent.map((s) => s.amount)).toEqual(['5', '0.0416666'])
    expect(chain.sent.every((s) => s.to === TO && s.address === OWNER)).toBe(true)
    // The same payments again: nothing more is sent.
    await due()
    await automationTick(ctx)
    expect(chain.sent).toHaveLength(2)
    const list = await listRules(ctx, OWNER)
    expect(list.items[0].runs).toBe(2)
    expect(list.runs.filter((x) => x.status === 'sent')).toHaveLength(2)
  })

  it('stops when a split would go over the key’s limit', async () => {
    chain.session = session('3')
    await rule({ kind: 'split_incoming', percent: 50 })
    await incoming('tx-big', '10')
    await due()
    await automationTick(ctx)
    expect(chain.sent).toEqual([])
    const [r] = (await listRules(ctx, OWNER)).items
    expect(r.active).toBe(false)
    expect(r.lastError).toMatch(/reached its limit of 3 USDC/)
  })

  it('sweeps only the excess over what to keep', async () => {
    chain.session = session('500')
    await rule({ kind: 'sweep_above', keep: '100' })
    chain.balances = { USDC: units('99.5') }
    await due()
    await automationTick(ctx)
    expect(chain.sent).toEqual([])
    chain.balances = { USDC: units('150.25') }
    await due()
    await automationTick(ctx)
    expect(chain.sent.map((s) => s.amount)).toEqual(['50.25'])
  })

  it('a price rule waits for the price, sends once, then turns off', async () => {
    chain.session = session('20')
    await rule({
      kind: 'price_trigger',
      priceOp: 'above',
      priceUsd: 0.5,
      amount: '20',
    })
    await due()
    await automationTick(ctx)
    expect(chain.sent).toEqual([])
    chain.price = 0.51
    await due()
    await automationTick(ctx)
    await due()
    await automationTick(ctx)
    expect(chain.sent.map((s) => s.amount)).toEqual(['20'])
    expect((await listRules(ctx, OWNER)).items[0].active).toBe(false)
  })

  it('a refused send is recorded and not retried', async () => {
    chain.session = session('100')
    await rule({ kind: 'split_incoming', percent: 10 })
    await incoming('tx-f', '10')
    chain.fail = true
    await due()
    await automationTick(ctx)
    chain.fail = false
    await due()
    await automationTick(ctx)
    expect(chain.sent).toEqual([])
    const l = await listRules(ctx, OWNER)
    expect(l.runs[0].status).toBe('failed')
    expect(l.items[0].lastError).toMatch(/not enough balance/i)
  })

  it('turns off when the key was revoked, and stopping wipes the key', async () => {
    chain.session = session('100')
    const r = await rule({ kind: 'sweep_above', keep: '1' })
    chain.session = null
    await due()
    await automationTick(ctx)
    expect((await listRules(ctx, OWNER)).items[0].lastError).toMatch(/revoked/)
    chain.session = session('100')
    const r2 = await rule({ kind: 'sweep_above', keep: '1' })
    expect(await stopRule(ctx, OWNER, r2.id)).toMatchObject({ ok: true })
    const { rows } = await ctx.db.query('select active, session_secret_enc from automation_rules where id = $1', [r2.id])
    expect(rows[0]).toEqual({ active: false, session_secret_enc: '' })
    expect(await stopRule(ctx, Keypair.random().publicKey(), r.id)).toBeNull()
  })
})
