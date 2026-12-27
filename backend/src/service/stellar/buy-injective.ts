/**
 * Buying on Injective with naira: Linq's USDC on Stellar goes over Circle to Injective (../cctp/transfers.ts sendPaid),
 * where it stays USDC or is swapped into INJ. NEAR Intents does not reach Injective. It goes to the
 * buyer's own Klyro wallet there; where that network is not switched on for wallets, the buyer gives the address. The buyer pays every fee of the route. If it can't be
 * done, all of it comes to their Stellar account as USDC.
 */
import type { Hex } from 'viem'
import type { Ctx } from '../../configuration/context'
import { bad } from '../../exception/errors'
import { INJECTIVE_USDC } from '../../gateway/lifi'
import { cctpOff, paidTransfer, routes, sendPaid, splitPaid } from '../cctp/transfers'
import type { StellarDeployment } from './net'
import type { BuyDestination } from './buy'

const USDC = 'klyro:injective:usdc'
const INJ = 'klyro:injective:inj'
export const onInjective = (asset: string | null | undefined) => asset === USDC || asset === INJ

/** What can be bought there now. `home`: the buyer's own wallet there. Without one `recipient` is empty until they give one. */
export function injectiveBuys(ctx: Ctx, home?: string | null): BuyDestination[] {
  if (ctx.cfg.STELLAR_NETWORK !== 'mainnet' || cctpOff(ctx, 'injective')) return []
  const base = { chain: 'injective', chainName: 'Injective', ...(home ? { recipient: home } : { recipient: '', typed: true }) }
  const swaps = routes(ctx).some((r) => r.protocol === 'cctp' && r.to === 'injective' && r.swapsTo === 'INJ')
  return [
    ...(swaps ? [{ ...base, assetId: INJ, symbol: 'INJ', decimals: 18, token: null, priceUsd: null }] : []),
    { ...base, assetId: USDC, symbol: 'USDC', decimals: 6, token: INJECTIVE_USDC.toLowerCase(), priceUsd: 1 },
  ]
}

/** What `deliver` USDC (7-decimal units, Klyro's buy fee already out) gives there. */
export async function injectiveQuote(ctx: Ctx, asset: string, deliver: bigint) {
  return splitPaid(ctx, 'injective', deliver, asset === INJ).catch((e: { code?: string }) => {
    if (e.code === 'below_minimum' || e.code === 'too_small') throw bad('That is too little to deliver on Injective. Try a larger amount.', 'below_minimum')
    throw e
  })
}

/** Sends a paid order on its way. Throws before anything has moved; after that it always answers with the transfer. */
export const deliverInjective = (ctx: Ctx, n: StellarDeployment, o: Record<string, any>, deliver: bigint) =>
  sendPaid(ctx, n, { orderId: o.id, address: o.address, chain: 'injective', recipient: o.dest_recipient as Hex, deliver, swap: o.dest_asset === INJ, paidTx: o.received_tx ?? null })

export const injectiveTransfer = (ctx: Ctx, o: Record<string, any>) => (onInjective(o.dest_asset) ? paidTransfer(ctx, o.id) : Promise.resolve(null))
