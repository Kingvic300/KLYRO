/**
 * Every network Klyro runs, for Connect apps: what each can do through the API, which accounts a person has there and what they
 * hold, and paying a Klyro ID on a network of its own.
 *
 * Whose addresses an app may see: only those of a person who agreed to show every network in the popup (app_account_access.networks).
 * Agreeing to `share` alone covers Stellar, as its words said. A swap to a Klyro ID uses the addresses the ID's owner has
 * opened to anyone (link_open), so it shows an app nothing that is not already public.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError } from '../../exception/errors'
import { holding } from '../admin/wallet-balances'
import { addressOn, idNetworks, openNetworks, type IdNetwork } from '../ids/networks'
import { parseName } from '../ids/names'
import { resolveOn } from '../ids/resolve'
import { cashoutCoins } from '../stellar/cashout-any'
import { cashoutOff } from '../stellar/cashout'
import { onrampOff } from '../stellar/onramp'
import { bridgeRoutes } from '../usdc-bridge/bridge'
import type { DevApp } from './connect'
import { settleNetworks } from './naira-settle'
import { sharedAccount } from './shared'
import { assertSwapsOn, swapCoins, type Coin, type SwapAsk } from './swaps'

/** Networks the swap and naira routes call by a shorter name. */
const CODE: Record<string, string> = { ethereum: 'eth', arbitrum: 'arb', optimism: 'op', polygon: 'pol', avalanche: 'avax', bitcoin: 'btc', solana: 'sol' }
const codeOf = (id: string) => CODE[id] ?? id
const idOf = (code: string) => Object.keys(CODE).find((k) => CODE[k] === code) ?? code

/** GET /v1/connect/networks. A feature that is off or not answering is an empty list, and the rest still answers. */
export async function appNetworks(ctx: Ctx) {
  const some = async <T>(what: string, f: () => Promise<T[]>): Promise<T[]> =>
    f().catch((e: Error) => {
      ctx.log.warn({ err: e.message, what }, 'left out of the network list')
      return []
    })
  const [open, swaps, nairaIn, nairaOut, usdc] = await Promise.all([
    openNetworks(ctx),
    some('swaps', async () => (assertSwapsOn(ctx), swapCoins(ctx))),
    some('naira in', async () => (onrampOff(ctx) ? [] : settleNetworks(ctx))),
    some('naira out', async () => (cashoutOff(ctx) ? [] : cashoutCoins(ctx))),
    some('usdc bridge', () => bridgeRoutes(ctx)),
  ])
  const at = (list: { chain: string; asset: string }[], code: string) => list.filter((c) => c.chain === code).map((c) => c.asset)
  return idNetworks(ctx).map((n) => {
    const chain = codeOf(n.id)
    return {
      id: n.id,
      name: n.name,
      /** What the swap and naira routes call it. */
      chain,
      chainId: n.chainId ?? null,
      paused: !open.some((x) => x.id === n.id),
      assets: n.assets.map((symbol) => ({ symbol, contract: n.tokens?.[symbol] ?? null })),
      swaps: at(swaps, chain),
      nairaIn: at(nairaIn, chain),
      nairaOut: at(nairaOut, chain),
      usdcBridge: usdc.some((r) => r.from === n.id),
    }
  })
}

export interface AccountNetwork {
  id: string
  name: string
  /** Null: they have not made an account there yet. */
  address: string | null
  /** Null: no account, or the network did not answer. Never shown as zero. */
  balances: Record<string, string> | null
}

async function accountOn(ctx: Ctx, n: IdNetwork, wallet: string): Promise<AccountNetwork> {
  const [chain, network] = n.switchKey.split(':') as [string, string]
  let address: string | null = null
  try {
    address = await addressOn(ctx, n, wallet)
  } catch (e) {
    ctx.log.warn({ err: (e as Error).message, network: n.id }, 'account address not read')
  }
  const h = await holding(ctx, { chain, network, name: n.name, address })
  if (h.error) ctx.log.warn({ err: h.error, network: n.id }, 'account balance not read')
  return { id: n.id, name: n.name, address, balances: h.assets && Object.fromEntries(h.assets.map((a) => [a.asset, a.amount])) }
}

/** GET /v1/connect/accounts/:address/networks: their account and balance on each network, if they agreed to show them all. */
export async function sharedNetworks(ctx: Ctx, app: DevApp, who: string) {
  const { address, networks } = await sharedAccount(ctx, app, who)
  if (!networks) throw new ApiError(403, 'networks_not_shared', 'This person let your app see their Stellar account only. Ask again with shareAccount({ networks: true }) in the Klyro popup.')
  return { address, items: await Promise.all(idNetworks(ctx).map((n) => accountOn(ctx, n, address))) }
}

/** The same swap with a Klyro ID in `to.address` turned into its owner's address on that network. Stellar has its own way (priceSwap). */
export async function toKlyroId<T extends SwapAsk>(ctx: Ctx, i: T, coins: () => Promise<Coin[]>): Promise<T> {
  if (i.to.chain === 'stellar' || !parseName(i.to.address).ok) return i
  const r = await resolveOn(ctx, { name: i.to.address, network: idOf(i.to.chain), asset: i.to.asset }, true)
  // Optimism has two coins called USDT, and a Klyro wallet shows only one.
  const [theirs, sent] = [r.tokens[i.to.asset], (await coins()).find((c) => c.chain === i.to.chain && c.asset === i.to.asset)?.token]
  if (i.to.asset === 'USDT' && theirs?.toLowerCase() !== sent?.toLowerCase()) throw new ApiError(400, 'unsupported_asset', `The USDT a swap delivers on ${r.networkName} is not the one a Klyro account holds. Send USDC there.`)
  return { ...i, to: { ...i.to, address: r.address } }
}
