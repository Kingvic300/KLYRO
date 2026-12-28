/**
 * Where a Connect app's naira order is delivered. The app says so with `settle`: `{ to: 'app' }` is USDC on Stellar, to the
 * app's settlement address; otherwise a coin on any network Klyro has a route to, at an address the app gives. USDC on Sui comes straight from Linq
 * (../sui/buy-direct.ts); everything else crosses NEAR Intents (../stellar/buy.ts), like a purchase in the wallet.
 *
 * The order's row says `delivered` once the bridge has been paid, which is too early for an app: it credits its user then. So
 * an app sees `received` until the money has arrived, and `naira.order.delivered` is sent once, by `finish`. When no route
 * answers, or the bridge gives the money back, the order is delivered as USDC on Stellar, and says so.
 */
import { PublicKey } from '@solana/web3.js'
import { isAddress } from 'viem'
import { z } from 'zod'
import { tx } from '../../data/db'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad } from '../../exception/errors'
import { fromUnits, stellarAddress, toUnits } from '../stellar/actions'
import { CHAINS, bridgeOff, catalog, cleanAddress } from '../stellar/bridge'
import { assertRouteCap, buyBridgeFee, fmt, quoteTo, routeCapNgn, tokenOf, verifiesArrival, type BuyDestination } from '../stellar/buy'
import { stellarNet, tokens } from '../stellar/net'
import { enqueueWebhook } from '../stellar/webhooks'
import { checkSettlement, takesUsdc } from './connect'
import { sameType, suiNet } from '../../gateway/sui'

type Row = Record<string, any>

/** The most Linq sells in one order, in USDC. */
export const MOST_USDC = 1_000

export const settleField = z.object({ chain: z.string().trim().toLowerCase().max(20), asset: z.string().trim().toUpperCase().max(12).default('USDC'), address: z.string().max(200).transform((v) => cleanAddress(v)) }).strict()
export type Settle = z.infer<typeof settleField>

const toApp = z.object({ to: z.literal('app', 'settle.to can only be "app". To pay somebody else, give chain and address instead.') }).strict()
/** `settle` on an order: an address to pay, or `{ to: 'app' }` when the money is the app's own. Never both. */
export const settleChoice = z.looseObject({}).transform((v, c): Settle | { to: 'app' } => {
  const r = ('to' in v ? toApp : settleField).safeParse(v)
  if (r.success) return r.data
  for (const i of r.error.issues) c.addIssue({ code: 'custom', message: i.message, path: i.path })
  return z.NEVER
})

/** From this day every app must send `settle`. Until then an app made before it was asked for gets a warning (dev_apps.settle_required). */
export const SETTLE_FROM = '2027-01-31'
const CHOOSE = `Add settle: { chain, asset, address } to pay an address, such as your customer's wallet, or settle: { to: 'app' } if the USDC is for your own account.`
export const settleRequired = () => new ApiError(400, 'settle_required', `Say who gets the USDC. ${CHOOSE}`)
/** What an app that left `settle` out is told, beside the order. Nothing when it chose. */
export const settleWarning = (o: Row) =>
  o.settle_choice || o.dest_asset ? {} : { warnings: [{ code: 'settle_missing', message: `This order did not say who gets the USDC, so it goes to your app's own account, not to your customer. ${CHOOSE} From ${SETTLE_FROM}, orders without it are refused.` }] }

/** Every network and coin an order can be delivered as right now. Stellar is always there; the rest is the live list of routes. */
export async function settleNetworks(ctx: Ctx) {
  const stellar = { chain: 'stellar', chainName: 'Stellar', asset: 'USDC', maxNgn: ctx.cfg.LINQ_ONRAMP_MAX_NGN }
  if (bridgeOff(ctx)) return [stellar]
  const { destinations } = await catalog(ctx)
  return [stellar, ...destinations.map((d) => ({ chain: d.chain, chainName: d.chainName, asset: d.symbol, maxNgn: Math.min(routeCapNgn(ctx, d) ?? Infinity, ctx.cfg.LINQ_ONRAMP_MAX_NGN) }))]
}

/**
 * Refuses an address that cannot be right for the network. Money sent to one is lost, so this is stricter than the format:
 * an EVM address with a wrong checksum, one padded with zeros to look like Sui or Aptos, and a shortened address all fail.
 */
export function checkAddress(chain: string, a: string, field = 'settle.address') {
  const c = CHAINS[chain]
  let ok = c.address.test(a)
  if (ok && /^0x[0-9a-fA-F]{40}$/.test(a)) ok = chain !== 'aptos' && chain !== 'starknet' && isAddress(a) && !/^0x0{40}$/.test(a)
  else if (ok && (chain === 'sui' || chain === 'aptos')) ok = a.length === 66 && !/^0x0{24}/.test(a)
  else if (ok && chain === 'starknet') ok = a.length >= 60 && !/^0x0{24}/.test(a)
  else if (ok && chain === 'sol') {
    try {
      ok = new PublicKey(a).toBytes().some((b) => b !== 0)
    } catch {
      ok = false
    }
  }
  if (!ok) throw new ApiError(400, 'bad_address', `${field} is not a full, valid ${c.name} address.`)
}

/** The route for `settle`, checked. Nothing is opened. */
export async function destination(ctx: Ctx, s: Settle): Promise<BuyDestination> {
  const no = () => new ApiError(400, 'unsupported_settlement', `Klyro cannot deliver ${s.asset} on ${s.chain} right now. GET /v1/connect/naira/networks lists what it can.`)
  if (s.chain === 'stellar') throw bad('USDC on Stellar needs no quote: only the usual fee from GET /v1/connect/naira/rate applies.')
  if (bridgeOff(ctx)) throw no()
  const { destinations, all } = await catalog(ctx)
  const d = destinations.find((x) => x.chain === s.chain && x.symbol === s.asset)
  const t = d && all.find((x) => x.assetId === d.assetId)
  if (!d || !t) throw no()
  checkAddress(d.chain, s.address)
  // Klyro's own Sui USDC type, so the direct route is recognised however the list writes it.
  const n = d.chain === 'sui' ? suiNet(ctx) : null
  const token = tokenOf(t)
  return { assetId: d.assetId, chain: d.chain, chainName: d.chainName, symbol: d.symbol, decimals: d.decimals, token: n && token && sameType(token, n.usdc) ? n.usdc : token, recipient: d.chain === 'sui' ? s.address.toLowerCase() : s.address, priceUsd: t.price ?? null }
}

/** `settle` on Stellar: the address, once it is sure USDC can reach it. */
export async function stellarRecipient(ctx: Ctx, s: Settle): Promise<string> {
  if (s.asset !== 'USDC') throw new ApiError(400, 'unsupported_settlement', `Klyro delivers USDC on Stellar, not ${s.asset}.`)
  const n = stellarNet(ctx)
  // Money sent to a token's own contract, or to Klyro's, is lost to the customer.
  const ours = n ? [n.factoryId, n.paymaster.publicKey(), ...Object.values(tokens(n)).map((t) => t.contract)] : []
  if (!stellarAddress.safeParse(s.address).success || ours.includes(s.address)) throw new ApiError(400, 'bad_address', 'settle.address is not a Stellar address that can be paid. Give a full G or C address.')
  await checkSettlement(ctx, s.address)
  return s.address
}

/** Who gets an order paid as USDC on Stellar: the address the app gave there, else the account on the order. */
export const stellarPayee = (o: Row): string => (o.dest_chain === 'stellar' && !o.dest_asset && o.settle_choice === 'address' ? o.dest_recipient : o.address)

/** An address on Stellar that can no longer take USDC (its trustline is gone): the app is paid instead, and told. Only when that is certain. */
export async function redirectUnpayable(ctx: Ctx, o: Row): Promise<Row> {
  const to = stellarPayee(o)
  if (to === o.address || !['no_account', 'no_trustline'].includes(await takesUsdc(ctx, to))) return o
  const { rows } = await ctx.db.query(`update onramp_orders set settle_choice = 'app_instead', updated_at = now() where id = $1 and delivered_tx is null returning *`, [o.id])
  return rows[0] ?? o
}

/** What ₦`amountNgn` delivers there: the fees, what arrives and about how long it takes. Refuses what could not be delivered. */
export async function settleQuote(ctx: Ctx, d: BuyDestination, amountNgn: number) {
  assertRouteCap(ctx, d, amountNgn)
  const q = await quoteTo(ctx, d, amountNgn)
  if (Number(q.usdc) > MOST_USDC) throw new ApiError(400, 'settle_limit', `One order can carry at most ${MOST_USDC.toLocaleString('en-US')} USDC. Split it.`)
  return q
}

/* ------------------------------------------------------------------ what the app sees */

const arrived = (b: Row) => b.status === 'success' && !!b.dest_tx && (!!b.dest_verified_at || !verifiesArrival(b.dest_chain))

/** An order as a Connect app sees it, from its row and its bridge (null when it has none). */
export function appOrder(ctx: Ctx, o: Row, b: Row | null) {
  const paid = o.status === 'delivered'
  const direct = !!o.settle_address
  // Asked for another network and got USDC on Stellar: no route when the naira came, or the bridge gave it back.
  const lost = o.settle_choice === 'app_instead'
  const instead = lost || (!!o.dest_asset && !direct && paid && (!b || b.status === 'refunded'))
  const elsewhere = !!o.dest_asset && !instead
  const bridged = elsewhere && !direct
  const done = paid && (!bridged || (!!b && arrived(b)))
  const bridgeFee = bridged ? (b ? (b.fee ?? '0') : (buyBridgeFee(ctx, o.deliver_usdc) ?? '0')) : '0'
  const deliver = instead && b ? fromUnits(BigInt(b.refund_amount)) : fromUnits(toUnits(o.deliver_usdc) - toUnits(bridgeFee))
  const stuck = b && ['failed', 'expired', 'incomplete'].includes(b.status)
  const real = (h: unknown) => (typeof h === 'string' && !['sending', 'bridging'].includes(h) ? h : null)
  const settleTx = !done ? null : bridged ? b!.dest_tx : instead && b ? real(b.refund_tx) : real(o.delivered_tx)
  const settleTo = elsewhere ? o.dest_recipient : stellarPayee(o)
  return {
    id: o.id,
    amountUsdc: o.amount_usdc,
    feeUsdc: fromUnits(toUnits(o.fee_usdc) + toUnits(bridgeFee)),
    deliverUsdc: deliver,
    amountNgn: o.amount_ngn,
    linqFeeNgn: o.linq_fee_ngn,
    rate: o.rate,
    expiresAt: o.expires_at,
    status: (paid && !done ? 'received' : o.status) as string,
    deliveredTx: settleTx,
    error: lost
      ? 'The Stellar address you gave can no longer receive USDC, so this was paid to your settlement address.'
      : instead
      ? `${o.dest_symbol} on ${CHAINS[o.dest_chain]?.name ?? o.dest_chain} could not be delivered, so this was paid as USDC to your Stellar settlement address.`
      : stuck
        ? 'The transfer to the other network stopped. Klyro support is checking it by hand; the money is safe.'
        : bridged && paid
          ? null
          : o.error,
    createdAt: o.created_at,
    customerRef: o.app_customer_ref ?? null,
    settleTo,
    settle: {
      /** 'app': your own settlement account gets it, and nobody else. 'address': the one you gave does. */
      to: elsewhere || stellarPayee(o) !== o.address || (o.settle_choice === 'address' && !instead) ? 'address' : 'app',
      chain: elsewhere ? o.dest_chain : 'stellar',
      asset: elsewhere ? o.dest_symbol : 'USDC',
      address: settleTo,
      // Bridged: the bridge's price when it was paid, so unknown until then. Otherwise exact from the start.
      expectedAmount: bridged ? (b ? fmt(b.amount_out, b.dest_decimals) : null) : deliver,
      minAmount: bridged ? (b ? fmt(b.min_amount_out, b.dest_decimals) : null) : deliver,
      /** False when the order was meant for another network and was paid as USDC on Stellar instead. */
      asRequested: !instead,
    },
    payTo: { bank: o.pay_bank, accountNumber: o.pay_account, accountName: o.pay_account_name },
    metadata: o.metadata ?? null,
  }
}

/** The same for many rows, with their bridges. */
export async function appOrders(ctx: Ctx, rows: Row[]) {
  const ids = rows.map((r) => r.bridge_id).filter(Boolean)
  const bridges = new Map<string, Row>(ids.length ? (await ctx.db.query('select * from bridge_orders where id = any($1)', [ids])).rows.map((b) => [b.id, b]) : [])
  return rows.map((r) => appOrder(ctx, r, bridges.get(r.bridge_id) ?? null))
}

/* ------------------------------------------------------------------ telling the app */

async function send(ctx: Ctx, appId: string, order: { status: string }) {
  const app = (await ctx.db.query('select webhook_url, webhook_secret from dev_apps where id = $1 and revoked_at is null', [appId])).rows[0]
  if (app?.webhook_url) await enqueueWebhook(ctx, app.webhook_url, app.webhook_secret, `naira.order.${order.status}`, order)
}

/** Tells the app its order changed (signed, retried by the webhook worker). `before` is the row's status before the change. */
export async function notifyApp(ctx: Ctx, o: Row, before: string) {
  if (o.dest_asset && o.status === 'delivered') {
    // The bridge was paid at once: the app has not heard yet that the naira arrived.
    if (o.bridge_id && before !== 'received') await send(ctx, o.app_id, (await appOrders(ctx, [o]))[0])
    return finish(ctx, o.id)
  }
  if (o.status !== before) await send(ctx, o.app_id, (await appOrders(ctx, [o]))[0])
}

/** Sends `delivered` for an order on another network, once, when the money is really there. */
async function finish(ctx: Ctx, id: string) {
  await tx(ctx.db, async (c) => {
    const o = (await c.query(`select * from onramp_orders where id = $1 and app_id is not null and app_final_at is null and status = 'delivered' for update`, [id])).rows[0]
    if (!o) return
    const inTx = { ...ctx, db: c } as unknown as Ctx
    const [order] = await appOrders(inTx, [o])
    if (order.status !== 'delivered') return
    await c.query('update onramp_orders set app_final_at = now() where id = $1', [id])
    await send(inTx, o.app_id, order)
  })
}

/** Orders whose money was still on its way to another network (worker). */
export async function settleTick(ctx: Ctx) {
  const { rows } = await ctx.db.query(`select id from onramp_orders where app_id is not null and dest_asset is not null and app_final_at is null and status = 'delivered' order by updated_at desc limit 100`)
  for (const r of rows) await finish(ctx, r.id).catch((e) => ctx.log.warn({ order: r.id, err: (e as Error).message }, 'app order not finished; will retry'))
}
