/** Paying a Klyro ID from outside Klyro, over HTTP with no sign-in: the page, addresses, one-time addresses, federation. */
import { createHash, randomUUID } from 'node:crypto'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Api, VirtualPasskey, closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { migrate } from '../../src/data/migrate'
import { smartWalletAddress } from '../../src/gateway/evm'
import { paymentsTick } from '../../src/service/payments/payments'

const tag = Date.now().toString(36).slice(-6).replace(/[01]/g, 'x')
const SOL = 'nep141:sol.omft.near'
const PHANTOM = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const deposits = Keypair.random()
let ctx: Ctx
let app: ReturnType<typeof createApp>
let n = 0
const world = { status: 'PENDING_DEPOSIT' }
const fakeFetch = (async (url: string) => {
  const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })
  if (String(url).endsWith('/v0/tokens'))
    return json([
      { assetId: SOL, blockchain: 'sol', symbol: 'SOL', decimals: 9, price: 57 },
      { assetId: 'x:wrapped-sol', blockchain: 'aptos', symbol: 'SOL', decimals: 8, price: 57 },
      { assetId: 'x:stellar-usdc', blockchain: 'stellar', symbol: 'USDC', decimals: 7, price: 1 },
      { assetId: 'x:stellar-xlm', blockchain: 'stellar', symbol: 'XLM', decimals: 7, price: 0.1 },
    ])
  if (String(url).endsWith('/v0/quote')) return json({ quote: { amountIn: '87000000', amountOut: '49000000', minAmountOut: '48000000', depositAddress: `SoLDeposit${tag}${n++}`, timeEstimate: 60 } })
  if (String(url).includes('/v0/status')) return json({ status: world.status, swapDetails: { originChainTxHashes: [], destinationChainTxHashes: [] } })
  return new Response('{}', { status: 404 })
}) as typeof fetch

async function person(name: string, networks: string[] = []) {
  const pk = new VirtualPasskey()
  const address = StrKey.encodeContract(Keypair.random().rawPublicKey())
  const token = randomUUID()
  const h = createHash('sha256').update(token).digest('hex')
  await ctx.db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', $2, $3)`, [address, Buffer.from(pk.publicKey), randomUUID()])
  await ctx.redis.set(`st:tok:${h}`, address, 'EX', 600)
  const confirm = () => ctx.redis.set(`st:fresh:${h}`, '1', 'EX', 300)
  const api = new Api(app, token)
  const base = `/v1/stellar/accounts/${address}`
  expect((await api.post(`${base}/id`, { name, networks })).status).toBe(200)
  return { address, api, base, confirm, evm: smartWalletAddress(new Uint8Array(pk.publicKey)).toLowerCase() }
}
const anyone = () => new Api(app)

beforeAll(async () => {
  ctx = await testCtx(
    {
      STELLAR_NETWORK: 'testnet',
      STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ',
      STELLAR_PAYMASTER_SECRET: Keypair.random().secret(),
      STELLAR_DEPOSIT_SECRET: deposits.secret(),
      STELLAR_BRIDGE_ENABLED: '1',
      ONECLICK_URL: 'http://oneclick.test',
      EVM_WALLETS_ENABLED: 'true',
      EVM_RELAYER_KEY: `0x${'11'.repeat(32)}`,
      EVM_PAYMASTER_OWNER: `0x${'22'.repeat(20)}`,
      APP_URL: 'https://klyro.test',
      LOG_LEVEL: 'error',
    },
    { fetch: fakeFetch },
  )
  await migrate(ctx.db)
  await ctx.db.query('delete from bridge_in_orders where via_link')
  const limits = await ctx.redis.keys('*id:conv*')
  if (limits.length) await ctx.redis.del(...limits)
  app = createApp(ctx)
})
afterAll(async () => {
  if (!ctx) return
  // Left open, another file's worker would pick these up as its own.
  await ctx.db.query('delete from bridge_in_orders where deposit_address like $1', [`SoLDeposit${tag}%`])
  await closeCtx(ctx)
})

describe('a payment link', () => {
  it('shows only Stellar and the converter until its owner opens it, then every network the ID takes', async () => {
    const name = `link${tag}`
    const a = await person(name, ['sepolia'])
    const before = (await anyone().get(`/v1/ids/${name}/pay`)).body
    expect(before.networks.map((x: { id: string }) => x.id)).toEqual(['stellar'])
    expect(before.convert.sources.map((s: { symbol: string; chain: string }) => `${s.symbol}@${s.chain}`)).toEqual(['SOL@sol'])
    expect((await anyone().get(`/v1/ids/${name}/pay/sepolia`)).body.code).toBe('network_not_accepted')

    expect((await a.api.put(`${a.base}/id/link`, { open: true })).body.code).toBe('confirm_identity')
    await a.confirm()
    expect((await a.api.put(`${a.base}/id/link`, { open: true })).body.id.linkOpen).toBe(true)
    const page = await anyone().get(`/v1/ids/${name}/pay`)
    expect(page.body.networks.map((x: { id: string }) => x.id)).toEqual(['stellar', 'sepolia'])
    expect(page.body.networks[1]).toMatchObject({ chainId: 11155111, tokens: { USDC: expect.stringMatching(/^0x/) } })
    // The page itself carries no address: they are asked for one at a time.
    expect(JSON.stringify(page.body).toLowerCase()).not.toContain(a.evm)
    expect((await anyone().get(`/v1/ids/${name}/pay/sepolia?asset=USDC`)).body.address.toLowerCase()).toBe(a.evm)
    // Switched off by the owner, or never switched on, stays unavailable however open the link is.
    expect((await anyone().get(`/v1/ids/${name}/pay/base-sepolia`)).body.code).toBe('network_not_accepted')

    // Survives a change of name; closing it needs no confirmation.
    expect((await a.api.post(`${a.base}/id`, { name: `lnk2${tag}`, replace: true })).body.id.linkOpen).toBe(true)
    await ctx.redis.del(...(await ctx.redis.keys('st:fresh:*')))
    expect((await a.api.put(`${a.base}/id/link`, { open: false })).body.id.linkOpen).toBe(false)
    expect((await anyone().get(`/v1/ids/${name}/pay/sepolia`)).body.code).toBe('network_not_accepted')
  })

  it('on Stellar gives the wallet itself, and the address and memo other wallets need', async () => {
    const name = `memo${tag}`
    const a = await person(name)
    const r = (await anyone().get(`/v1/ids/${name}/pay/stellar?asset=XLM`)).body
    expect(r).toMatchObject({ address: a.address, deposit: { address: deposits.publicKey(), memo: expect.stringMatching(/^\d+$/) } })
    const f = await anyone().get(`/v1/federation?q=${encodeURIComponent(`${name}*klyro.test`)}&type=name`)
    expect(f.body).toEqual({ stellar_address: `${name}*klyro.test`, account_id: deposits.publicKey(), memo_type: 'id', memo: r.deposit.memo })
    expect((await anyone().get(`/v1/federation?q=${name}*other.test&type=name`)).status).toBe(404)
    expect((await anyone().get(`/v1/federation?q=nobody${tag}*klyro.test&type=name`)).status).toBe(404)
  })

  it('answers any website, and the owner’s routes still do not', async () => {
    const name = `cors${tag}`
    const a = await person(name)
    const from = (path: string) => app.request(path, { headers: { origin: 'https://otherwallet.example' } })
    for (const p of [`/v1/ids/${name}/pay`, `/v1/ids/${name}/pay/stellar`, `/v1/federation?q=${name}*klyro.test&type=name`]) {
      const r = await from(p)
      expect([p, r.status, r.headers.get('access-control-allow-origin')]).toEqual([p, 200, '*'])
    }
    expect((await from(`${a.base}/id`)).status).toBe(403)
  })

  it('takes SOL from a stranger through a one-time address the owner is not shown until money moves', async () => {
    const name = `conv${tag}`
    const a = await person(name)
    expect((await anyone().post(`/v1/ids/${name}/pay/convert`, { sourceAsset: SOL, refundTo: '0x1234' })).status).toBe(400)
    const made = await anyone().post(`/v1/ids/${name}/pay/convert`, { sourceAsset: SOL, refundTo: PHANTOM })
    expect(made.status).toBe(201)
    const id = made.body.order.id
    expect(made.body.order).toMatchObject({ status: 'awaiting_deposit', refundTo: PHANTOM, from: { chain: 'sol', symbol: 'SOL' } })
    expect((await ctx.db.query('select address, via_link from bridge_in_orders where id = $1', [id])).rows[0]).toEqual({ address: a.address, via_link: true })
    const seen = async () => ({ list: (await a.api.get(`${a.base}/receive`)).body.items.length, payments: (await ctx.db.query(`select 1 from payment_intents where source = 'bridge_in' and source_id = $1`, [id])).rowCount })
    await paymentsTick(ctx)
    expect(await seen()).toEqual({ list: 0, payments: 0 })
    world.status = 'PROCESSING'
    expect((await anyone().get(`/v1/pay-orders/${id}`)).body.order.status).toBe('processing')
    await paymentsTick(ctx)
    expect(await seen()).toEqual({ list: 1, payments: 1 })
    world.status = 'PENDING_DEPOSIT'
    // An order the owner made is not readable this way.
    const own = await a.api.post(`${a.base}/receive`, { sourceAsset: SOL, refundTo: PHANTOM })
    expect(own.status).toBe(201)
    expect((await anyone().get(`/v1/pay-orders/${own.body.order.id}`)).status).toBe(404)
  })
})
