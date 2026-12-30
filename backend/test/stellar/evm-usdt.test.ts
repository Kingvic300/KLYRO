/**
 * Sending USDT from the wallet's own account on an EVM network: what the server prepares passes the phone's own check, its fee is in
 * USDT, and USDT is refused where it can't go (Circle, the coin swap, a network without it). No network here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { p256 } from '@noble/curves/nist.js'
import { encodeFunctionData, type Address, type Hex } from 'viem'
import { entryPoint06Address, getUserOperationHash } from 'viem/account-abstraction'
import { checkEvmOwners, checkEvmSend, EVM_USDT } from '@klyro/sdk/verify/evm'
import type { Asset, EvmNet } from '../../src/gateway/evm-wallet'

const key = p256.getPublicKey(new Uint8Array(32).fill(7), true)
const WALLET = `C${'A'.repeat(55)}`
const BOB = '0x2222222222222222222222222222222222222222'
const COLLECTOR = '0x3333333333333333333333333333333333333333'
const bal = { native: 0n, usdc: 0n, usdt: 0n }
let owners: Hex[] | null = null

vi.mock('../../src/gateway/evm-wallet', async (orig) => {
  const real = await orig<typeof import('../../src/gateway/evm-wallet')>()
  return {
    ...real,
    sponsor: () => ({ signer: { address: COLLECTOR }, paymaster: `0x${'5'.repeat(40)}` }),
    balancesOn: async () => bal,
    ownersOn: async () => owners,
    paymasterDeposit: async () => 10n ** 21n,
    publicClient: () => ({ estimateFeesPerGas: async () => ({ maxFeePerGas: 1_000_000n }), getBalance: async () => 10n ** 21n }),
    buildOperation: async (n: EvmNet, _s: unknown, sender: Address, _f: unknown, _d: boolean, calls: { to: Address; value: bigint; data: Hex }[]) => {
      const callData = encodeFunctionData({ abi: real.WALLET_ABI, functionName: 'executeBatch', args: [calls.map((c) => ({ target: c.to, value: c.value, data: c.data }))] })
      const op = { sender, nonce: 0n, initCode: '0x' as Hex, callData, callGasLimit: 1n, verificationGasLimit: 1n, preVerificationGas: 1n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, paymasterAndData: `0x${'5'.repeat(40)}aa` as Hex, signature: '0x' as Hex }
      return { op, hash: getUserOperationHash({ chainId: n.chain.id, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: op }) }
    },
  }
})
vi.mock('../../src/gateway/market', async (orig) => ({ ...(await orig<object>()), usdPrice: async () => 3000 }))
vi.mock('../../src/chains/switches', () => ({ assertChainEnabled: async () => {} }))
vi.mock('../../src/service/stellar/locks', () => ({ assertNotLocked: async () => {} }))
const cents = vi.hoisted(() => ({ asked: [] as unknown[] }))
vi.mock('../../src/service/stellar/night-guard', () => ({ centsOf: async (_c: unknown, a: string, coin: unknown) => (cents.asked.push([a, coin]), 0), nightRisk: async (_c: unknown, _w: unknown, x: { cents: () => Promise<number> }) => (await x.cents(), null), takeNight: async () => null }))
vi.mock('../../src/service/stellar/net', () => ({ stellarNet: () => ({ name: 'mainnet' }) }))
vi.mock('../../src/service/stellar/state', () => ({ walletKeys: async () => ({ passkeys: [Buffer.from(key).toString('base64')], recovery: null }) }))
vi.mock('../../src/service/identity.service', () => ({ identityOf: async () => ({ id: 'i', publicKey: Buffer.from(key) }) }))

const { EvmWalletService } = await import('../../src/service/evm-wallet.service')
const { ownerOf, walletAddressOf } = await import('../../src/gateway/evm-wallet')
const kept: string[] = []
const ctx = {
  cfg: { STELLAR_NETWORK: 'mainnet', EVM_WALLETS_ENABLED: true, EVM_WALLET_NETWORKS: 'base,monad,injective', EVM_SPONSOR_DAILY_OPS: 20, EVM_FEE_MIN_USD: 0.02, EVM_FEE_MARKUP_BPS: 1000, CCTP_BURN_FROM: 'base,monad', CCTP_CHAINS: '', KYBERSWAP_ENABLED: false },
  redis: { get: async () => null, set: async (_k: string, v: string) => (kept.push(v), 'OK') },
  log: { warn() {}, error() {}, info() {} },
} as never
const svc = new EvmWalletService(ctx)
const req = (body: object) => ({ rawBody: Buffer.from(JSON.stringify(body)), body: Buffer.from(JSON.stringify(body)) }) as never
const ask = (over: Record<string, unknown>) => svc.prepare(req({ wallet: WALLET, publicKey: Buffer.from(key).toString('base64'), network: 'base', to: BOB, asset: 'USDT', amount: '10', ...over })) as Promise<any>
const mine = [ownerOf(key)]

beforeEach(() => {
  Object.assign(bal, { native: 0n, usdc: 0n, usdt: 11_000_000n })
  owners = mine
  kept.length = 0
  cents.asked.length = 0
})

describe('USDT from an EVM wallet', () => {
  it('is prepared as USDT, with the fee in USDT and no ETH needed, and passes the phone’s check', async () => {
    const r = await ask({})
    expect(r.blocked).toBe(false)
    expect(r.preview).toMatchObject({ title: 'Send 10 USDT', fee: { amount: '0.02', asset: 'USDT' }, effects: [{ asset: 'USDT', delta: '-10.02' }] })
    expect(r.request).toMatchObject({ asset: 'USDT', amount: '10', to: BOB })
    const check = { op: r.op, chainId: 8453, challenge: r.challenge, to: BOB, asset: 'USDT' as Asset, amount: '10', native: 'ETH', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', fee: r.preview.fee.amount, owners: mine }
    expect(() => checkEvmSend(check)).not.toThrow()
    expect(() => checkEvmSend({ ...check, asset: 'USDC' })).toThrow(/other than USDC/)
    // The night limit counts it as dollars.
    expect(cents.asked).toEqual([['10', null]])
  })
  it('counts only USDT towards a USDT send, and says so', async () => {
    Object.assign(bal, { usdc: 50_000_000n, usdt: 5_000_000n })
    expect((await ask({})).preview.risks[0]).toMatchObject({ code: 'balance', title: 'Not enough USDT' })
    Object.assign(bal, { usdt: 10_000_000n })
    const r = await ask({})
    expect(r).toMatchObject({ id: null, blocked: true })
    expect(r.preview.risks[0].explain).toMatch(/Send at most 9.98 USDT/)
    expect(kept).toEqual([])
  })
  it('refuses it through Circle, into the network’s coin, and on Injective', async () => {
    await expect(ask({ to: undefined, burn: { recipient: WALLET } })).rejects.toThrow(/Circle only moves USDC/)
    await expect(ask({ to: undefined, toNative: true })).rejects.toThrow(/Only USDC/)
    await expect(ask({ network: 'injective' })).rejects.toThrow(/USDT is not on Injective/)
  })
  it('still sends USDC as USDC', async () => {
    Object.assign(bal, { usdc: 11_000_000n, usdt: 0n })
    const r = await ask({ asset: 'USDC' })
    expect(() => checkEvmSend({ op: r.op, chainId: 8453, challenge: r.challenge, to: BOB, asset: 'USDC', amount: '10', native: 'ETH', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', fee: r.preview.fee.amount, owners: mine })).not.toThrow()
  })
  it('lists the contract and the balance only where USDT is', async () => {
    const nets = svc.config().networks!
    expect(nets.map((n) => [n.id, n.usdt])).toEqual([['monad', EVM_USDT[143]], ['injective', undefined], ['base', EVM_USDT[8453]]].sort((a, b) => nets.findIndex((n) => n.id === a[0]) - nets.findIndex((n) => n.id === b[0])))
    const h = await svc.home(WALLET)
    expect(h.address.toLowerCase()).toBe(walletAddressOf(key).toLowerCase())
    const at = (id: string) => (h.networks.find((n) => n.id === id) as { balances: Record<string, string> }).balances
    expect(at('base').USDT).toBe('11')
    expect('USDT' in at('injective')).toBe(false)
  })
  it('pays for a device change in USDT only when nothing else can', async () => {
    owners = [...mine, `0x${'ab'.repeat(64)}`]
    const change = () => svc.prepareDevices(req({ wallet: WALLET, publicKey: Buffer.from(key).toString('base64'), network: 'base' })) as Promise<any>
    const r = await change()
    expect(r.preview.fee.asset).toBe('USDT')
    expect(() => checkEvmOwners({ op: r.op, chainId: 8453, challenge: r.challenge, sender: walletAddressOf(key), owners: mine, fee: r.preview.fee.amount, feeAsset: 'USDT', native: 'ETH', usdc: BOB })).not.toThrow()
    Object.assign(bal, { usdc: 1_000_000n })
    expect((await change()).preview.fee.asset).toBe('USDC')
    Object.assign(bal, { usdc: 0n, native: 10n ** 18n })
    expect((await change()).preview.fee.asset).toBe('ETH')
  })
})
