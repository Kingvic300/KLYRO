/** Klyro Connect transfers: what is refused before a wallet signs, exactly what it is asked to sign, and who a transaction paid. */
import { Asset, Keypair, StrKey, TransactionBuilder } from '@stellar/stellar-sdk'
import { Keypair as SolKeypair, PublicKey, SystemProgram, Transaction as SolTransaction } from '@solana/web3.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeFunctionData, pad, parseAbi, toHex } from 'viem'
import { closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import { forgetSwitches, setSwitch } from '../../src/chains/switches'
import type { Ctx } from '../../src/configuration/context'
import { migrate } from '../../src/data/migrate'
import { SOL_USDC, tokenAccountOf } from '../../src/gateway/solana-wallet'
import { hashKey } from '../../src/service/connect/connect'
import { stellarNet } from '../../src/service/stellar/net'

const sui = vi.hoisted(() => ({ balance: '5000000000', tx: null as null | Record<string, unknown> }))
vi.mock('../../src/service/usdc-bridge/sui', async (o) => ({
  ...(await o<object>()),
  suiClient: () => ({
    core: {
      getBalance: async () => ({ balance: { balance: sui.balance } }),
      getTransaction: async () => {
        if (!sui.tx) throw new Error('Transaction not found')
        return { $kind: 'Transaction', Transaction: sui.tx }
      },
    },
  }),
}))

const APP = 'app_transfertest'
const KEY = `klyro_test_${'t'.repeat(32)}`
const ME = '0x52908400098527886E0F7030069857D2E4169EE7'
const YOU = '0x8617E340B3D01FA5F11F306F4090FD50E238070D'
const USDC = '0x754704Bc059F8C67012fEd69BC8A327a5aafb603'
const [SOL_ME, SOL_YOU] = [0, 0].map(() => SolKeypair.generate().publicKey.toBase58())
const [G, G2] = [Keypair.random().publicKey(), Keypair.random().publicKey()]
const HASH = `0x${'12'.repeat(32)}`
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const ERC20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)'])

let ctx: Ctx
let app: ReturnType<typeof createApp>
let node: Record<string, unknown> = {}
let xlm = '100'
let effects: Record<string, unknown>[] = []
const system = SystemProgram.programId.toBase58()
const token = (units: bigint) => {
  const b = Buffer.alloc(165)
  b.writeBigUInt64LE(units, 64)
  return { lamports: 2_039_280, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: [b.toString('base64'), 'base64'] }
}
const wallet = (lamports: number) => ({ lamports, owner: system, data: ['', 'base64'] })

const call = async (method: string, path: string, body?: unknown, key = KEY) => {
  const r = await app.request(`/v1/connect${path}`, { method, headers: { 'x-klyro-key': key, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json()) as Record<string, any> }
}
const ask = (over: Record<string, unknown> = {}) => ({ chain: 'monad', asset: 'MON', amount: '1.5', sender: ME, recipient: YOU, ...over })
const send = async (over: Record<string, unknown> = {}) => (await call('POST', '/transfers', ask(over))).json
const sol = (over: Record<string, unknown> = {}) => send({ chain: 'sol', asset: 'SOL', sender: SOL_ME, recipient: SOL_YOU, amount: '1', ...over })
const xlmTo = (over: Record<string, unknown> = {}) => send({ chain: 'stellar', asset: 'XLM', sender: G, recipient: G2, amount: '10', ...over })

beforeAll(async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url))
    if (u.host === 'horizon.stellar.org') {
      if (u.pathname.endsWith('/effects')) return Response.json({ _embedded: { records: effects } })
      if (u.pathname.startsWith('/transactions/')) return effects.length ? Response.json({ successful: true, created_at: '2026-12-31T00:00:00Z' }) : Response.json({}, { status: 404 })
      return Response.json({ sequence: '7', subentry_count: 1, balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer, balance: '20.0000000' }, { asset_type: 'native', balance: xlm }] })
    }
    if (u.host === 'api.stellar.expert') return Response.json({ _embedded: { records: [] } })
    const b = JSON.parse(String(init?.body ?? '{}'))
    if (!(b.method in node)) throw new Error(`unexpected ${b.method} to ${u.host}`)
    const v = node[b.method]
    return Response.json(v instanceof Error ? { error: { message: v.message } } : { result: v })
  }) as typeof fetch
  ctx = await testCtx({ STELLAR_NETWORK: 'mainnet', STELLAR_FACTORY_ID: StrKey.encodeContract(Keypair.random().rawPublicKey()), STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), STELLAR_RPC_URL: 'http://127.0.0.1:9' }, { fetch: fake })
  await migrate(ctx.db)
  app = createApp(ctx)
  await ctx.db.query('insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing', [APP, G, 'Transfer test', [], hashKey(KEY), 'klyro_test_ttt', 'whsec'])
})
afterAll(async () => {
  await ctx.db.query('delete from dev_usage where app_id = $1', [APP])
  await ctx.db.query('delete from dev_apps where id = $1', [APP])
  await app.close()
  await closeCtx(ctx)
})
beforeEach(() => {
  ;[xlm, effects, sui.tx] = ['100', [], null]
  node = {
    eth_getBalance: toHex(10n ** 19n),
    eth_call: pad(toHex(50_000_000n)),
    eth_gasPrice: toHex(100_000_000_000n),
    eth_estimateGas: toHex(21_000n),
    getMultipleAccounts: { value: [wallet(5_000_000_000), wallet(1)] },
    getLatestBlockhash: { value: { blockhash: SOL_YOU, lastValidBlockHeight: 99 } },
    simulateTransaction: { value: { err: null, logs: [] } },
  }
})

describe('sending on an EVM network', () => {
  it('needs a key, and lists MON on Monad', async () => {
    expect((await call('POST', '/transfers', ask(), 'nope')).status).toBe(401)
    const { items } = (await call('GET', '/transfers/assets')).json
    expect(items).toContainEqual({ chain: 'monad', chainName: 'Monad', asset: 'MON', decimals: 18, contract: null })
    expect(items).toContainEqual(expect.objectContaining({ chain: 'bsc', asset: 'USDT', decimals: 18 }))
  })

  it('MON to MON is a plain transfer of exactly that much, to exactly that address', async () => {
    expect((await send()).transfer).toEqual({ chain: 'monad', chainName: 'Monad', asset: 'MON', amount: '1.5', sender: ME, recipient: YOU, networkFee: { asset: 'MON', amount: '0.0021' }, opensAccount: false, tx: { kind: 'evm', chainId: 143, to: YOU, data: '0x', value: '1500000000000000000' } })
  })

  it('a token goes through its own contract', async () => {
    const { tx } = (await send({ asset: 'USDC', amount: '25.5' })).transfer
    expect([tx.to.toLowerCase(), tx.value]).toEqual([USDC.toLowerCase(), '0'])
    expect(decodeFunctionData({ abi: ERC20, data: tx.data }).args).toEqual([YOU, 25_500_000n])
  })

  it('refuses what would fail or be lost', async () => {
    const code = async (over: Record<string, unknown>) => (await send(over)).code
    expect(await code({ asset: 'BTC' })).toBe('unsupported_asset')
    expect(await code({ chain: 'tron', asset: 'USDT' })).toBe('unsupported_asset')
    expect(await code({ chain: 'constructor' })).toBe('unsupported_asset')
    expect(await code({ recipient: SOL_YOU })).toBe('bad_address')
    expect(await code({ recipient: ME })).toBe('bad_address')
    expect(await code({ recipient: YOU.replace('E3', 'e3') })).toBe('bad_address')
    expect(await code({ recipient: `0x${'0'.repeat(40)}` })).toBe('bad_address')
    expect(await code({ asset: 'USDC', recipient: USDC.toLowerCase() })).toBe('bad_address')
    expect(await code({ amount: '11' })).toBe('insufficient_balance')
    // All of it leaves nothing for the network fee.
    expect(await code({ amount: '10' })).toBe('insufficient_balance')
    expect(await code({ asset: 'USDC', amount: '50.000001' })).toBe('insufficient_balance')
    for (const amount of ['0', '-1', '1e5', '1.0000000000000000001']) expect((await call('POST', '/transfers', ask({ amount }))).status, amount).toBe(400)
    expect((await call('POST', '/transfers', ask({ asset: 'USDC', amount: '1.0000001' }))).status).toBe(400)
    node.eth_estimateGas = new Error('execution reverted')
    expect(await code({})).toBe('transaction_rejected')
    node.eth_getBalance = new Error('busy')
    expect(await code({})).toBe('route_unavailable')
  })

  it('stops when Klyro has paused the network', async () => {
    await setSwitch(ctx, 'evm', 'monad', false, null, 'test')
    try {
      expect((await send()).code).toBe('chain_paused')
    } finally {
      await setSwitch(ctx, 'evm', 'monad', true, null, 'test')
      forgetSwitches()
    }
  })
})

describe('sending on Solana, Sui and Stellar', () => {
  it('SOL is a system transfer', async () => {
    const t = (await sol()).transfer
    const last = SolTransaction.from(Buffer.from(t.tx.transaction, 'base64')).instructions.at(-1)!
    expect([last.programId.toBase58(), last.keys[1].pubkey.toBase58(), last.data.readBigUInt64LE(4)]).toEqual([system, SOL_YOU, 1_000_000_000n])
  })

  it('a Solana token opens the recipient account when there is none', async () => {
    node.getMultipleAccounts = { value: [wallet(5e9), wallet(1), token(9_000_000n), null] }
    const t = (await sol({ asset: 'USDC', amount: '2' })).transfer
    const tx = SolTransaction.from(Buffer.from(t.tx.transaction, 'base64'))
    const last = tx.instructions.at(-1)!
    expect([t.opensAccount, tx.instructions.length]).toEqual([true, 4])
    expect(last.keys.map((k) => k.pubkey.toBase58())).toEqual([String(tokenAccountOf(SOL_ME, SOL_USDC)), SOL_USDC, String(tokenAccountOf(SOL_YOU, SOL_USDC)), SOL_ME])
    expect([last.data[0], last.data.readBigUInt64LE(1), last.data[9]]).toEqual([12, 2_000_000n, 6])
    node.getMultipleAccounts = { value: [wallet(5e9), wallet(1), token(9_000_000n), token(0n)] }
    expect((await sol({ asset: 'USDC', amount: '2' })).transfer.opensAccount).toBe(false)
    expect((await sol({ asset: 'USDC', amount: '10' })).code).toBe('insufficient_balance')
  })

  it('refuses a token account as the recipient, and too little SOL for a new address', async () => {
    node.getMultipleAccounts = { value: [wallet(5e9), token(1n)] }
    expect((await sol()).code).toBe('bad_address')
    node.getMultipleAccounts = { value: [wallet(5e9), null] }
    expect((await sol({ amount: '0.0001' })).code).toBe('below_minimum')
  })

  it('refuses more SUI than the sender holds', async () => {
    const [a, b] = [`0x${'ab'.repeat(32)}`, `0x${'cd'.repeat(32)}`]
    expect((await send({ chain: 'sui', asset: 'SUI', sender: a, recipient: b, amount: '6' })).code).toBe('insufficient_balance')
    expect((await send({ chain: 'sui', asset: 'SUI', sender: a, recipient: YOU, amount: '1' })).code).toBe('bad_address')
  })

  it('XLM and USDC are ordinary Stellar payments, and keep the reserve', async () => {
    const op = async (over = {}) => (TransactionBuilder.fromXDR((await xlmTo(over)).transfer.tx.xdr, stellarNet(ctx)!.passphrase).operations[0] as any)
    expect(await op()).toMatchObject({ type: 'payment', destination: G2, amount: '10.0000000', asset: Asset.native() })
    expect(await op({ asset: 'USDC' })).toMatchObject({ asset: new Asset('USDC', stellarNet(ctx)!.usdcIssuer) })
    // 1.5 XLM is the reserve of an account with one trustline.
    expect((await xlmTo({ amount: '98.5' })).code).toBe('insufficient_balance')
    expect((await xlmTo({ amount: '98.4' })).transfer.amount).toBe('98.4')
    expect((await xlmTo({ sender: StrKey.encodeContract(Keypair.random().rawPublicKey()) })).code).toBe('bad_address')
    expect((await xlmTo({ recipient: StrKey.encodeContract(Keypair.random().rawPublicKey()) })).code).toBe('bad_address')
  })
})

describe('checking who was paid', () => {
  const status = async (chain: string, hash: string) => (await call('GET', `/transfers/${chain}/${hash}`)).json.status
  const topic = (a: string) => pad(a.toLowerCase() as `0x${string}`)
  const mined = (over: Record<string, unknown> = {}, value = 0n) => {
    node.eth_getTransactionReceipt = { status: '0x1', blockNumber: '0x64', logs: [], ...over }
    node.eth_getTransactionByHash = { from: ME, to: YOU, value: toHex(value) }
    node.eth_getBlockByNumber = { number: '0x64', timestamp: '0x64' }
  }

  it('MON received, and whether it is final', async () => {
    mined({}, 1_500_000_000_000_000_000n)
    expect(await status('monad', HASH)).toEqual({ chain: 'monad', txHash: HASH, state: 'confirmed', final: true, at: '1970-01-01T00:01:40.000Z', received: [{ address: YOU, asset: 'MON', amount: '1.5' }], sent: [{ address: ME, asset: 'MON', amount: '1.5' }] })
    node.eth_getBlockByNumber = { number: '0x63' }
    expect((await status('monad', HASH)).final).toBe(false)
  })

  it('counts the real token only, and nothing from a failed transaction', async () => {
    const log = (address: string) => ({ address, topics: [TRANSFER, topic(ME), topic(YOU)], data: pad(toHex(5_000_000n)) })
    mined({ logs: [log(USDC), log(`0x${'66'.repeat(20)}`)] })
    expect((await status('monad', HASH)).received).toEqual([{ address: YOU, asset: 'USDC', amount: '5' }])
    mined({ status: '0x0' }, 10n ** 18n)
    expect(await status('monad', HASH)).toMatchObject({ state: 'failed', received: [] })
  })

  it('not seen is waiting, and a node that is down is an error', async () => {
    mined()
    node.eth_getTransactionReceipt = null
    expect(await status('monad', HASH)).toMatchObject({ state: 'waiting', final: false })
    node.eth_getTransactionReceipt = new Error('down')
    expect((await call('GET', `/transfers/monad/${HASH}`)).status).toBe(503)
    expect((await call('GET', '/transfers/monad/abc')).status).toBe(400)
  })

  it('Solana: a token payment, without the deposit inside its account', async () => {
    const [sig, dst] = ['5'.repeat(88), String(tokenAccountOf(SOL_YOU, SOL_USDC))]
    const bal = (accountIndex: number, owner: string, amount: string) => ({ accountIndex, mint: SOL_USDC, owner, uiTokenAmount: { amount } })
    node.getTransaction = { blockTime: 100, meta: { err: null, preBalances: [100, 0, 7], postBalances: [50, 40, 7], preTokenBalances: [bal(2, SOL_ME, '900')], postTokenBalances: [bal(2, SOL_ME, '400'), bal(1, SOL_YOU, '500')] }, transaction: { message: { accountKeys: [SOL_ME, dst, new PublicKey(1).toBase58()].map((pubkey) => ({ pubkey })) } } }
    node.getSignatureStatuses = { value: [{ confirmationStatus: 'finalized' }] }
    expect(await status('sol', sig)).toEqual({ chain: 'sol', txHash: sig, state: 'confirmed', final: true, at: '1970-01-01T00:01:40.000Z', received: [{ address: SOL_YOU, asset: 'USDC', amount: '0.0005' }], sent: [{ address: SOL_ME, asset: 'USDC', amount: '0.0005' }, { address: SOL_ME, asset: 'SOL', amount: '0.00000005' }] })
  })

  it('Sui and Stellar', async () => {
    const [digest, to] = ['A'.repeat(44), `0x${'cd'.repeat(32)}`]
    expect((await status('sui', digest)).state).toBe('waiting')
    sui.tx = { status: { success: true }, checkpoint: '5', timestampMs: 100_000, balanceChanges: [{ coinType: `0x${'0'.repeat(63)}2::sui::SUI`, address: to, amount: '2000000000' }, { coinType: '0x9::fake::USDC', address: to, amount: '5' }] }
    expect(await status('sui', digest)).toMatchObject({ state: 'confirmed', final: true, received: [{ address: to, asset: 'SUI', amount: '2' }] })
    const hash = 'ab'.repeat(32)
    expect((await status('stellar', hash)).state).toBe('waiting')
    effects = [{ type: 'account_debited', account: G, asset_type: 'native', amount: '3.0000000' }, { type: 'account_credited', account: G2, asset_type: 'native', amount: '3.0000000' }, { type: 'account_credited', account: G2, asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: G, amount: '9.0000000' }]
    expect((await status('stellar', hash)).received).toEqual([{ address: G2, asset: 'XLM', amount: '3' }])
  })
})
