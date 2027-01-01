/**
 * Networks where people pay their own gas and a bundler sends (EVM_USER_GAS_NETWORKS): what is prepared passes the phone's check and only
 * up to the fee shown, being short of the coin says by how much, and a send nobody can vouch for is pending, never failed or repeated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { p256 } from '@noble/curves/nist.js'
import { encodeAbiParameters, encodeFunctionData, keccak256, parseEther, toHex, type Address, type Hex } from 'viem'
import { entryPoint06Address } from 'viem/account-abstraction'
import { checkEvmOwners, checkEvmSend } from '@klyro/sdk/verify/evm'
import { BundlerError, bundlerAt } from '../../src/gateway/bundler'

const key = p256.getPublicKey(new Uint8Array(32).fill(7), true)
const WALLET = `C${'A'.repeat(55)}`
const BOB = '0x2222222222222222222222222222222222222222'
const TX = `0x${'ab'.repeat(32)}` as Hex
const URL = 'https://bundler.example/v2/{chainId}/rpc?apikey=SECRET'
const bal = { native: 0n, usdc: 0n, usdt: 0n }
const chain = { owners: null as Hex[] | null, credit: 0n, receipt: null as object | null }
/** What the bundler answers, by method. A function can throw, like a dropped connection. */
let bundler: Record<string, unknown> = {}
const asked: { url: string; method: string; params: any[] }[] = []

const node = {
  estimateFeesPerGas: async () => ({ maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 20_000_000n }),
  readContract: async ({ functionName }: { functionName: string }) => (functionName === 'balanceOf' ? chain.credit : 0n),
  estimateGas: async () => 220_000n,
  call: async () => ({}),
  getBlockNumber: async () => 1000n,
  getLogs: async () => [],
  getTransactionReceipt: async () => {
    if (!chain.receipt) throw new Error('not found')
    return chain.receipt
  },
}
vi.mock('viem', async (orig) => ({ ...(await orig<object>()), createPublicClient: () => node }))
vi.mock('../../src/gateway/market', async (orig) => ({ ...(await orig<object>()), usdPrice: async () => 2000 }))
vi.mock('../../src/chains/switches', () => ({ assertChainEnabled: async () => {} }))
vi.mock('../../src/service/stellar/locks', () => ({ assertNotLocked: async () => {} }))
vi.mock('../../src/service/stellar/night-guard', () => ({ centsOf: async () => 0, nightRisk: async () => null, takeNight: async () => null }))
vi.mock('../../src/service/stellar/net', () => ({ stellarNet: () => ({ name: 'mainnet' }) }))
vi.mock('../../src/service/stellar/state', () => ({ walletKeys: async () => ({ passkeys: [Buffer.from(key).toString('base64')], recovery: null }) }))
vi.mock('../../src/service/identity.service', () => ({ identityOf: async () => ({ id: 'i', publicKey: Buffer.from(key) }) }))

const gw = await import('../../src/gateway/evm-wallet')
const { EvmWalletService } = await import('../../src/service/evm-wallet.service')
const { sendsOf } = await import('../../src/service/chain-events')

const store = new Map<string, string>()
const sql: { q: string; v: unknown[] }[] = []
let rows: object[] = []
const fetcher = (async (url: string, init: { body: string }) => {
  const { method, params } = JSON.parse(init.body)
  asked.push({ url, method, params })
  const a = bundler[method]
  const r = typeof a === 'function' ? a(params) : a
  return { status: 200, json: async () => (r instanceof Error ? { error: { message: r.message } } : { result: r ?? null }) }
}) as never
const multi = () => ({ incr: () => multi(), expire: () => multi(), exec: async () => [[null, 1]] })
const ctx = {
  cfg: { STELLAR_NETWORK: 'mainnet', EVM_WALLETS_ENABLED: true, EVM_WALLET_NETWORKS: 'ethereum,base', EVM_USER_GAS_NETWORKS: 'ethereum', EVM_BUNDLER_URL: URL, EVM_RELAYER_KEY: `0x${'11'.repeat(32)}`, EVM_PAYMASTER_OWNER: BOB, EVM_SPONSOR_DAILY_OPS: 20, EVM_FEE_MIN_USD: 0.02, EVM_FEE_MARKUP_BPS: 1000, CCTP_BURN_FROM: '', CCTP_CHAINS: '', KYBERSWAP_ENABLED: true },
  fetch: fetcher,
  db: { query: async (q: string, v: unknown[]) => (sql.push({ q, v }), { rows }) },
  redis: { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => (store.set(k, v), 'OK'), del: async (k: string) => store.delete(k), decr: async () => 0, multi },
  log: { warn() {}, error() {}, info() {} },
} as never
const net = gw.evmNet(ctx, 'ethereum')!
const svc = new EvmWalletService(ctx)
const req = (body: object) => ({ rawBody: Buffer.from(JSON.stringify(body)), body: Buffer.from(JSON.stringify(body)) }) as never
const publicKey = Buffer.from(key).toString('base64')
const ask = (over: Record<string, unknown> = {}) => svc.prepare(req({ wallet: WALLET, publicKey, network: 'ethereum', to: BOB, asset: 'USDC', amount: '10', ...over })) as Promise<any>
const mine = [gw.ownerOf(key)]
const check = (r: any, over: object = {}) => checkEvmSend({ op: r.op, chainId: 1, challenge: r.challenge, to: BOB, asset: 'USDC', amount: '10', native: 'ETH', usdc: net.usdc, fee: r.preview.fee.amount, ownGas: true, owners: mine, ...over })
const EVENT = keccak256(toHex('UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)'))
const ev = (opHash: string, success: boolean) => ({ address: entryPoint06Address, topics: [EVENT, opHash], data: encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }], [0n, success, 1n, 1n]) })
const signed = { sender: BOB as Address, nonce: 0n, initCode: '0x' as Hex, callData: encodeFunctionData({ abi: gw.WALLET_ABI, functionName: 'execute', args: [BOB, 1n, '0x'] }), callGasLimit: 1n, verificationGasLimit: 1n, preVerificationGas: 1n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, paymasterAndData: '0x' as Hex, signature: '0x12' as Hex }

beforeEach(() => {
  Object.assign(bal, { native: parseEther('0.01'), usdc: 50_000_000n, usdt: 0n })
  Object.assign(chain, { owners: mine, credit: 0n, receipt: null })
  Object.assign(node, {
    getBalance: async () => bal.native,
    getCode: async () => (chain.owners ? '0x01' : '0x'),
    readContract: async ({ functionName, address, args }: { functionName: string; address: string; args?: [unknown] }) =>
      functionName === 'nextOwnerIndex' ? BigInt(chain.owners?.length ?? 0) : functionName === 'ownerAtIndex' ? chain.owners![Number(args![0])] : functionName === 'balanceOf' ? (address === entryPoint06Address ? chain.credit : address === net.usdc ? bal.usdc : bal.usdt) : 0n,
  })
  bundler = { eth_estimateUserOperationGas: { preVerificationGas: '0x11170', callGasLimit: '0x1', verificationGasLimit: '0x1' } }
  asked.length = 0
  sql.length = 0
  rows = []
  store.clear()
})

describe('a send paid with the person’s own ETH', () => {
  it('names no paymaster, pays Klyro nothing, and passes the phone’s check', async () => {
    const r = await ask()
    expect(r.blocked).toBe(false)
    expect(r.op.paymasterAndData).toBe('0x')
    expect(r.preview.effects).toEqual([{ asset: 'USDC', delta: '-10' }, { asset: 'ETH', delta: `-${r.preview.fee.amount}` }])
    expect(r.preview.fee).toMatchObject({ asset: 'ETH', amount: r.preview.gas.max })
    expect(() => check(r)).not.toThrow()
    expect(asked.map((a) => a.url)).toContain('https://bundler.example/v2/1/rpc?apikey=SECRET')
  })
  it('is refused by the phone when it could cost more than shown, or by a phone not told the person pays', async () => {
    const r = await ask()
    expect(() => check(r, { fee: '0.0000001' })).toThrow(/more than the one shown/)
    expect(() => check(r, { ownGas: false, fee: '0' })).toThrow(/pay its gas from your wallet/)
    expect(() => check(r, { to: WALLET.slice(0, 42) })).toThrow()
    expect(() => check(r, { amount: '11' })).toThrow(/different address or amount/)
  })
  it('has a ceiling no review can raise', async () => {
    Object.assign(bal, { native: parseEther('5') })
    bundler.pimlico_getUserOperationGasPrice = { standard: { maxFeePerGas: '0x174876e800', maxPriorityFeePerGas: '0x1' } } // 100 gwei
    const r = await ask()
    expect(() => check(r)).toThrow(/ETH network fee is too high/)
  })
  it('says how much ETH is missing, without asking the bundler', async () => {
    Object.assign(bal, { native: 0n })
    const r = await ask()
    expect(r).toMatchObject({ id: null, challenge: null, blocked: true })
    expect(r.preview.risks.map((x: { code: string }) => x.code)).toEqual(['gas'])
    expect(Number(r.preview.gas.short)).toBe(Number(r.preview.gas.max))
    expect(r.preview.gas.shortUsd).toBeGreaterThan(0)
    expect(asked.some((a) => a.method === 'eth_estimateUserOperationGas')).toBe(false)
  })
  it('counts what earlier sends left at the EntryPoint', async () => {
    Object.assign(bal, { native: 0n })
    chain.credit = parseEther('0.01')
    expect((await ask()).blocked).toBe(false)
  })
  it('leaves room for the gas when ETH itself is sent', async () => {
    const r = await ask({ asset: 'native', amount: '0.01' })
    expect(r.preview.risks[0]).toMatchObject({ code: 'gas', explain: expect.stringMatching(/^Send at most 0\.00\d+ ETH/) })
    const max = /Send at most ([\d.]+) ETH/.exec(r.preview.risks[0].explain)![1]!
    expect((await ask({ asset: 'native', amount: max })).blocked).toBe(false)
  })
  it('changes devices for the network fee alone', async () => {
    chain.owners = [...mine, `0x${'ab'.repeat(64)}`]
    const r = (await svc.prepareDevices(req({ wallet: WALLET, publicKey, network: 'ethereum' }))) as any
    const c = { op: r.op, chainId: 1, challenge: r.challenge, sender: gw.walletAddressOf(key), owners: mine, fee: r.preview.fee.amount, feeAsset: 'native' as const, native: 'ETH', usdc: net.usdc, ownGas: true }
    expect(() => checkEvmOwners(c)).not.toThrow()
    expect(() => checkEvmOwners({ ...c, ownGas: false })).toThrow()
  })
  it('refuses a payment the bundler says would fail, and is not blamed for the bundler’s own trouble', async () => {
    bundler.eth_estimateUserOperationGas = new Error('execution reverted')
    await expect(ask()).rejects.toMatchObject({ code: 'would_fail' })
    bundler.eth_estimateUserOperationGas = () => {
      throw new Error(`connect failed ${URL}`)
    }
    await expect(ask()).rejects.toMatchObject({ code: 'bundler' })
  })
  it('offers no links, Circle or swaps there, and says who pays', async () => {
    await expect(ask({ to: undefined, burn: { recipient: WALLET } })).rejects.toThrow()
    await expect(ask({ to: undefined, toNative: true })).rejects.toThrow(/not available on Ethereum/)
    await expect(svc.linkPrepare(WALLET, req({ publicKey, network: 'ethereum', key: BOB, asset: 'USDC', amount: '1' }))).rejects.toThrow(/Links can't be made/)
    const shown = svc.config().networks!
    expect(shown.map((n) => [n.id, (n as { userGas?: boolean }).userGas, n.toNative])).toEqual([['ethereum', true, false], ['base', undefined, true]])
    expect(JSON.stringify(shown)).not.toContain('SECRET')
  })
  it('stays off with no bundler to send', () => {
    const cfg = { EVM_WALLET_NETWORKS: 'ethereum,base', EVM_USER_GAS_NETWORKS: 'ethereum', STELLAR_NETWORK: 'mainnet' }
    expect(gw.evmNets({ cfg } as never).map((n) => n.id)).toEqual(['base'])
  })
})

describe('handing it to the bundler', () => {
  const hash = gw.operationHash(net, signed)
  const found = { receipt: { transactionHash: TX } }
  it('reads the end of this very operation, not of another in the same transaction', async () => {
    Object.assign(bundler, { eth_sendUserOperation: hash, eth_getUserOperationReceipt: found })
    chain.receipt = { status: 'success', logs: [ev(`0x${'9'.repeat(64)}`, true), ev(hash, false)] }
    expect(await gw.submitOperation(ctx, net, signed, 0)).toMatchObject({ hash: TX, success: false, pending: false })
    chain.receipt = { status: 'success', logs: [ev(`0x${'9'.repeat(64)}`, false), ev(hash, true)] }
    expect(await gw.submitOperation(ctx, net, signed, 0)).toMatchObject({ hash: TX, success: true })
  })
  it('does not believe a transaction that does not hold it', async () => {
    Object.assign(bundler, { eth_sendUserOperation: hash, eth_getUserOperationReceipt: found })
    chain.receipt = { status: 'success', logs: [ev(`0x${'9'.repeat(64)}`, true)] }
    expect(await gw.submitOperation(ctx, net, signed, 0)).toMatchObject({ hash: '', opHash: hash, pending: true })
  })
  it('takes a lost answer as unknown, and a no as a no', async () => {
    bundler.eth_sendUserOperation = () => {
      throw new Error('socket hang up')
    }
    expect(await gw.submitOperation(ctx, net, signed, 0)).toMatchObject({ pending: true, success: false })
    bundler.eth_sendUserOperation = new Error("AA21 didn't pay prefund")
    await expect(gw.submitOperation(ctx, net, signed, 0)).rejects.toThrow(/AA21/)
  })
  it('blocks another send until the unknown one is settled', async () => {
    store.set(`evm:pending:${WALLET}:ethereum`, hash)
    const r = await ask()
    expect(r.blocked).toBe(true)
    expect(r.preview.risks[0].code).toBe('pending')
    bundler.eth_getUserOperationReceipt = found
    chain.receipt = { status: 'success', logs: [ev(hash, true)] }
    expect((await ask()).blocked).toBe(false)
    expect(store.has(`evm:pending:${WALLET}:ethereum`)).toBe(false)
  })
  it('finds the transaction later for the history', async () => {
    rows = [{ id: '5', network: 'ethereum', to_address: BOB, asset: 'USDC', amount: '10', tx_hash: null, op_hash: hash, status: 'pending', at: new Date(), link: null }]
    expect((await sendsOf(ctx, WALLET)).items[0]).toMatchObject({ status: 'pending', tx: null, explorer: null })
    bundler.eth_getUserOperationReceipt = found
    chain.receipt = { status: 'success', logs: [ev(hash, true)] }
    expect((await sendsOf(ctx, WALLET)).items[0]).toMatchObject({ status: 'confirmed', tx: TX, explorer: `https://etherscan.io/tx/${TX}` })
    expect(sql.at(-1)!.v).toEqual(['5', 'confirmed', TX])
  })
  it('never lets the key out in an error', async () => {
    for (const f of [async () => { throw new Error(`failed ${URL}`) }, async () => ({ status: 401, json: async () => ({ error: { message: `bad key for ${URL}` } }) }), async () => ({ status: 502, json: async () => { throw new Error('html') } })]) {
      const e = (await bundlerAt(URL, 1, f as never)('x', []).catch((x: unknown) => x)) as BundlerError
      expect(e).toBeInstanceOf(BundlerError)
      expect(e.message).not.toMatch(/SECRET|bundler\.example/)
    }
    const refused = async (status: number) => ((await bundlerAt(URL, 1, (async () => ({ status, json: async () => null })) as never)('x', []).catch((x: unknown) => x)) as BundlerError).refused
    expect([await refused(429), await refused(502)]).toEqual([true, false])
  })
})
