/** Claim links on Base and Monad: claimed once, by one person, only to the address they chose. The network is stood in for by a small fake. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { concat, decodeFunctionData, encodeFunctionData, getAddress, parseUnits, type Address, type Hex } from 'viem'
import { entryPoint06Address, getUserOperationHash } from 'viem/account-abstraction'
import { checkEvmClaim, checkEvmLinkCancel, checkEvmSend, evmLinkAddress, evmLinkCancel, evmLinkCreate, evmLinkKey, evmLinkPayout } from '@klyro/sdk/verify/evm'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import type { EvmNet, Op06, Sponsor } from '../../src/gateway/evm-wallet'

const addr = (c: string) => `0x${c.repeat(40)}` as Address
const SENDER = addr('1')
const ADA = addr('a')
const BOLA = addr('b')
const USDC = addr('4')
const PAYMASTER = `${addr('5')}aa` as Hex
const world = vi.hoisted(() => ({ usdc: 0n, native: 0n, code: undefined as string | undefined, down: false, answerLost: false, landed: null as string | null, rejects: false, sent: 0, nonce: 0n }))

type Call = { to: Address; value: bigint; data: Hex }
const n = { id: 'base', name: 'Base', chain: { id: 8453 }, usdc: USDC, native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: 'https://basescan.org' } as EvmNet

vi.mock('../../src/gateway/evm-wallet', async (original) => {
  const real = await original<typeof import('../../src/gateway/evm-wallet')>()
  return {
    ...real,
    evmNet: (_: unknown, id: string) => (id === 'base' ? n : null),
    balancesOn: async () => {
      if (world.down) throw new Error('no answer')
      return { native: world.native, usdc: world.usdc }
    },
    publicClient: () => ({
      getCode: async () => world.code,
      estimateGas: async () => {
        if (world.rejects) throw new Error('execution reverted')
        return 50_000n
      },
    }),
    buildOperation: async (_n: unknown, _s: unknown, sender: Address, owners: Hex[], deployed: boolean, calls: Call[]) => built(sender, deployed ? '0x' : createOf(owners), calls),
    submitOperation: async (_c: unknown, _n: unknown, op: Op06) => {
      // One nonce, one winner: a second operation is refused before it is sent.
      if (op.nonce !== world.nonce) throw new Error('AA25 invalid account nonce')
      world.nonce += 1n
      world.sent += 1
      world.usdc = 0n
      world.code = '0x60'
      if (world.answerLost) {
        world.landed = '0xlost'
        throw new Error('timeout')
      }
      return { hash: '0xpaid', success: true, pending: false, explorer: '' }
    },
    landed: async () => world.landed,
  }
})
const { WALLET_ABI, transferCall } = await import('../../src/gateway/evm-wallet')
const { findLink, keepLink, linkClosed, linkMade, linksOf, prepareClaim, publicLink, submitClaim } = await import('../../src/service/evm-links')

const createOf = (owners: Hex[]) => {
  const c = evmLinkCreate(`0x${owners[0]!.slice(26)}`, `0x${owners[1]!.slice(26)}`)
  return concat([c.target, c.data])
}
function built(sender: Address, initCode: Hex, calls: Call[], paymasterAndData: Hex = PAYMASTER) {
  const callData = calls.length === 1 ? encodeFunctionData({ abi: WALLET_ABI, functionName: 'execute', args: [calls[0]!.to, calls[0]!.value, calls[0]!.data] }) : encodeFunctionData({ abi: WALLET_ABI, functionName: 'executeBatch', args: [calls.map((c) => ({ target: c.to, value: c.value, data: c.data }))] })
  const op: Op06 = { sender, nonce: world.nonce, initCode, callData, callGasLimit: 1n, verificationGasLimit: 1n, preVerificationGas: 1n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, paymasterAndData, signature: '0x' }
  return { op, hash: getUserOperationHash({ chainId: 8453, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: op }) }
}
const wire = (b: ReturnType<typeof built>) => ({ op: Object.fromEntries(Object.entries(b.op).map(([k, v]) => [k, String(v)])), challenge: b.hash, chainId: 8453 })
const asCall = (c: { target: Address; value: bigint; data: Hex }): Call => ({ to: c.target, value: c.value, data: c.data })

describe('the check on the device', () => {
  const k = evmLinkKey()
  const money = { key: k.address, owner: SENDER, asset: 'USDC' as const, amount: '5', usdc: USDC }
  const at = evmLinkAddress(k.address, SENDER)
  const init = createOf([`0x${k.address.slice(2).padStart(64, '0')}`, `0x${SENDER.slice(2).padStart(64, '0')}`])
  const pay = asCall(evmLinkPayout(money, ADA))
  const claim = (b = built(at, init, [pay]), more: object = {}) => () => checkEvmClaim({ ...wire(b), ...money, to: ADA, ...more })
  it('signs only a claim that empties this link to the person', () => {
    expect(claim()).not.toThrow()
    expect(claim(built(at, '0x', [pay]))).not.toThrow()
    expect(claim(built(at, init, [asCall(evmLinkPayout({ ...money, asset: 'native' }, ADA))]), { asset: 'native' })).not.toThrow()
    expect(claim(undefined, { to: BOLA })).toThrow(/someone else/)
    expect(claim(undefined, { amount: '6' })).toThrow(/another amount/)
    expect(claim(undefined, { owner: BOLA })).toThrow(/different wallet/)
    expect(claim(built(at, init, [pay, asCall(evmLinkPayout({ ...money, amount: '1' }, BOLA))]))).toThrow(/someone else/)
    expect(claim(built(at, createOf([`0x${'2'.padStart(64, '0')}`, `0x${'3'.padStart(64, '0')}`]), [pay]))).toThrow(/another link/)
    expect(claim(built(at, init, [pay], '0x'))).toThrow(/gas/)
  })
  it('takes the money back only to the wallet that made the link, and does nothing else', () => {
    const back = evmLinkCancel(money).map(asCall)
    const cancel = (calls: Call[], more: object = {}) => () => checkEvmLinkCancel({ ...wire(built(SENDER, '0x', calls)), ...money, owners: [], ...more })
    expect(cancel(back)).not.toThrow()
    expect(cancel([...back, asCall(evmLinkPayout(money, BOLA))])).toThrow(/more than/)
    expect(cancel([back[0]!, { ...back[1]!, data: encodeFunctionData({ abi: WALLET_ABI, functionName: 'execute', args: [getAddress(USDC), 0n, evmLinkPayout(money, BOLA).data] }) }])).toThrow(/more than/)
    expect(cancel(back, { amount: '4' })).toThrow(/more than/)
    expect(cancel(back, { owner: BOLA })).toThrow(/different wallet/)
  })
  it('puts money only in the link this device made', () => {
    const make = (to: Address) => wire(built(SENDER, '0x', [transferCall(n, 'USDC', to, parseUnits('5', 6)), transferCall(n, 'USDC', addr('3'), 50_000n)]))
    const ask = { asset: 'USDC' as const, amount: '5', native: 'ETH', usdc: USDC, fee: '0.05', owners: [], to: at }
    expect(() => checkEvmSend({ ...make(at), ...ask })).not.toThrow()
    expect(() => checkEvmSend({ ...make(evmLinkAddress(k.address, BOLA)), ...ask })).toThrow(/different/)
  })
  it('reads a key back from its secret', () => expect(evmLinkKey(k.secret).address).toBe(k.address))
})

describe('claiming once', () => {
  let ctx: Ctx
  let k: ReturnType<typeof evmLinkKey>
  const canPay = async () => {}
  const prepare = (to: Address) => prepareClaim(ctx, {} as Sponsor, k.address, to, canPay)
  const claim = async (to: Address) => {
    const p = await prepare(to)
    return async () => submitClaim(ctx, k.address, p.id, await k.sign(p.challenge))
  }
  const keep = (more: object = {}) => keepLink(ctx, { key: k.address, address: evmLinkAddress(k.address, SENDER).toLowerCase(), wallet: 'CEVMLINKS', sender: SENDER, network: 'base', asset: 'USDC', amount: '5', note: 'Lunch', ...more })
  beforeAll(async () => {
    ctx = await testCtx()
  })
  afterAll(async () => {
    await ctx.db.query(`delete from evm_links where wallet = 'CEVMLINKS'`)
    await closeCtx(ctx)
  })
  beforeEach(async () => {
    Object.assign(world, { usdc: 5_000_000n, native: 0n, code: undefined, down: false, answerLost: false, landed: null, rejects: false, sent: 0, nonce: 0n })
    k = evmLinkKey()
    await keep()
  })

  it('shows what is in it, pays the person, then says it is taken', async () => {
    expect(await publicLink(ctx, k.address)).toMatchObject({ state: 'open', amount: '5', symbol: 'USDC', networkName: 'Base', note: 'Lunch', owner: SENDER })
    expect(await (await claim(ADA))()).toMatchObject({ hash: '0xpaid', to: getAddress(ADA) })
    expect(await publicLink(ctx, k.address)).toMatchObject({ state: 'claimed' })
    await expect(prepare(BOLA)).rejects.toMatchObject({ code: 'claimed' })
    expect(await findLink(ctx, k.address)).toMatchObject({ claimed_to: ADA, claim_tx: '0xpaid' })
  })
  it('pays one of two people who claim at the same moment', async () => {
    const both = await Promise.all([claim(ADA), claim(BOLA)])
    const r = await Promise.allSettled(both.map((f) => f()))
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(world.sent).toBe(1)
    const lost = r.find((x) => x.status === 'rejected') as PromiseRejectedResult
    expect(['busy', 'claimed']).toContain(lost.reason.code)
  })
  it('gives the same answer when the same claim is sent twice, or its answer was lost', async () => {
    const again = await claim(ADA)
    await again()
    expect(await again()).toMatchObject({ hash: '0xpaid' })
    expect(world.sent).toBe(1)
    k = evmLinkKey()
    await keep()
    Object.assign(world, { usdc: 5_000_000n, code: undefined, answerLost: true })
    expect(await (await claim(ADA))()).toMatchObject({ hash: '0xlost' })
  })
  it('needs the link’s own key', async () => {
    const p = await prepare(ADA)
    await expect(submitClaim(ctx, k.address, p.id, await evmLinkKey().sign(p.challenge))).rejects.toMatchObject({ code: 'unauthorized' })
    expect(world.sent).toBe(0)
  })
  it('refuses an address that cannot take the money before any gas is paid', async () => {
    world.rejects = true
    await expect(prepare(ADA)).rejects.toMatchObject({ code: 'recipient' })
    world.rejects = false
    await expect(prepare(USDC)).rejects.toThrow(/can hold money/)
    await expect(prepare(evmLinkAddress(k.address, SENDER))).rejects.toThrow(/can hold money/)
  })
  it('stops paying gas for a link that keeps failing', async () => {
    await ctx.db.query('update evm_links set tries = 4 where key = $1', [k.address])
    await expect(prepare(ADA)).rejects.toMatchObject({ code: 'limit' })
  })
  it('never calls a link claimed because a node is behind or silent', async () => {
    await linkMade(ctx, k.address)
    world.usdc = 0n
    expect(await publicLink(ctx, k.address)).toMatchObject({ state: 'open' })
    await expect(prepare(ADA)).rejects.toThrow(/no money in it yet/)
    world.down = true
    expect((await linksOf(ctx, 'CEVMLINKS')).items.find((l) => l.key === k.address)).toMatchObject({ state: 'unknown' })
  })
  it('says cancelled once the sender has the money back, even when the answer was slow', async () => {
    await linkMade(ctx, k.address)
    await linkClosed(ctx, k.address, { to: SENDER, tx: '0xback', pending: true })
    expect(await publicLink(ctx, k.address)).toMatchObject({ state: 'open' })
    Object.assign(world, { usdc: 0n, code: '0x60' })
    expect(await publicLink(ctx, k.address)).toMatchObject({ state: 'cancelled' })
    await expect(prepare(ADA)).rejects.toMatchObject({ code: 'cancelled' })
  })
  it('cannot be made twice, or taken over by another account', async () => {
    await expect(keep({ wallet: 'COTHER' })).rejects.toMatchObject({ code: 'link_used' })
    await linkMade(ctx, k.address)
    await expect(keep({ amount: '9' })).rejects.toMatchObject({ code: 'link_used' })
    await expect(findLink(ctx, 'nonsense')).rejects.toThrow(/not a claim link/)
  })
  it('cancels through the link’s own wallet, so any of the sender’s devices can', () => {
    const [, second] = evmLinkCancel({ key: k.address, owner: SENDER, asset: 'USDC', amount: '5', usdc: USDC })
    const d = decodeFunctionData({ abi: WALLET_ABI, data: second!.data })
    expect(second!.target).toBe(evmLinkAddress(k.address, SENDER))
    expect(d.args).toEqual([getAddress(USDC), 0n, evmLinkPayout({ key: k.address, owner: SENDER, asset: 'USDC', amount: '5', usdc: USDC }, SENDER).data])
  })
})
