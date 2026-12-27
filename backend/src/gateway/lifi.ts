/**
 * LI.FI on Injective: USDC to INJ and back, on the exchanges there (KyberSwap does not cover Injective). Nothing it answers is
 * trusted: the call must be to LI.FI's own contract, swap exactly this money, and pay the right address at least the least
 * agreed to, or it is not made. That contract enforces the least itself.
 * API: https://docs.li.fi/api-reference. Without LIFI_API_KEY it allows 75 quotes every two hours, so prices are shared for a
 * few minutes and a swap that was refused waits before it asks again.
 */
import { decodeFunctionData, getAddress, parseAbi, zeroAddress, type Address, type Hex } from 'viem'
import type { Ctx } from '../configuration/context'
import { unavailable } from '../exception/errors'
import { cached } from './market'

export const INJECTIVE_ID = 1776
export const INJECTIVE_USDC: Address = '0xa00C59fF5a080D2b954d0c75e46E22a0c371235a'
/** LiFiDiamond on Injective, from LI.FI's own deployments list (lifinance/contracts, checked 2026-12-27). */
export const LIFI_ROUTER: Address = '0xeCeC3970Ca674278DA8D9B1c484ACaF6B20181F5'
/**
 * The least USDC (6 decimals) a swap there takes. LI.FI keeps 0.25% first and the exchange behind it refuses under a dollar:
 * exactly 1 USDC was refused every time and 1.01 never was (asked 2026-12-27). The rest is room.
 */
export const LIFI_LEAST = 1_100_000n
/** The exchange there pays INJ in steps of 0.001. */
const INJ_STEP = 10n ** 15n

const SWAP = '(address callTo, address approveTo, address sendingAssetId, address receivingAssetId, uint256 fromAmount, bytes callData, bool requiresDeposit)'
const ABI = parseAbi([
  `function swapTokensSingleV3ERC20ToNative(bytes32 id, string integrator, string referrer, address receiver, uint256 minAmountOut, ${SWAP} swapData)`,
  `function swapTokensMultipleV3ERC20ToNative(bytes32 id, string integrator, string referrer, address receiver, uint256 minAmountOut, ${SWAP}[] swapData)`,
  `function swapTokensSingleV3NativeToERC20(bytes32 id, string integrator, string referrer, address receiver, uint256 minAmountOut, ${SWAP} swapData) payable`,
  `function swapTokensMultipleV3NativeToERC20(bytes32 id, string integrator, string referrer, address receiver, uint256 minAmountOut, ${SWAP}[] swapData) payable`,
] as const)

export type Direction = 'toInj' | 'toUsdc'
interface Answer {
  estimate: { toAmount: string }
  transactionRequest: { to: string; data: Hex; value?: string; gasLimit?: string; chainId?: number }
}
export interface LifiCall {
  to: Address
  data: Hex
  value: bigint
  out: bigint
  gas: bigint
}

export const lifiOn = (ctx: Ctx, chainId: number) => ctx.cfg.LIFI_ENABLED && chainId === INJECTIVE_ID

const no = (why = 'No exchange on Injective can make that swap right now. Try again shortly.') => unavailable(why, 'no_route')

/** Refuses a call that is not exactly the swap asked for. */
export function checkLifi(c: { to: string; data: Hex; value: bigint }, want: { dir: Direction; units: bigint; receiver: string; least: bigint }) {
  if (c.to.toLowerCase() !== LIFI_ROUTER.toLowerCase()) throw no('The exchange answered with a contract Klyro does not recognise. Nothing was sent.')
  const { functionName, args } = decodeFunctionData({ abi: ABI, data: c.data })
  const native = want.dir === 'toUsdc'
  if (functionName.endsWith('NativeToERC20') !== native) throw no('The exchange answered with a different swap. Nothing was sent.')
  const [, , , receiver, min, given] = args
  const steps = Array.isArray(given) ? given : [given as Exclude<typeof given, readonly unknown[]>]
  if (receiver.toLowerCase() !== want.receiver.toLowerCase()) throw no('The exchange answered with a swap that pays someone else. Nothing was sent.')
  if (min < want.least) throw no('The exchange answered with less than was agreed. Nothing was sent.')
  const [pay, get] = native ? [zeroAddress, INJECTIVE_USDC] : [INJECTIVE_USDC, zeroAddress]
  // What it takes from the sender: every step that asks for a deposit, all of it the coin being sold.
  const taken = steps.filter((s) => s.requiresDeposit)
  if (taken.some((s) => s.sendingAssetId.toLowerCase() !== pay.toLowerCase())) throw no('The exchange answered with a swap of another coin. Nothing was sent.')
  const amount = native ? c.value : taken.reduce((n, s) => n + s.fromAmount, 0n)
  if (amount !== want.units || (!native && c.value !== 0n)) throw no('The exchange answered with a different amount. Nothing was sent.')
  if (steps.at(-1)!.receivingAssetId.toLowerCase() !== get.toLowerCase()) throw no('The exchange answered with another coin. Nothing was sent.')
}

async function ask(ctx: Ctx, dir: Direction, units: bigint, from: string, to: string): Promise<Answer> {
  const [a, b] = dir === 'toInj' ? [INJECTIVE_USDC, zeroAddress] : [zeroAddress, INJECTIVE_USDC]
  const q = new URLSearchParams({ fromChain: String(INJECTIVE_ID), toChain: String(INJECTIVE_ID), fromToken: a, toToken: b, fromAmount: units.toString(), fromAddress: from, toAddress: to, slippage: '0.005' })
  const r = await ctx
    .fetch(`https://li.quest/v1/quote?${q}`, { headers: ctx.cfg.LIFI_API_KEY ? { 'x-lifi-api-key': ctx.cfg.LIFI_API_KEY } : {}, signal: AbortSignal.timeout(20_000) })
    .catch(() => null)
  const j = (await r?.json().catch(() => null)) as (Answer & { message?: string }) | null
  if (!r?.ok || !j?.transactionRequest || !/^\d+$/.test(j.estimate?.toAmount ?? '')) {
    ctx.log.warn({ status: r?.status, message: j?.message }, 'lifi refused')
    throw no()
  }
  return j
}

/** Prices are asked for a round size and scaled: small and large amounts differ by well under 1% there. */
const sizeFor = (dir: Direction, units: bigint) => {
  const [small, large] = dir === 'toInj' ? [20_000_000n, 2_000_000_000n] : [4n * 10n ** 18n, 400n * 10n ** 18n]
  return units > small * 20n ? large : small
}

/** About what `units` gives now, for showing and for setting a least. The swap itself always asks again. */
export async function lifiPrice(ctx: Ctx, dir: Direction, units: bigint, asker: string): Promise<{ out: bigint; gas: bigint }> {
  if (!ctx.cfg.LIFI_ENABLED) throw no('Swapping on Injective is switched off.')
  const size = sizeFor(dir, units)
  const p = await cached(ctx, `lifi:p:${dir}:${size}`, ctx.cfg.LIFI_API_KEY ? 30 : 240, async () => {
    const a = await ask(ctx, dir, size, asker, asker)
    return { out: a.estimate.toAmount, gas: String(BigInt(a.transactionRequest.gasLimit ?? 2_500_000)) }
  })
  const out = (BigInt(p.out) * units) / size
  // Rounded down as the exchange will: on a small swap the step is worth up to half a percent, most of the room a price has to move.
  return { out: dir === 'toInj' ? out - (out % INJ_STEP) : out, gas: BigInt(p.gas) }
}

/** The swap to send now: from `from`, paid to `to`, at least `least`. Null when the price is below it. `key` names what is being swapped. */
export async function lifiCall(ctx: Ctx, dir: Direction, units: bigint, p: { from: Address; to: Address; least: bigint; key: string }): Promise<LifiCall | null> {
  const hold = `lifi:hold:${p.key}`
  if (await ctx.redis.get(hold).catch(() => null)) return null
  const wait = () => ctx.redis.set(hold, '1', 'EX', ctx.cfg.LIFI_API_KEY ? 10 : 45).catch(() => {})
  try {
    const a = await ask(ctx, dir, units, p.from, p.to)
    const t = a.transactionRequest
    const out = BigInt(a.estimate.toAmount)
    // The contract's own floor is 0.5% under this; a floor under the least agreed to would not protect it.
    if ((out * 995n) / 1000n < p.least) return (await wait(), null)
    const call = { to: getAddress(t.to), data: t.data, value: BigInt(t.value ?? 0) }
    checkLifi(call, { dir, units, receiver: p.to, least: p.least })
    return { ...call, out, gas: BigInt(t.gasLimit ?? 2_500_000) }
  } catch (e) {
    await wait()
    throw e
  }
}
