/** KyberSwap's answers are never trusted: another router, receiver, amount or a low minimum is refused before anyone is asked to sign. */
import { describe, expect, it } from 'vitest'
import { encodeFunctionData, parseAbi } from 'viem'
import { KYBER_NATIVE, KYBER_ROUTER, KYBER_USDC } from '@klyro/sdk/verify/evm'
import type { Ctx } from '../../src/configuration/context'
import { kyberCall, kyberCallFor, kyberOn, kyberQuote } from '../../src/gateway/kyber'

const ABI = parseAbi([
  'struct D { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }',
  'struct X { address callTarget; address approveTarget; bytes targetData; D desc; bytes clientData; }',
  'function swap(X execution) payable returns (uint256, uint256)',
])
const me = `0x${'1'.repeat(40)}` as const
const other = `0x${'9'.repeat(40)}` as const
const OUT = 110_000n * 10n ** 18n
const UNITS = 1_000_000_000n
const asked: string[] = []
const ctx = (desc: object = {}, build: object = {}, status = 200) =>
  ({
    cfg: { KYBERSWAP_ENABLED: true },
    log: { warn: () => {} },
    fetch: async (url: string) => {
      asked.push(url)
      if (status !== 200) return Response.json({ code: 4008, message: 'route not found' }, { status })
      if (url.includes('/routes?')) return Response.json({ code: 0, data: { routeSummary: { amountIn: String(UNITS), amountOut: String(OUT), gas: '900000' } } })
      const data = encodeFunctionData({ abi: ABI, functionName: 'swap', args: [{ callTarget: other, approveTarget: other, targetData: '0x', clientData: '0x', desc: { srcToken: KYBER_USDC[143]!, dstToken: KYBER_NATIVE, srcReceivers: [], srcAmounts: [], feeReceivers: [], feeAmounts: [], dstReceiver: me, amount: UNITS, minReturnAmount: (OUT * 9950n) / 10000n, flags: 512n, permit: '0x', ...desc } }] })
      return Response.json({ code: 0, data: { data, gas: '900000', routerAddress: KYBER_ROUTER, transactionValue: '0', ...build } })
    },
  }) as unknown as Ctx
const go = async (c: Ctx) => kyberCall(c, 143, await kyberQuote(c, 143, UNITS), UNITS, me)

describe('KyberSwap', () => {
  it('prices USDC to MON and returns a call that pays this wallet', async () => {
    const r = await go(ctx())
    expect(asked[0]).toContain('/monad/api/v1/routes?tokenIn=0x754704Bc059F8C67012fEd69BC8A327a5aafb603')
    expect(r.gas).toBe(900000n)
    expect(r.minOut).toBeLessThanOrEqual((OUT * 9950n) / 10000n)
    expect(r.minOut).toBeGreaterThan((OUT * 9949n) / 10000n)
  })
  it('refuses a call that is not the one asked for', async () => {
    await expect(go(ctx({ dstReceiver: other }))).rejects.toThrow(/someone else/)
    await expect(go(ctx({ amount: UNITS * 2n }))).rejects.toThrow(/different amount/)
    await expect(go(ctx({ minReturnAmount: 1n }))).rejects.toThrow(/less than/)
    await expect(go(ctx({}, { routerAddress: other }))).rejects.toMatchObject({ code: 'no_route' })
    await expect(go(ctx({}, { transactionValue: '5' }))).rejects.toMatchObject({ code: 'no_route' })
  })
  it('says there is no route when KyberSwap has none, and is on for every EVM wallet network and no other', async () => {
    await expect(kyberQuote(ctx({}, {}, 400), 143, UNITS)).rejects.toMatchObject({ code: 'no_route' })
    expect([1, 10, 137, 143, 8453, 42161, 43114, 11155111].map((id) => kyberOn(ctx(), id))).toEqual([true, true, true, true, true, true, true, false])
  })
})

describe('KyberSwap, swapped by the relayer for someone', () => {
  const run = async (c: Ctx, least: bigint) => kyberCallFor(c, 143, await kyberQuote(c, 143, UNITS), UNITS, { from: other, to: me, least })
  it('pays the person, never the relayer', async () => {
    expect(await run(ctx(), (OUT * 99n) / 100n)).toMatch(/^0x/)
    await expect(run(ctx({ dstReceiver: other }), (OUT * 99n) / 100n)).rejects.toThrow(/pays someone else/)
  })
  it('makes no swap below the least agreed to', async () => {
    expect(await run(ctx(), OUT + 1n)).toBeNull()
    await expect(run(ctx({ minReturnAmount: OUT / 2n }), (OUT * 99n) / 100n)).rejects.toThrow(/less than the review/)
  })
})
