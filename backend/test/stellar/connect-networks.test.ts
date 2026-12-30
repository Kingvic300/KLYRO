/** Klyro Connect on every network, set up as mainnet: the network list, and a swap to a Klyro ID on a network of its own. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { VirtualPasskey, closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { createApp } from '../../src/app'
import { migrate } from '../../src/data/migrate'
import { evmNets, walletAddressOf } from '../../src/gateway/evm-wallet'
import { hashKey } from '../../src/service/connect/connect'

const APP = 'app_nettest'
const KEY = `klyro_live_${'n'.repeat(32)}`
const SOL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const G = Keypair.random().publicKey()
const WALLET = StrKey.encodeContract(Keypair.random().rawPublicKey())
const PASSKEY = new VirtualPasskey().publicKey
const tokens = [
  { assetId: 'xlm-usdc', blockchain: 'stellar', symbol: 'USDC', decimals: 7, price: 1 },
  { assetId: 'mon', blockchain: 'monad', symbol: 'MON', decimals: 18, price: 0.01 },
  { assetId: 'sol', blockchain: 'sol', symbol: 'SOL', decimals: 9, price: 200 },
  { assetId: 'op-usdt', blockchain: 'op', symbol: 'USDT', decimals: 6, price: 1, contractAddress: '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58' },
]
const quotes: { recipient: string }[] = []
let ctx: Ctx
let app: ReturnType<typeof createApp>

const call = async (method: string, path: string, body?: unknown, key = KEY) => {
  const r = await app.request(`/v1/connect${path}`, { method, headers: { 'x-klyro-key': key, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const clean = async () => {
  await ctx.db.query('delete from stellar_usernames where address = $1', [WALLET])
  await ctx.db.query('delete from stellar_accounts where address = $1', [WALLET])
  await ctx.db.query('delete from dev_usage where app_id = $1', [APP])
  await ctx.db.query('delete from dev_apps where id = $1', [APP])
}

beforeAll(async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url))
    if (u.pathname === '/v0/tokens') return Response.json(tokens)
    if (u.pathname === '/v0/quote') {
      const b = JSON.parse(String(init!.body))
      quotes.push(b)
      return Response.json({ quote: { amountIn: b.amount, amountInUsd: '200', amountOut: '19000000000000000000000', amountOutUsd: '199', minAmountOut: '18900000000000000000000', timeEstimate: 30 } })
    }
    throw new Error(`unexpected request to ${u.host}${u.pathname}`)
  }) as typeof fetch
  ctx = await testCtx({ STELLAR_NETWORK: 'mainnet', STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ', STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), STELLAR_BRIDGE_ENABLED: '1', ONECLICK_URL: 'http://oneclick.test', STELLAR_RPC_URL: 'http://127.0.0.1:9', EVM_WALLETS_ENABLED: 'true', EVM_RELAYER_KEY: `0x${'11'.repeat(32)}`, EVM_PAYMASTER_OWNER: `0x${'22'.repeat(20)}`, EVM_WALLET_NETWORKS: 'base,monad,optimism' }, { fetch: fake })
  await migrate(ctx.db)
  app = createApp(ctx)
  await clean()
  await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret) values ($1,$2,$3,$4,$5,$6,$7)', [APP, G, 'Network test', [], hashKey(KEY), 'klyro_live_nnn', 'whsec_x'])
  await ctx.db.query("insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'mainnet', $2, 'cred')", [WALLET, Buffer.from(PASSKEY)])
})
afterAll(async () => {
  await clean()
  await app.close()
  await closeCtx(ctx)
})

describe('networks', () => {
  it('pays a Klyro ID on another network only where its owner lets anyone, and never in a coin their wallet does not show', async () => {
    const id = `swap${Date.now().toString(36).slice(-6).replace(/[01]/g, 'x')}`
    await ctx.db.query('insert into stellar_usernames (name, address, networks, link_open) values ($1, $2, $3, false)', [id, WALLET, ['stellar', 'monad', 'optimism']])
    const to = (chain: string, asset: string) => call('POST', '/swaps/quote', { from: { chain: 'sol', asset: 'SOL' }, amount: '1', refundTo: SOL, to: { chain, asset, address: `${id}@klyro` } })
    expect((await to('monad', 'MON')).json.code).toBe('network_not_accepted')
    await ctx.db.query('update stellar_usernames set link_open = true where name = $1', [id])
    expect(quotes).toHaveLength(0)
    const theirs = walletAddressOf(PASSKEY)
    expect((await to('monad', 'MON')).json.quote.to.address.toLowerCase()).toBe(theirs.toLowerCase())
    expect(quotes[0]!.recipient.toLowerCase()).toBe(theirs.toLowerCase())
    // The bridge's USDT on Optimism is not the one a Klyro wallet holds there.
    expect((await to('op', 'USDT')).json.code).toBe('unsupported_asset')
    expect(quotes).toHaveLength(1)
  })

  it('lists every network with its short name, its contracts and what works there', async () => {
    const { items } = (await call('GET', '/networks')).json
    const monad = items.find((x: { id: string }) => x.id === 'monad')
    expect(monad).toMatchObject({ chain: 'monad', chainId: evmNets(ctx).find((x) => x.id === 'monad')!.chain.id, paused: false, swaps: ['MON'] })
    expect(monad.assets).toContainEqual({ symbol: 'MON', contract: null })
    expect(monad.assets.find((a: { symbol: string }) => a.symbol === 'USDC').contract).toMatch(/^0x/)
    expect(items.find((x: { id: string }) => x.id === 'optimism').chain).toBe('op')
    expect((await call('GET', '/networks', undefined, 'klyro_test_wrong')).status).toBe(401)
  })
})
