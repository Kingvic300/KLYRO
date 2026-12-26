/** Live balances: who is told, when feeds run, and the open connection itself. Feeds are fakes; no network. */
import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { closeCtx, ORIGIN, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { LiveHub, liveHub } from '../../src/service/live/hub'
import type { LiveChain, MakeFeed } from '../../src/service/live/feeds'

const wallet = () => StrKey.encodeContract(Keypair.random().rawPublicKey())
const settle = () => new Promise((r) => setTimeout(r, 350))

function fakes() {
  const state = {} as Record<LiveChain, { on: boolean; list: string[]; made: number; changed: (a: string) => void }>
  const make = {} as Record<LiveChain, MakeFeed>
  for (const c of ['stellar', 'sui', 'evm', 'solana'] as const) {
    state[c] = { on: false, list: [], made: 0, changed: () => {} }
    make[c] = (_ctx, changed) => {
      Object.assign(state[c], { on: true, changed, made: state[c].made + 1 })
      return { set: (a) => void (state[c].list = a), stop: () => void Object.assign(state[c], { on: false, list: [] }) }
    }
  }
  return { state, make }
}

describe('live balances', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  const owner = wallet()
  const evm = '0xAbCdEf0000000000000000000000000000000001'
  let identity: string
  beforeAll(async () => {
    ctx = await testCtx()
    app = createApp(ctx)
    const key = Buffer.concat([Buffer.from([4]), randomBytes(64)])
    await ctx.db.query('insert into stellar_accounts (address, public_key, credential_id, network) values ($1, $2, $3, $4)', [owner, key, `live-${owner}`, 'testnet'])
    identity = (await ctx.db.query('select identity_id from stellar_accounts where address = $1', [owner])).rows[0].identity_id
    await ctx.db.query("insert into chain_accounts (identity_id, chain, network, address, controller, status) values ($1, 'evm', 'mainnet', $2, 'native_passkey', 'derived') on conflict do nothing", [identity, evm])
  })
  afterAll(async () => {
    if (!ctx) return
    await ctx.db.query('delete from stellar_accounts where address = $1', [owner])
    await app.close()
    await closeCtx(ctx)
  })

  it('tells only the screens of the wallet that changed, and forgets the copy made before', async () => {
    const { state, make } = fakes()
    const hub = new LiveHub(ctx, make)
    const other = wallet()
    const mine: string[] = []
    const theirs: string[] = []
    const off = [await hub.listen(owner, (c) => mine.push(c)), await hub.listen(owner, (c) => mine.push(c)), await hub.listen(other, (c) => theirs.push(c))]
    await settle()
    expect(state.stellar.list).toEqual([owner, other].sort())
    expect(state.evm.list).toEqual([evm.toLowerCase()])
    expect(state.solana.on).toBe(false)
    const key = `mkt:b:evm:${evm.toLowerCase()}`
    await ctx.redis.set(key, '{}', 'EX', 60)
    state.evm.changed(evm.toLowerCase())
    state.stellar.changed(other)
    await settle()
    expect(mine).toEqual(['evm', 'evm'])
    expect(theirs).toEqual(['stellar'])
    expect(await ctx.redis.get(key)).toBeNull()
    off.forEach((f) => f())
    await settle()
    expect([state.stellar.on, state.evm.on]).toEqual([false, false])
  })

  it('keeps a feed running while anybody still needs it', async () => {
    const { state, make } = fakes()
    const hub = new LiveHub(ctx, make)
    const a = await hub.listen(owner, () => {})
    await settle()
    const b = await hub.listen(wallet(), () => {})
    a()
    await settle()
    expect(state.stellar.made).toBe(1)
    expect(state.stellar.list).toHaveLength(1)
    b()
  })

  it('needs a sign-in, only for your own wallet, and lets go when the app closes', async () => {
    const headers = { origin: ORIGIN, authorization: 'Bearer live-test' }
    await ctx.redis.set(`st:tok:${createHash('sha256').update('live-test').digest('hex')}`, owner, 'EX', 60)
    expect((await app.request(`/v1/stellar/accounts/${owner}/live`, { headers: { origin: ORIGIN } })).status).toBe(401)
    expect((await app.request(`/v1/stellar/accounts/${wallet()}/live`, { headers })).status).toBe(403)
    const ac = new AbortController()
    const r = await app.request(`/v1/stellar/accounts/${owner}/live`, { headers, signal: ac.signal })
    expect(r.headers.get('content-type')).toBe('text/event-stream')
    expect(r.headers.get('cache-control')).toContain('no-transform')
    const { value } = await r.body!.getReader().read()
    expect(new TextDecoder().decode(value)).toContain('event: ready')
    expect(liveHub(ctx).count(owner)).toBe(1)
    ac.abort()
    await settle()
    expect(liveHub(ctx).count(owner)).toBe(0)
  })
})
