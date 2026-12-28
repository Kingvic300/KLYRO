/**
 * Cross-chain USDC by Circle CCTP V2: Stellar → Base, through Klyro (route A).
 *
 *   1. createTransfer: the order and a payment request to Klyro's paymaster for amount + fee. The
 *      user pays it like any payment, so the account's limits, allowlist and lock apply.
 *   2. fundCctp (when the request is paid): the paymaster burns `amount` on Stellar for minting to
 *      the user's Base address. A burn that surely did not go out is refunded; one whose outcome is
 *      unknown goes to `requires_attention`, never retried, so a burn can never happen twice.
 *   3. cctpTick: waits for Circle's attestation, checks the message is exactly this transfer, then
 *      Klyro's relayer calls receiveMessage on Base. Base accepts a message once (its nonce), and
 *      anyone may relay it, so retrying the mint is always safe: the nonce is checked first.
 *
 * With `swap`, step 2 mints to Klyro's relayer instead, and swap.ts turns it into the network's own coin at the person's
 * address, or brings the USDC back.
 *
 * `completed` only once the mint on Base is confirmed. Why route A: the account contract refuses
 * `approve` of a token with a spending limit (so limits can't be side-stepped), and Circle's
 * TokenMessengerMinter on Stellar draws on an allowance (a mainnet simulation without one fails with
 * the token's AllowanceError). Klyro holds the USDC for the seconds between payment and burn.
 */
import { neverPaid, track } from '../stellar/payouts'
import { formatUnits, parseUnits, type Hex } from 'viem'
import type { Ctx } from '../../configuration/context'
import { EVM_CCTP, EVM_CHAINS, evmWallet, mintGasOn, notSent, type EvmChain, type EvmWallet } from '../../gateway/base'
import { relayer } from '../../gateway/evm-wallet'
import { coinSwapOn, exchangeOn, fairCoinPrice } from '../../gateway/coin-swap'
import { LIFI_LEAST } from '../../gateway/lifi'
import { usdPrice } from '../../gateway/market'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { tx } from '../../data/db'
import { randomToken } from '../../utils/encoding'
import { fromUnits, toUnits } from '../stellar/actions'
import { refundToWallet } from '../stellar/deposits'
import { event } from '../stellar/events'
import { tellLanded } from '../stellar/push'
import { stellarNet, tokens, type StellarDeployment } from '../stellar/net'
import { DOMAIN, STELLAR_CCTP, attestation, burnFromStellar, evmBytes32, toCctp } from './cctp'
import { advanceSwap, coin, readyToSwap } from './swap'
import { CHAINS, bridgeOff } from '../stellar/bridge'

/** How long a transfer waits to be paid. */
const PAY_WITHIN_MIN = 30
/** No attestation after this long: a person should look (the worker keeps trying). */
const LATE_HOURS = 6
/** Gas of letting the exchange take the USDC. */
const APPROVE_GAS = 60_000n
/** The price of a swap may move this much, in basis points, between the review and the swap a minute or two later. */
const SWAP_ROOM = 100

/** A no that asking again in a moment won't change: the app shows it at once, and it is not logged as a fault. */
const shut = (why: string) => new ApiError(503, 'route_unavailable', why, { retry: false })

const isEvm = (c: string): c is EvmChain => c in EVM_CCTP
/** CCTP destinations switched on (CCTP_CHAINS). */
export const enabledChains = (ctx: Ctx) => new Set(ctx.cfg.CCTP_CHAINS.split(',').map((x) => x.trim()).filter(isEvm))
const netOf = (ctx: Ctx): 'mainnet' | 'testnet' => (stellarNet(ctx)?.name === 'testnet' ? 'testnet' : 'mainnet')

/** Null when the CCTP route to `chain` can be offered, else why not. */
export function cctpOff(ctx: Ctx, chain: EvmChain = 'base'): string | null {
  if (!ctx.cfg.CCTP_ENABLED) return 'Cross-chain transfers are switched off.'
  if (!stellarNet(ctx)) return 'Stellar is not configured.'
  if (!evmWallet(ctx, chain)) return 'No relayer key is configured (BASE_RELAYER_KEY).'
  if (!enabledChains(ctx).has(chain)) return `${EVM_CCTP[chain].name} is not switched on yet: its relayer needs ${EVM_CCTP[chain].gas.symbol} for gas first.`
  return null
}

/** Networks Klyro knows, and what a Klyro account can do on each. */
export function networks(ctx: Ctx) {
  const net = netOf(ctx)
  return [
    { id: 'stellar', name: 'Stellar', cctpDomain: DOMAIN.stellar, usdc: { native: true, contract: stellarNet(ctx) ? tokens(stellarNet(ctx)!).USDC.contract : null }, klyroAccount: { canSend: true, canReceive: true } },
    ...EVM_CHAINS.map((c) => ({ id: c, name: EVM_CCTP[c].name, cctpDomain: EVM_CCTP[c].domain, usdc: { native: true, contract: EVM_CCTP[c][net].usdc }, klyroAccount: { canSend: false, canReceive: true, note: `Klyro can deliver USDC to any ${EVM_CCTP[c].name} address but cannot send from one yet.` } })),
  ]
}

/**
 * What Klyro's relayer spends on `chain`, in USDC (6 decimals, rounded up to the cent): the live gas
 * price times `gas` (a receiveMessage's, unless a swap follows), at the gas token's price. Refuses when the relayer
 * hasn't the gas to mint, so nothing is burned that can't be delivered.
 */
export async function networkFee(ctx: Ctx, chain: EvmChain, gas = mintGasOn(chain)): Promise<string> {
  const w = evmWallet(ctx, chain)!
  const [gasPrice, balance, usd] = await Promise.all([w.gasPrice(), w.ethBalance(), usdPrice(ctx, EVM_CCTP[chain].gas.gecko)]).catch(() => [null, null, null] as const)
  if (gasPrice === null || balance === null) throw unavailable(`${EVM_CCTP[chain].name} is not answering. Try again shortly.`, 'route_unavailable')
  const cost = gasPrice * gas
  if (balance < cost * 2n) throw shut(`Klyro's relayer is low on ${EVM_CCTP[chain].gas.symbol} on ${EVM_CCTP[chain].name}. Try another network, or try later.`)
  if (!usd) throw unavailable(`No price for ${EVM_CCTP[chain].gas.symbol} right now, so the network fee can't be quoted.`, 'route_unavailable')
  const cents = Math.max(1, Math.ceil((Number(cost) / 1e18) * usd * 100))
  return fromUnits(BigInt(cents) * 100_000n)
}

export interface Route {
  from: string
  to: string
  token: 'USDC'
  protocol: 'cctp' | 'near_intents'
  /** True when the token that arrives is the destination chain's native USDC, issued by Circle. */
  nativeUsdc: boolean
  available: boolean
  reason: string | null
  fees: { klyroBps: number | null; flatUsdc?: number; protocol: string | null; network: string }
  limits: { minUsdc: number; maxUsdc: number } | null
  /** The network's own coin, when this route can also swap the USDC into it on arrival. */
  swapsTo?: string | null
  /** The exchange that makes that swap. */
  swapsBy?: string | null
  /** Seconds, only where there is a reliable figure; otherwise null and a note. */
  etaSecs: number | null
  etaNote: string | null
  notes: string[]
}

const chainIdOf = (ctx: Ctx, chain: EvmChain) => EVM_CCTP[chain][netOf(ctx)].chain.id
/** Never from the wallet the treasury pools: it would take USDC that belongs to someone for collected fees. */
const canSwap = (ctx: Ctx, chain: EvmChain) => coinSwapOn(ctx, chainIdOf(ctx, chain)) && relayer(ctx)?.address !== evmWallet(ctx, chain)?.address

/** Every route Klyro can or cannot take, with the reason when it can't. Nothing here is guessed. */
export function routes(ctx: Ctx): Route[] {
  const bridge = bridgeOff(ctx)
  const out: Route[] = []
  for (const chain of EVM_CHAINS) {
    const off = cctpOff(ctx, chain)
    const name = EVM_CCTP[chain].name
    out.push({
      from: 'stellar',
      to: chain,
      token: 'USDC',
      protocol: 'cctp',
      nativeUsdc: true,
      available: !off,
      reason: off,
      fees: { klyroBps: ctx.cfg.CCTP_FEE_BPS, flatUsdc: ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC, protocol: '0', network: `${name} gas, quoted live and shown before you sign. Stellar's is paid by Klyro.` },
      limits: { minUsdc: ctx.cfg.CCTP_MIN_USDC, maxUsdc: ctx.cfg.CCTP_MAX_USDC },
      swapsTo: !off && canSwap(ctx, chain) ? EVM_CCTP[chain].gas.symbol : null,
      swapsBy: !off && canSwap(ctx, chain) ? exchangeOn(chainIdOf(ctx, chain)) : null,
      etaSecs: null,
      etaNote: 'Circle publishes no fixed time for Stellar: a standard transfer is minted once Circle attests the finalized burn.',
      notes: ['Native USDC transfer: no transfer fee beyond Klyro’s.', 'Klyro holds the USDC for the seconds between your payment and the burn.', `Up to 6 decimals: USDC on ${name} has 6.`],
    })
  }
  out.push({
    from: 'evm',
    to: 'stellar',
    token: 'USDC',
    protocol: 'cctp',
    nativeUsdc: true,
    available: false,
    reason: 'Klyro wallets on other chains cannot send yet.',
    fees: { klyroBps: null, protocol: null, network: 'n/a' },
    limits: null,
    etaSecs: null,
    etaNote: null,
    notes: [],
  })
  // The NEAR Intents bridge: a solver network, not Circle. Quoted per transfer.
  for (const [chain, c] of Object.entries(CHAINS))
    out.push({
      from: 'stellar',
      to: chain,
      token: 'USDC',
      protocol: 'near_intents',
      nativeUsdc: false,
      available: !bridge,
      reason: bridge,
      fees: { klyroBps: ctx.cfg.STELLAR_BRIDGE_FEE_BPS, flatUsdc: ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC, protocol: 'In the quote', network: 'Paid by Klyro on Stellar' },
      limits: null,
      etaSecs: null,
      etaNote: 'The quote gives an estimate.',
      notes: [`Sent to ${c.name} through a cross-chain swap network. What arrives is the token named in the quote.`],
    })
  return out
}

/** The route for a request, or an error saying why it can't go, before anything is signed. */
export function routeFor(ctx: Ctx, from: string, to: string, token: string): Route {
  if (token !== 'USDC') throw bad('Only USDC moves between networks with Klyro.')
  const r = routes(ctx).find((x) => x.from === from && x.to === to && x.protocol === 'cctp')
  if (!r) throw bad(`Klyro has no CCTP route from ${from} to ${to}.`, 'route_unsupported')
  if (!r.available) throw shut(r.reason ?? 'This route is not available.')
  return r
}

/** Klyro's flat cross-chain fee, in Stellar USDC units (7 decimals). */
export const flatFee = (ctx: Ctx) => BigInt(Math.round(ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC * 1e6)) * 10n

/** Klyro's fee for `amount`, rounded up to 6 decimals. */
export function cctpFee(ctx: Ctx, amount: string) {
  const u = toUnits(amount)
  const raw = (u * BigInt(ctx.cfg.CCTP_FEE_BPS) + 9_999n) / 10_000n
  return fromUnits(((raw + 9n) / 10n) * 10n)
}

export function publicTransfer(o: Record<string, any>, n?: StellarDeployment | null) {
  const dest = isEvm(o.to_chain) ? EVM_CCTP[o.to_chain][(o.network as 'mainnet' | 'testnet') ?? 'mainnet'] : null
  return {
    id: o.id as string,
    from: o.from_chain as string,
    to: o.to_chain as string,
    /** Who gets it: for a swap the USDC itself goes to Klyro's relayer first. */
    recipient: (o.swap_to ?? o.recipient) as string,
    amount: o.amount as string,
    fee: o.fee as string,
    networkFee: (o.network_fee as string) ?? '0',
    toName: isEvm(o.to_chain) ? EVM_CCTP[o.to_chain].name : o.to_chain,
    status: o.status as string,
    stages: {
      paid: o.paid_tx ?? null,
      burned: o.burn_tx ?? null,
      attested: !!o.message_nonce,
      minted: o.mint_tx ?? null,
    },
    received: o.minted_units ? fromUnits(BigInt(o.minted_units) * 10n) : null,
    refund: o.refund_tx ? { amount: o.refund_amount, tx: o.refund_tx } : null,
    error: o.error ?? null,
    swap: o.swap_to
      ? {
          asset: o.swap_asset as string,
          minOut: formatUnits(BigInt(o.swap_min), 18),
          out: o.swap_out ? coin(o.swap_out) : null,
          state: (o.swap_state as string) ?? null,
          explorer: o.swap_tx && dest ? `${dest.explorer}/tx/${o.swap_tx}` : null,
        }
      : null,
    explorer: {
      burn: o.burn_tx && n ? `https://stellar.expert/explorer/${n.name === 'mainnet' ? 'public' : 'testnet'}/tx/${o.burn_tx}` : null,
      mint: o.mint_tx && dest && /^0x[0-9a-f]{64}$/i.test(o.mint_tx) ? `${dest.explorer}/tx/${o.mint_tx}` : null,
    },
    usdcOnDestination: dest?.usdc ?? null,
    deadline: new Date(o.deadline).toISOString(),
    createdAt: new Date(o.created_at).toISOString(),
    updatedAt: new Date(o.updated_at).toISOString(),
  }
}

/** Every fee on `amount`, `network` included: what is paid on top of it. */
const allFees = (ctx: Ctx, amount: string, network: string) => fromUnits(toUnits(cctpFee(ctx, amount)) + toUnits(network) + flatFee(ctx))

function checkAmount(ctx: Ctx, amount: string, name: string) {
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(amount)) throw bad(`Up to 6 decimals: USDC on ${name} has no smaller unit.`)
  const v = Number(amount)
  if (v < ctx.cfg.CCTP_MIN_USDC || v > ctx.cfg.CCTP_MAX_USDC) throw bad(`Send between ${ctx.cfg.CCTP_MIN_USDC} and ${ctx.cfg.CCTP_MAX_USDC} USDC.`)
}

/** `amount` USDC on Stellar into `to`'s own coin, delivered: the price, the least that arrives, and every fee. */
export async function swapQuote(ctx: Ctx, to: string, amount: string) {
  routeFor(ctx, 'stellar', to, 'USDC')
  const chain = to as EvmChain
  const { name, gas } = EVM_CCTP[chain]
  if (!canSwap(ctx, chain)) throw unavailable(`Swapping USDC on ${name} is not switched on.`, 'no_route')
  checkAmount(ctx, amount, name)
  const route = await fairCoinPrice(ctx, { id: chainIdOf(ctx, chain), name, gecko: gas.gecko }, parseUnits(amount, 6), evmWallet(ctx, chain)!.address)
  // What the relayer spends: the mint, the approval and the swap. Bringing the USDC back costs less than the swap would.
  const network = await networkFee(ctx, chain, mintGasOn(chain) + APPROVE_GAS + (route.gas * 12n) / 10n)
  const fee = allFees(ctx, amount, network)
  return { asset: gas.symbol, out: route.out, amountOut: formatUnits(route.out, 18), minOut: formatUnits((route.out * BigInt(10_000 - SWAP_ROOM)) / 10_000n, 18), networkFee: network, fee, total: fromUnits(toUnits(amount) + toUnits(fee)) }
}

/**
 * Opens a transfer: the order and the payment the user signs to start it. With `swap`, what arrives is the network's own
 * coin, at least `minOut` of it: the figure the person was shown.
 */
/** The note on the payment. At most 28 characters, as every Stellar payment's: longer, and /prepare refuses the send. The request id is what matches it. */
export const sendLabel = (chain: EvmChain) => `To ${EVM_CCTP[chain].name}`

export async function createTransfer(ctx: Ctx, address: string, i: { to: string; recipient: string; amount: string; swap?: { minOut: string } }) {
  routeFor(ctx, 'stellar', i.to, 'USDC')
  const chain = i.to as EvmChain
  const name = EVM_CCTP[chain].name
  const n = stellarNet(ctx)!
  if (!/^0x[0-9a-fA-F]{40}$/.test(i.recipient)) throw bad(`That is not a ${name} address (0x and 40 hex characters).`)
  if (/^0x0{40}$/i.test(i.recipient)) throw bad('That address would burn the USDC for good.')
  checkAmount(ctx, i.amount, name)
  const q = i.swap ? await swapQuote(ctx, chain, i.amount) : null
  const least = i.swap ? parseUnits(i.swap.minOut, 18) : 0n
  if (q && least <= 0n) throw bad('Say the least you will accept.')
  // Too close to the price now, the swap would likely fail: ask for a fresh look instead.
  if (q && least > (q.out * 995n) / 1000n) throw bad('The price just moved. Check the new one and try again.', 'price_moved')
  const ours = evmWallet(ctx, chain)!.address
  const gas = q ? q.networkFee : await networkFee(ctx, chain)
  const fee = allFees(ctx, i.amount, gas)
  const total = fromUnits(toUnits(i.amount) + toUnits(fee))
  const id = `xc_${randomToken(10)}`
  const requestId = randomToken(9)
  const deadline = new Date(Date.now() + PAY_WITHIN_MIN * 60_000)
  await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5,$6)`, [requestId, n.name, n.paymaster.publicKey(), total, `Klyro to ${name} ${id}`, deadline])
  const { rows } = await ctx.db.query(
    `insert into cctp_transfers (id, address, network, from_chain, to_chain, recipient, amount, fee, network_fee, request_id, deadline, swap_to, swap_asset, swap_min) values ($1,$2,$3,'stellar',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *`,
    [id, address, n.name, chain, (q ? ours : i.recipient).toLowerCase(), i.amount.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''), fee, gas, requestId, deadline, q ? i.recipient.toLowerCase() : null, q?.asset ?? null, q ? least.toString() : null],
  )
  return { transfer: publicTransfer(rows[0], n), requestId, action: { type: 'transfer' as const, asset: 'USDC', to: n.paymaster.publicKey(), amount: total, memo: sendLabel(chain) } }
}

/** What `deliver` USDC (7-decimal units) already in Klyro's hands becomes once every fee of the route is out of it. */
export async function splitPaid(ctx: Ctx, chain: EvmChain, deliver: bigint, swap: boolean) {
  const name = EVM_CCTP[chain].name
  const route = (units: bigint) => fairCoinPrice(ctx, { id: chainIdOf(ctx, chain), name, gecko: EVM_CCTP[chain].gas.gecko }, units, evmWallet(ctx, chain)!.address)
  // The least that can go: Circle's own, or for INJ what the exchange there takes. Told in the refusal as what `deliver` would have to be.
  const cctpLeast = BigInt(Math.round(ctx.cfg.CCTP_MIN_USDC * 1e7))
  const floor = swap && chain === 'injective' && LIFI_LEAST * 10n > cctpLeast ? LIFI_LEAST * 10n : cctpLeast
  // The gas of the swap hardly depends on the amount: priced once on everything, then the price itself on what is left.
  const network = toUnits(await networkFee(ctx, chain, swap ? mintGasOn(chain) + APPROVE_GAS + ((await route(toCctp(deliver > floor ? deliver : floor))).gas * 12n) / 10n : mintGasOn(chain)))
  const left = deliver - network - flatFee(ctx)
  let amount = left > 0n ? ((left * 10_000n) / BigInt(10_000 + ctx.cfg.CCTP_FEE_BPS) / 10n) * 10n : 0n
  while (amount > 0n && amount + toUnits(cctpFee(ctx, fromUnits(amount))) > left) amount -= 10n
  if (amount < floor) throw bad('That amount is too small to deliver there.', 'below_minimum', { needUsdc: fromUnits(floor + toUnits(cctpFee(ctx, fromUnits(floor))) + flatFee(ctx) + network) })
  const out = swap ? (await route(toCctp(amount))).out : toCctp(amount)
  return { amount, fee: deliver - amount, network, out, min: swap ? (out * BigInt(10_000 - SWAP_ROOM)) / 10_000n : out }
}

/** The payment a transfer made by `sendPaid` stands on. One order makes one transfer. */
export const paidKey = (orderId: string) => `buy:${orderId}`
export const paidTransfer = async (ctx: Ctx, orderId: string): Promise<Record<string, any> | null> => (await ctx.db.query('select * from cctp_transfers where request_id = $1', [paidKey(orderId)])).rows[0] ?? null

/**
 * Sends USDC Klyro already holds for `address` (a naira purchase) to another network. The same road as a transfer the
 * person pays for: burned once, followed to the end, and everything goes back to `address` if it can't be done. Safe to call again for the same order.
 */
export async function sendPaid(ctx: Ctx, n: StellarDeployment, o: { orderId: string; address: string; chain: EvmChain; recipient: Hex; deliver: bigint; swap: boolean; paidTx: string | null }) {
  const key = paidKey(o.orderId)
  if (!(await paidTransfer(ctx, o.orderId))) {
    const s = await splitPaid(ctx, o.chain, o.deliver, o.swap)
    const { name, gas } = EVM_CCTP[o.chain]
    await tx(ctx.db, async (c) => {
      await c.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, status, paid_tx, paid_by, paid_at) values ($1,$2,$3,'USDC',$4,$5,'paid',$6,$7,now()) on conflict (id) do nothing`, [key, n.name, n.paymaster.publicKey(), fromUnits(o.deliver), `Naira purchase to ${name}`, o.paidTx, o.address])
      await c.query(
        `insert into cctp_transfers (id, address, network, from_chain, to_chain, recipient, amount, fee, network_fee, request_id, deadline, swap_to, swap_asset, swap_min) values ($1,$2,$3,'stellar',$4,$5,$6,$7,$8,$9,now() + interval '7 days',$10,$11,$12) on conflict do nothing`,
        [`xc_${randomToken(10)}`, o.address, n.name, o.chain, (o.swap ? evmWallet(ctx, o.chain)!.address : o.recipient).toLowerCase(), fromUnits(s.amount), fromUnits(s.fee), fromUnits(s.network), key, o.swap ? o.recipient.toLowerCase() : null, o.swap ? gas.symbol : null, o.swap ? s.min.toString() : null],
      )
    })
  }
  await fundCctp(ctx, key, o.address)
  return (await paidTransfer(ctx, o.orderId))!
}

/** A send error after which the burn surely did not land (simulation, refused, failed or expired). */
const surelyNotSent = (e: unknown) => /simulation|send failed|ended as (FAILED|EXPIRED|NOT_FOUND)/i.test((e as Error).message ?? '')

/** Burns once the user has paid Klyro. Returns null when the request is not a CCTP transfer. */
export async function fundCctp(ctx: Ctx, requestId: string, payer: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  const paidTx = (await ctx.db.query<{ paid_tx: string }>('select paid_tx from payment_requests where id = $1', [requestId])).rows[0]?.paid_tx ?? null
  const { rows } = await ctx.db.query(`update cctp_transfers set status = 'paid', paid_tx = $2, updated_at = now() where request_id = $1 and status = 'awaiting_payment' returning *`, [requestId, paidTx])
  const o = rows[0]
  if (!o) return null
  try {
    const sent = await burnFromStellar(n, toUnits(o.amount), o.recipient as Hex, EVM_CCTP[o.to_chain as EvmChain].domain, await track(ctx, `cctp-burn:${o.id}`))
    const up = await ctx.db.query(`update cctp_transfers set status = 'burned', burn_tx = $2, error = null, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    await event(ctx, { address: o.address, kind: 'cross_chain', title: o.swap_to ? `Swapping ${o.amount} USDC to ${o.swap_asset} on ${EVM_CCTP[o.to_chain as EvmChain]?.name ?? o.to_chain}` : `Sending ${o.amount} USDC to ${EVM_CCTP[o.to_chain as EvmChain]?.name ?? o.to_chain}`, detail: { transferId: o.id, recipient: o.swap_to ?? o.recipient }, txHash: sent.hash, status: 'pending' })
    return { status: 'burned' as const, order: up.rows[0] }
  } catch (e) {
    const msg = (e as Error).message.slice(0, 200)
    if (!surelyNotSent(e) || !(await neverPaid(ctx, `cctp-burn:${o.id}`))) {
      ctx.log.error({ transfer: o.id, err: msg }, 'cctp burn outcome unknown: healTick checks the chain')
      const up = await ctx.db.query(`update cctp_transfers set status = 'requires_attention', error = $2, updated_at = now() where id = $1 returning *`, [o.id, `The burn's outcome is unknown (${msg}). Klyro is checking; nothing will be sent twice.`])
      return { status: 'requires_attention' as const, order: up.rows[0] }
    }
    const total = toUnits(o.amount) + toUnits(o.fee)
    const back = await refundToWallet(ctx, n, tokens(n).USDC.contract, payer, total, await track(ctx, `cctp-refund:${o.id}`)).catch(() => null)
    const up = await ctx.db.query(`update cctp_transfers set status = $2, refund_amount = $3, refund_tx = $4, error = $5, updated_at = now() where id = $1 returning *`, [
      o.id,
      back ? 'refunded' : 'requires_attention',
      fromUnits(total),
      back?.hash ?? null,
      back ? 'Could not burn on Stellar; refunded in full.' : `The burn failed and the refund failed too: ${msg}`,
    ])
    await event(ctx, { address: o.address, kind: 'cross_chain', title: back ? `Transfer to ${EVM_CCTP[o.to_chain as EvmChain]?.name ?? o.to_chain} could not start; ${fromUnits(total)} USDC refunded` : 'Cross-chain transfer could not start; refund pending', detail: { transferId: o.id }, txHash: back?.hash ?? null, status: 'failed' })
    return { status: 'failed' as const, order: up.rows[0] }
  }
}

/** Follows burned transfers to their mint on Base, and expires unpaid ones (worker). `restSecs`: how long one that just failed a step waits. */
export async function cctpTick(ctx: Ctx, restSecs = 0) {
  const n = stellarNet(ctx)
  await ctx.db.query(`update cctp_transfers set status = 'expired', updated_at = now() where status = 'awaiting_payment' and deadline < now()`)
  if (!n) return 0
  const { rows } = await ctx.db.query(
    `select * from cctp_transfers
      where (error is null or updated_at < now() - make_interval(secs => $1)) and (status in ('burned', 'attested') or (status = 'requires_attention' and burn_tx is not null and mint_tx is null and message_nonce is null and error like 'Circle%')
        or (swap_to is not null and swap_state is null and status = 'completed'))
      order by updated_at limit 20`,
    [restSecs],
  )
  // Each transfer mints with the relayer on its own destination chain: one at a time there, the chains side by side.
  await Promise.all(
    EVM_CHAINS.map(async (chain) => {
      const mine = rows.filter((o) => o.to_chain === chain)
      const w = mine.length ? evmWallet(ctx, chain) : null
      if (w) for (const o of mine) await advance(ctx, n, w, o).catch((e) => ctx.log.warn({ transfer: o.id, err: (e as Error).message }, 'cctp advance failed'))
    }),
  )
  return rows.length
}

async function advance(ctx: Ctx, n: StellarDeployment, w: EvmWallet, o: Record<string, any>) {
  if (o.swap_state) return advanceSwap(ctx, n, w, o)
  // Minted to the relayer by the release before this one, which knew nothing of swaps.
  if (o.swap_to && o.status === 'completed') return arrived(ctx, n, w, o, o.mint_tx, o.minted_units)
  const a = await attestation(ctx, n.name, DOMAIN.stellar, o.burn_tx)
  if (!a) {
    if (Date.now() - new Date(o.updated_at).getTime() > LATE_HOURS * 3600_000 && o.status !== 'requires_attention')
      await ctx.db.query(`update cctp_transfers set status = 'requires_attention', error = $2, updated_at = now() where id = $1`, [o.id, `Circle has not attested the burn after ${LATE_HOURS} hours. Klyro keeps checking; the USDC is not lost.`])
    return
  }
  // Only ever mint exactly what this transfer burned, to exactly its recipient.
  const p = a.parsed
  const want = toCctp(toUnits(o.amount))
  if (p.destinationDomain !== EVM_CCTP[o.to_chain as EvmChain].domain || p.mintRecipient.toLowerCase() !== evmBytes32(o.recipient).toLowerCase() || p.amount !== want) {
    await ctx.db.query(`update cctp_transfers set status = 'requires_attention', message_nonce = $2, error = $3, updated_at = now() where id = $1`, [o.id, p.nonce, 'The attested message does not match this transfer. A person must check it.'])
    ctx.log.error({ transfer: o.id, parsed: { ...p, amount: p.amount.toString(), feeExecuted: p.feeExecuted.toString() } }, 'cctp message mismatch')
    return
  }
  if (o.status !== 'attested') await ctx.db.query(`update cctp_transfers set status = 'attested', message_nonce = $2, error = null, updated_at = now() where id = $1`, [o.id, p.nonce])
  const minted = (p.amount - p.feeExecuted).toString()
  // Already received there (by us on an earlier try, or by anyone: receiveMessage is open).
  if (await w.nonceUsed(p.nonce)) return arrived(ctx, n, w, o, 'relayed', minted)
  try {
    const hash = await w.receive(a.message, a.attestation)
    return arrived(ctx, n, w, o, hash, minted)
  } catch (e) {
    // Safe to try again next pass: the nonce check above stops a second mint.
    await ctx.db.query(`update cctp_transfers set attempts = attempts + 1, error = $2, updated_at = now() where id = $1`, [o.id, `Minting on ${EVM_CCTP[o.to_chain as EvmChain].name} failed${notSent(e) ? ' before sending' : ''}: ${(e as Error).message.slice(0, 160)}. Retrying.`])
    if (o.attempts + 1 >= 10 && !o.swap_to) await ctx.db.query(`update cctp_transfers set status = 'requires_attention' where id = $1`, [o.id])
  }
}

/** The USDC is on the other network: the end of a transfer, and the start of the swap when there is one. */
async function arrived(ctx: Ctx, n: StellarDeployment, w: EvmWallet, o: Record<string, any>, mintTx: string, minted: string) {
  if (!o.swap_to) return finish(ctx, o, mintTx, minted)
  const ready = await readyToSwap(ctx, o.id, mintTx, minted)
  if (ready) await advanceSwap(ctx, n, w, ready)
}

async function finish(ctx: Ctx, o: Record<string, any>, mintTx: string, mintedUnits: string) {
  const { rowCount } = await ctx.db.query(`update cctp_transfers set status = 'completed', mint_tx = $2, minted_units = $3, error = null, updated_at = now() where id = $1 and status <> 'completed'`, [o.id, mintTx, mintedUnits])
  if (rowCount) {
    const name = EVM_CCTP[o.to_chain as EvmChain]?.name ?? o.to_chain
    void tellLanded(ctx, o.address, { id: o.id, title: `Your USDC is on ${name}`, body: `${fromUnits(BigInt(mintedUnits) * 10n)} USDC arrived. If you were swapping it, open Swap to finish.` })
    await event(ctx, { address: o.address, kind: 'cross_chain', title: `${fromUnits(BigInt(mintedUnits) * 10n)} USDC arrived on ${name}`, detail: { transferId: o.id, recipient: o.recipient, mintTx }, txHash: o.burn_tx, status: 'confirmed' })
  }
}

export { STELLAR_CCTP }
