/**
 * Which coins the bridge really takes right now. 1Click lists coins it cannot price (USDT on TON) or takes only above a
 * temporary minimum (Tron, $100), and says so only when asked for a quote. So Klyro asks for a dry quote of each, every
 * few minutes, and the lists people choose from leave out what has no route and show the minimum.
 *
 * Only a clear refusal counts. An error, a timeout or a check that stopped running leaves the coin on offer, as before.
 * Used for lists and new orders, never to look up an order already open.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError } from '../../exception/errors'
import { bridgeOff, catalog, oc, refundTo } from './bridge'
import { stellarNet } from './net'

const KEY = 'bridge:routes'
/** A result older than this is forgotten: better to offer a coin than to hide it on old news. */
const KEEP_SECS = 3600
const USD = 20
const AT_ONCE = 3

/** An address of the right shape on each network, for dry quotes only: no deposit address is ever opened with one. */
const EVM = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
const SAMPLE: Record<string, string> = {
  btc: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
  sol: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg',
  tron: 'TNXoiAJ3dct8Fjg4M9fkLFh9S2v9TXc32G',
  ton: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs',
  sui: `0x${'0'.repeat(63)}2`,
  aptos: `0x${'0'.repeat(63)}1`,
  starknet: '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7',
}

/** `in`: into Stellar, `out`: from Stellar. Only coins with something to say are listed. */
export interface Routes {
  in: Record<string, { off?: boolean; minUsd?: number }>
  out: Record<string, { off?: boolean; minUsd?: number }>
}

/** "minimum swap amount is $100" → 100. */
export function minUsdIn(e: unknown): number | undefined {
  const m = e instanceof ApiError ? /minimum swap amount is \$([\d,]+(?:\.\d+)?)/i.exec(e.message)?.[1] : undefined
  const n = m ? Number(m.replace(/,/g, '')) : 0
  return n > 0 ? n : undefined
}
const noRoute = (e: unknown) => e instanceof ApiError && /quoting for this pair is not available/i.test(e.message)

/** What the last check found. Nothing when there is none, or it can't be read. */
export async function bridgeRoutes(ctx: Ctx): Promise<Routes> {
  const s = await ctx.redis.get(KEY).catch(() => null)
  return s ? (JSON.parse(s) as Routes) : { in: {}, out: {} }
}

/** Asks for a dry quote of every coin, both ways, and keeps what was refused. Spends and opens nothing. */
export async function bridgeRoutesTick(ctx: Ctx, coins: { in: { assetId: string; chain: string; decimals: number }[] }) {
  const n = stellarNet(ctx)
  if (!n || bridgeOff(ctx)) return
  const { origin, destinations, all } = await catalog(ctx)
  const usdc = origin.USDC
  if (!usdc) return
  const found: Routes = { in: {}, out: {} }
  const ask = (way: 'in' | 'out', assetId: string, chain: string, amount: string) =>
    oc(ctx, '/v0/quote', {
      method: 'POST',
      body: {
        dry: true,
        depositMode: way === 'in' ? 'SIMPLE' : 'MEMO',
        swapType: 'EXACT_INPUT',
        slippageTolerance: 100,
        originAsset: way === 'in' ? assetId : usdc,
        depositType: 'ORIGIN_CHAIN',
        destinationAsset: way === 'in' ? usdc : assetId,
        amount,
        refundTo: way === 'in' ? (SAMPLE[chain] ?? EVM) : refundTo(ctx, n),
        refundType: 'ORIGIN_CHAIN',
        recipient: way === 'in' ? n.paymaster.publicKey() : (SAMPLE[chain] ?? EVM),
        recipientType: 'DESTINATION_CHAIN',
        deadline: new Date(Date.now() + 2 * 3600_000).toISOString(),
        referral: 'klyro',
      },
    }).then(
      () => null,
      (e: unknown) => e,
    )
  const jobs: { way: 'in' | 'out'; assetId: string; chain: string; amount: string }[] = destinations.map((d) => ({ way: 'out', assetId: d.assetId, chain: d.chain, amount: String(USD * 1e7) }))
  for (const s of coins.in) {
    const price = all.find((t) => t.assetId === s.assetId)?.price
    // No price, no way to ask for about $20 of it: it stays on offer.
    if (price) jobs.push({ way: 'in', assetId: s.assetId, chain: s.chain, amount: BigInt(Math.ceil((USD / price) * 1e6)) * 10n ** BigInt(s.decimals) / 1_000_000n + '' })
  }
  const next = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      let e = await ask(j.way, j.assetId, j.chain, j.amount)
      // Asked twice before a coin is hidden.
      if (noRoute(e)) e = await ask(j.way, j.assetId, j.chain, j.amount)
      const minUsd = minUsdIn(e)
      if (noRoute(e)) found[j.way][j.assetId] = { off: true }
      else if (minUsd) found[j.way][j.assetId] = { minUsd }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, next))
  const before = JSON.stringify(await bridgeRoutes(ctx))
  await ctx.redis.set(KEY, JSON.stringify(found), 'EX', KEEP_SECS)
  if (before !== JSON.stringify(found)) ctx.log.info({ routes: found }, 'bridge routes changed')
}
