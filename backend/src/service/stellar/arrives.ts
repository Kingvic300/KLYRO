/**
 * What the other person gets when a payment crosses networks, for its receipt. A receipt is public, so this names the coin and
 * the network, never the address on the other side.
 */
import type { Ctx } from '../../configuration/context'
import { coin } from '../cctp/swap'
import { EVM_CCTP, type EvmChain } from '../../gateway/base'
import { fromUnits } from './actions'
import { CHAINS } from './bridge'

export interface Arrives {
  amount: string
  asset: string
  network: string
  /** `exact`: read from the chain. Otherwise it is the price agreed when it was sent. */
  exact: boolean
  state: 'on_the_way' | 'arrived' | 'returned'
}

const decimal = (units: string, decimals: number) => {
  const s = BigInt(units).toString().padStart(decimals + 1, '0')
  const f = s.slice(-decimals).replace(/0+$/, '')
  return f ? `${s.slice(0, -decimals)}.${f}` : s.slice(0, -decimals)
}

/** For a payment on Stellar that Klyro sent on to another network; null for any other. */
export async function arrivesFor(ctx: Ctx, hash: string): Promise<Arrives | null> {
  const request = `select id from payment_requests where paid_tx = $1`
  const b = (await ctx.db.query(`select amount_out, dest_decimals, dest_symbol, dest_chain, status from bridge_orders where request_id in (${request}) or (deposit_tx = $1 and request_id is null) limit 1`, [hash])).rows[0]
  if (b)
    return {
      amount: decimal(b.amount_out, b.dest_decimals),
      asset: b.dest_symbol,
      network: CHAINS[b.dest_chain]?.name ?? b.dest_chain,
      exact: false,
      state: b.status === 'success' ? 'arrived' : ['refunding', 'refunded', 'failed'].includes(b.status) ? 'returned' : 'on_the_way',
    }
  const c = (await ctx.db.query(`select amount, to_chain, status, minted_units, swap_to, swap_asset, swap_min, swap_out, swap_state from cctp_transfers where request_id in (${request}) limit 1`, [hash])).rows[0]
  if (!c) return null
  const network = EVM_CCTP[c.to_chain as EvmChain]?.name ?? c.to_chain
  const back = c.status === 'refunded' || ['returning', 'coming_back', 'refunding', 'returned'].includes(c.swap_state)
  if (c.swap_to) return { amount: coin(c.swap_out ?? c.swap_min), asset: c.swap_asset, network, exact: !!c.swap_out, state: c.swap_state === 'swapped' ? 'arrived' : back ? 'returned' : 'on_the_way' }
  return { amount: c.minted_units ? fromUnits(BigInt(c.minted_units) * 10n) : c.amount, asset: 'USDC', network, exact: !!c.minted_units, state: c.status === 'completed' ? 'arrived' : back ? 'returned' : 'on_the_way' }
}

/** A Stellar address paid with coins from another network: the payment Klyro passed on in `hash`. */
export async function paidFromAbroad(ctx: Ctx, hash: string) {
  const o = (await ctx.db.query(`select * from bridge_in_orders where credit_tx = $1 and pay_to is not null and not paid_back`, [hash])).rows[0]
  if (!o) return null
  const amount = fromUnits(BigInt(o.received_units) - BigInt(o.fee_units))
  return {
    from: o.address as string,
    title: `Sent ${amount} USDC`,
    payments: [{ asset: 'USDC', delta: `-${amount}`, counterparty: o.pay_to as string }],
    paidWith: { amount: o.amount_in as string, asset: o.origin_symbol as string, network: CHAINS[o.origin_chain]?.name ?? (o.origin_chain as string) },
    at: new Date(o.updated_at),
  }
}
