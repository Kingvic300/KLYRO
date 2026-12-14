/**
 * Moving USDC between the wallet's own accounts on Stellar and Starknet, through NEAR Intents 1Click,
 * so a payment can use the wallet's whole balance whichever network it goes out on.
 *
 *   to Starknet: the Stellar account pays 1Click's muxed deposit address; 1Click pays the wallet's
 *     Starknet account. A refund comes back to Klyro's refund account, which pays the wallet back.
 *   to Stellar: the Starknet account pays 1Click's deposit address; 1Click pays Klyro's paymaster
 *     (it cannot pay a Stellar contract account), which forwards it to the wallet. A refund goes
 *     straight back to the wallet's Starknet account.
 *
 * Quotes are exact-output: the payment needs a set amount on the other side. 1Click runs on mainnet
 * only, like the bridge.
 */
import { tx } from '../../data/db'
import { track } from '../stellar/payouts'
import type { Ctx } from '../../configuration/context'
import { bad, notFound, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { muxed } from '../stellar/actions'
import { bridgeOff, oc, refundTo } from '../stellar/bridge'
import { paymasterTransfer } from '../stellar/core'
import { refundToWallet } from '../stellar/deposits'
import { stellarNet, tokens } from '../stellar/net'
import { starknetNet } from '../starknet/net'
import { walletAccount } from '../starknet/wallet'

export type MoveNetwork = 'stellar' | 'starknet'
const DECIMALS: Record<MoveNetwork, number> = { stellar: 7, starknet: 6 }
const FINAL = new Set(['success', 'refunded', 'failed', 'expired'])
const STATUS: Record<string, string> = { PENDING_DEPOSIT: 'awaiting_deposit', KNOWN_DEPOSIT_TX: 'deposited', PROCESSING: 'processing', SUCCESS: 'success', INCOMPLETE_DEPOSIT: 'incomplete', REFUNDED: 'refunding', FAILED: 'failed' }

const units = (s: string, d: number) => {
  const [w, f = ''] = s.split('.')
  return BigInt(w || '0') * 10n ** BigInt(d) + BigInt((f + '0'.repeat(d)).slice(0, d))
}
const decimal = (u: bigint | string, d: number) => {
  const s = BigInt(u).toString().padStart(d + 1, '0')
  const f = s.slice(-d).replace(/0+$/, '')
  return f ? `${s.slice(0, -d)}.${f}` : s.slice(0, -d)
}

/** Null when moving is possible, else why not. */
export function moveOff(ctx: Ctx): string | null {
  const why = bridgeOff(ctx)
  if (why) return why.replace('Bridging', 'Moving money between networks')
  if (!starknetNet(ctx)) return 'Starknet is not on.'
  return null
}

let ids: { at: number; usdc: Partial<Record<MoveNetwork, string>> } | null = null
async function usdcIds(ctx: Ctx) {
  if (ids && Date.now() - ids.at < 10 * 60_000) return ids.usdc
  const list = await oc<{ assetId: string; blockchain: string; symbol: string }[]>(ctx, '/v0/tokens')
  const usdc: Partial<Record<MoveNetwork, string>> = {}
  for (const t of list) if (t.symbol === 'USDC' && (t.blockchain === 'stellar' || t.blockchain === 'starknet')) usdc[t.blockchain] = t.assetId
  ids = { at: Date.now(), usdc }
  return usdc
}

export const publicMove = (m: Record<string, any>) => ({
  id: m.id as string,
  from: m.from_network as MoveNetwork,
  to: m.to_network as MoveNetwork,
  asset: m.asset as string,
  amountIn: m.amount_in as string,
  amountOut: m.amount_out as string,
  status: m.status as string,
  error: (m.error as string | null) ?? null,
  deadline: m.deadline,
})

/**
 * A quote to have `amount` USDC arrive on `to` from the wallet's other account, and the transfer the
 * wallet signs to start it (on the `from` network).
 */
export async function quoteMove(ctx: Ctx, wallet: string, to: MoveNetwork, amount: string) {
  const why = moveOff(ctx)
  if (why) throw unavailable(why, 'move_off')
  const from: MoveNetwork = to === 'stellar' ? 'starknet' : 'stellar'
  const st = stellarNet(ctx)!
  const sn = starknetNet(ctx)!
  const snAcct = await walletAccount(ctx, sn, wallet)
  const asset = await usdcIds(ctx)
  if (!asset.stellar || !asset.starknet) throw unavailable('Moving USDC between networks is not offered right now.', 'move_unavailable')
  const toStellar = to === 'stellar'
  const q = await oc<{ quote: { amountIn: string; amountOut: string; minAmountOut: string; depositAddress?: string; depositMemo?: string; deadline?: string; timeEstimate?: number } }>(ctx, '/v0/quote', {
    method: 'POST',
    body: {
      dry: false,
      depositMode: toStellar ? 'SIMPLE' : 'MEMO',
      swapType: 'EXACT_OUTPUT',
      slippageTolerance: 100,
      originAsset: asset[from],
      depositType: 'ORIGIN_CHAIN',
      destinationAsset: asset[to],
      amount: units(amount, DECIMALS[to]).toString(),
      refundTo: toStellar ? snAcct.address : refundTo(ctx, st),
      refundType: 'ORIGIN_CHAIN',
      recipient: toStellar ? st.paymaster.publicKey() : snAcct.address,
      recipientType: 'DESTINATION_CHAIN',
      deadline: new Date(Date.now() + 3600_000).toISOString(),
      referral: 'klyro',
    },
  })
  const { depositAddress, depositMemo } = q.quote
  if (!depositAddress) throw unavailable('The bridge gave no deposit address.', 'move_unavailable')
  let payTo = depositAddress
  if (!toStellar) {
    if (!depositMemo || !/^G[A-Z2-7]{55}$/.test(depositAddress)) throw unavailable('The bridge gave a deposit address Klyro cannot pay.', 'move_unavailable')
    payTo = muxed(depositAddress, depositMemo)
  }
  const amountIn = decimal(q.quote.amountIn, DECIMALS[from])
  const id = `mv_${randomToken(8)}`
  const { rows } = await ctx.db.query(
    `insert into wallet_moves (id, wallet, from_network, to_network, asset, amount_in, amount_out, min_amount_out, pay_to, deposit_address, deposit_memo, recipient, deadline)
     values ($1,$2,$3,$4,'USDC',$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [id, wallet, from, to, amountIn, decimal(q.quote.amountOut, DECIMALS[to]), decimal(q.quote.minAmountOut, DECIMALS[to]), payTo, depositAddress, depositMemo ?? null, toStellar ? st.paymaster.publicKey() : snAcct.address, q.quote.deadline ?? new Date(Date.now() + 3600_000).toISOString()],
  )
  return { move: publicMove(rows[0]), timeEstimateSecs: q.quote.timeEstimate ?? null, network: from, action: { type: 'transfer' as const, asset: 'USDC', to: payTo, amount: amountIn } }
}

/** The wallet paid the deposit (tx `hash` on the `from` network): tell 1Click and follow it. */
export async function depositMove(ctx: Ctx, wallet: string, id: string, hash: string) {
  const { rows } = await ctx.db.query('select * from wallet_moves where id = $1 and wallet = $2', [id, wallet])
  const m = rows[0]
  if (!m) throw notFound()
  if (m.status !== 'awaiting_deposit') return publicMove(m)
  // Only a confirmed transfer from this wallet, of this amount, to this move's deposit address counts.
  const paid =
    m.from_network === 'stellar'
      ? await ctx.db.query(`select 1 from stellar_events where tx_hash = $1 and address = $2 and status = 'confirmed' and detail->'action'->>'to' = $3 and detail->'action'->>'amount' = $4`, [hash, wallet, m.pay_to, m.amount_in])
      : await ctx.db.query(`select 1 from starknet_events where tx_hash = $1 and wallet = $2 and status = 'confirmed' and detail->'action'->>'to' = $3 and detail->'action'->>'amount' = $4`, [hash, wallet, m.pay_to, m.amount_in])
  if (!paid.rowCount) throw bad('That transaction is not this deposit.', 'not_deposit')
  await oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash: hash, depositAddress: m.deposit_address, ...(m.deposit_memo ? { memo: m.deposit_memo } : {}) } }).catch((e) =>
    ctx.log.warn({ move: id, err: (e as Error).message }, 'move deposit notice failed; 1Click also watches the chain'),
  )
  const up = await ctx.db.query(`update wallet_moves set status = 'deposited', deposit_tx = $2, updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [id, hash])
  return publicMove(up.rows[0] ?? m)
}

export async function getMove(ctx: Ctx, wallet: string, id: string) {
  const { rows } = await ctx.db.query('select * from wallet_moves where id = $1 and wallet = $2', [id, wallet])
  if (!rows[0]) throw notFound()
  return publicMove(moveOff(ctx) ? rows[0] : await refreshMove(ctx, rows[0]).catch(() => rows[0]))
}

async function refreshMove(ctx: Ctx, m: Record<string, any>): Promise<Record<string, any>> {
  if (FINAL.has(m.status)) return m
  if (m.status === 'awaiting_deposit' && new Date(m.deadline) < new Date()) {
    const { rows } = await ctx.db.query(`update wallet_moves set status = 'expired', updated_at = now() where id = $1 and status = 'awaiting_deposit' returning *`, [m.id])
    return rows[0] ?? m
  }
  if (m.status !== 'forwarding' && m.status !== 'refunding') {
    const q = `depositAddress=${encodeURIComponent(m.deposit_address)}${m.deposit_memo ? `&depositMemo=${encodeURIComponent(m.deposit_memo)}` : ''}`
    const s = await oc<{ status: string; swapDetails?: { destinationChainTxHashes?: { hash: string }[]; amountOut?: string; refundedAmount?: string; refundReason?: string } }>(ctx, `/v0/status?${q}`)
    let next = STATUS[s.status] ?? m.status
    // 1Click can still say "pending deposit" just after the wallet paid it: never move back.
    if (next === 'awaiting_deposit' && m.status !== 'awaiting_deposit') next = m.status
    // To Stellar, the paymaster received it and still has to forward it to the wallet.
    if (next === 'success' && m.to_network === 'stellar') next = 'forwarding'
    // From Starknet, a refund goes straight back to the wallet's Starknet account.
    if (next === 'refunding' && m.from_network === 'starknet') next = 'refunded'
    const destTx = s.swapDetails?.destinationChainTxHashes?.[0]?.hash ?? null
    if (next === m.status && !destTx) return m
    const out = s.swapDetails?.amountOut ? decimal(s.swapDetails.amountOut, DECIMALS[m.to_network as MoveNetwork]) : null
    const { rows } = await ctx.db.query(
      `update wallet_moves set status = $2, dest_tx = coalesce($3, dest_tx), amount_out = coalesce($4, amount_out), refund_amount = coalesce($5, refund_amount), error = coalesce($6, error), updated_at = now()
       where id = $1 and status not in ('success', 'refunded', 'failed', 'expired', 'forwarding', 'refunding') returning *`,
      [m.id, next, destTx, out, s.swapDetails?.refundedAmount ?? null, s.status === 'FAILED' || s.status === 'REFUNDED' ? (s.swapDetails?.refundReason ?? null) : null],
    )
    m = rows[0] ?? m
  }
  if (m.status === 'forwarding') return forward(ctx, m)
  if (m.status === 'refunding') return payBack(ctx, m)
  return m
}

/** The paymaster pays what arrived on to the wallet's Stellar account, once. */
async function forward(ctx: Ctx, m: Record<string, any>) {
  const n = stellarNet(ctx)!
  const { rows, signed } = await tx(ctx.db, async (c) => {
    const r = await c.query(`update wallet_moves set forward_tx = 'sending', updated_at = now() where id = $1 and status = 'forwarding' and forward_tx is null returning *`, [m.id])
    return { rows: r.rows, signed: r.rows[0] ? await track(ctx, `move-forward:${m.id}`, c) : undefined }
  })
  if (!rows[0]) return m
  try {
    const sent = await paymasterTransfer(n, tokens(n).USDC.contract, m.wallet, units(m.amount_out, 7), signed)
    return (await ctx.db.query(`update wallet_moves set status = 'success', forward_tx = $2, updated_at = now() where id = $1 returning *`, [m.id, sent.hash])).rows[0]
  } catch (e) {
    // Leave it claimed: healTick asks the chain what happened, then finishes or retries it.
    ctx.log.error({ move: m.id, err: (e as Error).message }, 'forwarding a move failed')
    return (await ctx.db.query(`update wallet_moves set error = $2, updated_at = now() where id = $1 returning *`, [m.id, `forwarding failed: ${(e as Error).message.slice(0, 200)}`])).rows[0]
  }
}

/** A refund to Klyro's refund account (a move to Starknet): pay it back to the wallet, once. */
async function payBack(ctx: Ctx, m: Record<string, any>) {
  const n = stellarNet(ctx)!
  if (!m.refund_amount) return m
  const { rows, signed } = await tx(ctx.db, async (c) => {
    const r = await c.query(`update wallet_moves set refund_tx = 'sending', updated_at = now() where id = $1 and status = 'refunding' and refund_tx is null returning *`, [m.id])
    return { rows: r.rows, signed: r.rows[0] ? await track(ctx, `move-refund:${m.id}`, c) : undefined }
  })
  if (!rows[0]) return m
  try {
    const sent = await refundToWallet(ctx, n, tokens(n).USDC.contract, m.wallet, BigInt(m.refund_amount), signed)
    return (await ctx.db.query(`update wallet_moves set status = 'refunded', refund_tx = $2, updated_at = now() where id = $1 returning *`, [m.id, sent.hash])).rows[0]
  } catch (e) {
    return (await ctx.db.query(`update wallet_moves set error = $2, updated_at = now() where id = $1 returning *`, [m.id, `refund to the wallet failed: ${(e as Error).message.slice(0, 200)}`])).rows[0]
  }
}

/** Follows open moves (worker). */
export async function moveTick(ctx: Ctx) {
  if (moveOff(ctx)) return
  const { rows } = await ctx.db.query(
    `select * from wallet_moves where status in ('deposited', 'processing', 'incomplete') or (status = 'forwarding' and forward_tx is null) or (status = 'refunding' and refund_tx is null) or (status = 'awaiting_deposit' and deadline < now()) order by updated_at limit 20`,
  )
  for (const m of rows) await refreshMove(ctx, m).catch((e) => ctx.log.warn({ move: m.id, err: (e as Error).message }, 'move refresh failed'))
}
