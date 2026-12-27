/** LI.FI's answers are never trusted: another contract, receiver, amount, coin or a low minimum is refused, and no swap is made. */
import { describe, expect, it } from 'vitest'
import { encodeFunctionData, parseAbi, zeroAddress, type Hex } from 'viem'
import type { Ctx } from '../../src/configuration/context'
import { INJECTIVE_USDC, LIFI_ROUTER, lifiCall, lifiPrice } from '../../src/gateway/lifi'
import { coinSwapCall, coinSwapOn, fairCoinPrice } from '../../src/gateway/coin-swap'
import { injectiveAddress, injOf } from '../../src/service/injective-address'

const S = '(address callTo, address approveTo, address sendingAssetId, address receivingAssetId, uint256 fromAmount, bytes callData, bool requiresDeposit)'
const ABI = parseAbi([
  `function swapTokensMultipleV3ERC20ToNative(bytes32 a, string b, string c, address receiver, uint256 min, ${S}[] s)`,
  `function swapTokensMultipleV3NativeToERC20(bytes32 a, string b, string c, address receiver, uint256 min, ${S}[] s) payable`,
  `function swapTokensSingleV3ERC20ToNative(bytes32 a, string b, string c, address receiver, uint256 min, ${S} s)`,
] as const)
const relayer = `0x${'3'.repeat(40)}` as const
const me = `0x${'1'.repeat(40)}` as const
const other = `0x${'9'.repeat(40)}` as const
const id = `0x${'0'.repeat(64)}` as const
const IN = 20_000_000n
const OUT = 38n * 10n ** 17n

type Odd = { to?: string; receiver?: Hex; min?: bigint; amount?: bigint; sells?: Hex; gets?: Hex; value?: string; dir?: 'toInj' | 'toUsdc'; single?: boolean; status?: number }
const setup = (odd: Odd = {}, usd = 5.2) => {
  const kv = new Map<string, string>([['mkt:p:injective-protocol', JSON.stringify({ 'injective-protocol': { usd } })]])
  const asked: string[] = []
  const ctx = {
    cfg: { LIFI_ENABLED: true, KYBERSWAP_ENABLED: true },
    log: { warn: () => {} },
    redis: { get: async (k: string) => kv.get(k) ?? null, set: async (k: string, v: string) => void kv.set(k, v) },
    fetch: async (url: string) => {
      asked.push(url)
      if (odd.status) return Response.json({ message: 'No available quotes' }, { status: odd.status })
      const q = new URL(url).searchParams
      const native = (odd.dir ?? (q.get('fromToken') === zeroAddress ? 'toUsdc' : 'toInj')) === 'toUsdc'
      const amount = odd.amount ?? BigInt(q.get('fromAmount')!)
      const out = native ? (BigInt(q.get('fromAmount')!) * 52n) / 10n ** 13n : (BigInt(q.get('fromAmount')!) * OUT) / IN
      const step = { callTo: other, approveTo: other, sendingAssetId: odd.sells ?? (native ? zeroAddress : INJECTIVE_USDC), receivingAssetId: odd.gets ?? (native ? INJECTIVE_USDC : zeroAddress), fromAmount: amount, callData: '0x' as Hex, requiresDeposit: true }
      const head = [id, 'x', '', odd.receiver ?? (q.get('toAddress') as Hex), odd.min ?? (out * 995n) / 1000n] as const
      const data = odd.single
        ? encodeFunctionData({ abi: ABI, functionName: 'swapTokensSingleV3ERC20ToNative', args: [...head, step] })
        : encodeFunctionData({ abi: ABI, functionName: native ? 'swapTokensMultipleV3NativeToERC20' : 'swapTokensMultipleV3ERC20ToNative', args: [...head, [step]] })
      return Response.json({ estimate: { toAmount: String(out) }, transactionRequest: { to: odd.to ?? LIFI_ROUTER, data, value: odd.value ?? (native ? `0x${amount.toString(16)}` : '0x0'), gasLimit: '0x24bf51' } })
    },
  } as unknown as Ctx
  return { ctx, asked }
}
const buy = (odd?: Odd, least = (OUT * 99n) / 100n) => {
  const { ctx } = setup(odd)
  return coinSwapCall(ctx, 1776, IN, { from: relayer, to: me, least, key: 'k' })
}

describe('USDC to INJ', () => {
  it('returns a call to LI.FI that pays the person', async () => {
    expect((await buy())!.to).toBe(LIFI_ROUTER)
    expect((await buy({ single: true }))!.data).toMatch(/^0x/)
  })
  it('refuses a call that is not the one asked for', async () => {
    for (const odd of [{ to: other }, { receiver: other }, { receiver: relayer }, { min: 1n }, { amount: IN * 2n }, { amount: 1n }, { sells: other }, { gets: other }, { value: '0x5' }])
      await expect(buy(odd), JSON.stringify(odd, (_, v) => (typeof v === 'bigint' ? String(v) : v))).rejects.toMatchObject({ code: 'no_route' })
  })
  it('refuses a swap the other way round', async () => {
    await expect(buy({ dir: 'toUsdc' }, 0n)).rejects.toThrow(/different swap/)
  })
  it('makes no swap below the least, and waits before asking again', async () => {
    const { ctx, asked } = setup()
    const go = () => coinSwapCall(ctx, 1776, IN, { from: relayer, to: me, least: OUT, key: 'one' })
    expect(await go()).toBeNull()
    expect(await go()).toBeNull()
    expect(asked).toHaveLength(1)
  })
  it('asks once for many prices, scales them, and refuses a poor or tiny one', async () => {
    const { ctx, asked } = setup()
    expect((await lifiPrice(ctx, 'toInj', IN * 2n, relayer)).out).toBe(OUT * 2n)
    expect((await lifiPrice(ctx, 'toInj', IN / 2n, relayer)).out).toBe(OUT / 2n)
    expect(asked).toHaveLength(1)
    // Klyro's name and the person's address are not sent just to show a price.
    expect(asked[0]).not.toMatch(/klyro/i)
    const inj = { id: 1776, name: 'Injective', gecko: 'injective-protocol' }
    expect((await fairCoinPrice(ctx, inj, IN, relayer)).out).toBe(OUT)
    await expect(fairCoinPrice(ctx, inj, 1_000_000n, relayer)).rejects.toMatchObject({ code: 'too_small' })
    await expect(fairCoinPrice(setup({}, 4).ctx, inj, IN, relayer)).rejects.toMatchObject({ code: 'poor_price' })
    await expect(fairCoinPrice(setup({ status: 404 }).ctx, inj, IN, relayer)).rejects.toMatchObject({ code: 'no_route' })
  })
  it('takes 1.1 USDC, and quotes what the exchange pays: INJ in steps of 0.001, rounded down', async () => {
    const { ctx } = setup()
    const inj = { id: 1776, name: 'Injective', gecko: 'injective-protocol' }
    const { out } = await fairCoinPrice(ctx, inj, 1_100_000n, relayer)
    const exact = (OUT * 1_100_000n) / IN
    expect(out % 10n ** 15n).toBe(0n)
    expect(out <= exact && exact - out < 10n ** 15n).toBe(true)
    await expect(fairCoinPrice(ctx, inj, 1_099_999n, relayer)).rejects.toThrow('Swap at least 1.1 USDC into INJ.')
  })
  it('is on for Injective, and leaves the other networks to KyberSwap', () => {
    const { ctx } = setup()
    expect([1776, 8453, 143, 13].map((c) => coinSwapOn(ctx, c))).toEqual([true, true, true, false])
  })
})

describe('INJ to USDC', () => {
  const INJ = 4n * 10n ** 18n
  const sell = (odd?: Odd) => lifiCall(setup(odd).ctx, 'toUsdc', INJ, { from: me, to: me, least: 20_000_000n, key: 'k' })
  it('sends exactly the INJ asked, and takes USDC only', async () => {
    expect(await sell()).toMatchObject({ value: INJ, out: 20_800_000n })
    for (const odd of [{ value: '0x1' }, { gets: other }, { receiver: other }, { min: 5n }]) await expect(sell(odd)).rejects.toMatchObject({ code: 'no_route' })
  })
})

describe('Injective addresses', () => {
  const inj = 'inj17mxtp9t9mawdxh5cd2u96lgsdw02ysq4r02u6f'
  const hex = '0xf6CCb09565DF5cd35e986Ab85d7d106b9Ea24015'
  it('reads both spellings as one account', () => {
    expect(injectiveAddress(` ${inj} `)).toBe(hex)
    expect(injectiveAddress(hex.toLowerCase())).toBe(hex)
    expect(injOf(hex)).toBe(inj)
  })
  it('refuses a typing mistake and addresses that would lose the money', () => {
    for (const a of ['', 'inj17mxtp9t9mawdxh5cd2u96lgsdw02ysq4r02u6g', '0xF6CCb09565DF5cd35e986Ab85d7d106b9Ea24015', '0x1234', `0x${'0'.repeat(40)}`, INJECTIVE_USDC, 'GABC'])
      expect(() => injectiveAddress(a), a).toThrow()
  })
})
