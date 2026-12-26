/**
 * The end of a one-approval swap: USDC on Stellar into an EVM network's own coin (MON, ETH and so on).
 *
 * The person pays Klyro once. Circle mints the USDC to Klyro's relayer on that network (transfers.ts), and from there:
 *
 *   swapping     the relayer swaps exactly that USDC through KyberSwap, which pays the coin straight to the person's address:
 *                at least what they agreed to, or it reverts. A price that has dropped is tried again for a few minutes.
 *   returning    it can't be done: the USDC is burned back to Stellar.
 *   coming_back  Circle is confirming that; then it is minted to Klyro there.
 *   refunding    everything they paid, the fee included, is on its way to the account that paid.
 *
 * Ends as `swapped` or `returned`. Each EVM transaction is signed and saved before it is sent, and a second is only made
 * once the first certainly failed, so no USDC is ever swapped or sent back twice. The relayer's USDC belongs to several people
 * at once: each step spends only what its own transfer minted.
 */
import { KYBER_ROUTER } from '@klyro/sdk/verify/evm'
import { formatUnits, type Hex } from 'viem'
import type { Ctx } from '../../configuration/context'
import { EVM_CCTP, type EvmChain, type EvmWallet, type Pending } from '../../gateway/base'
import { kyberCallFor, kyberQuote } from '../../gateway/kyber'
import { fromUnits, toUnits } from '../stellar/actions'
import { refundToWallet } from '../stellar/deposits'
import { event } from '../stellar/events'
import { stellarNet, type StellarDeployment } from '../stellar/net'
import { fate, track } from '../stellar/payouts'
import { tellLanded } from '../stellar/push'
import { DOMAIN, STELLAR_CCTP, attestation, burnToStellarArgs, contractBytes32, forwarderHook, mintAndForward } from './cctp'

type Row = Record<string, any>
/** How long a swap is tried before the USDC goes back, in minutes. */
const TRY_FOR_MIN = 4

const nameOf = (o: Row) => EVM_CCTP[o.to_chain as EvmChain]?.name ?? o.to_chain

/** A coin amount in its smallest unit, as people read it: six significant digits are plenty. */
export const coin = (units: string | bigint) => {
  const s = formatUnits(BigInt(units), 18)
  const at = s.search(/[1-9]/)
  const dot = s.indexOf('.')
  if (at < 0 || dot < 0) return s
  return s.slice(0, Math.max(dot + 1, at < dot ? dot + 5 : at + 6)).replace(/\.?0+$/, '')
}

/** The USDC is with the relayer: the swap can start. Null when it already has. */
export async function readyToSwap(ctx: Ctx, id: string, mintTx: string, mintedUnits: string): Promise<Row | null> {
  const { rows } = await ctx.db.query(
    `update cctp_transfers set status = 'attested', mint_tx = $2, minted_units = $3, swap_state = 'swapping', swap_until = now() + make_interval(mins => $4), attempts = 0, error = null, updated_at = now()
      where id = $1 and swap_to is not null and swap_state is null returning *`,
    [id, mintTx, mintedUnits, TRY_FOR_MIN],
  )
  return rows[0] ?? null
}

/** Takes a minted swap as far as it goes now. Anything unfinished is picked up by the next pass. */
export async function advanceSwap(ctx: Ctx, n: StellarDeployment, w: EvmWallet, row: Row) {
  let o: Row | null = row
  try {
    for (let i = 0; o && i < 6; i++) {
      const next: Row | null = o.swap_state === 'swapping' ? await swapIt(ctx, w, o) : o.swap_state === 'returning' ? await sendBack(ctx, n, w, o) : o.swap_state === 'coming_back' ? await bringHome(ctx, n, o) : null
      o = next
    }
  } catch (e) {
    const id = row.id as string
    ctx.log.warn({ transfer: id, state: o?.swap_state, err: (e as Error).message }, 'cctp swap step failed; it is tried again')
    await ctx.db.query('update cctp_transfers set attempts = attempts + 1, error = $2, updated_at = now() where id = $1', [id, 'A step did not go through. Klyro is trying again.'])
  }
}

/** Changes a transfer only if it is still where we read it; null when something else moved it. */
async function move(ctx: Ctx, o: Row, set: string, args: unknown[] = []): Promise<Row | null> {
  const { rows } = await ctx.db.query(`update cctp_transfers set ${set}, updated_at = now() where id = $1 and swap_state = $2 and evm_pending->>'hash' is not distinct from $3 returning *`, [o.id, o.swap_state, o.evm_pending?.hash ?? null, ...args])
  return rows[0] ?? null
}

/** Saves the relayer's signed transaction before it goes out. Refused if another is already saved, so two can never be sent. */
const saveFor = (ctx: Ctx, o: Row) => async (p: Pending) => {
  const { rowCount } = await ctx.db.query('update cctp_transfers set evm_pending = $3, updated_at = now() where id = $1 and swap_state = $2 and evm_pending is null', [o.id, o.swap_state, JSON.stringify(p)])
  if (!rowCount) throw new Error('Another transaction is already in flight for this transfer.')
}
const again = async (ctx: Ctx, id: string): Promise<Row | null> => (await ctx.db.query('select * from cctp_transfers where id = $1', [id])).rows[0] ?? null

async function swapIt(ctx: Ctx, w: EvmWallet, o: Row): Promise<Row | null> {
  if (o.evm_pending) {
    const f = await w.fateOf(o.evm_pending as Pending)
    if (f.state === 'unknown') return null
    if (f.state === 'dead') return move(ctx, o, 'evm_pending = null')
    const done = await move(ctx, o, `status = 'completed', swap_state = 'swapped', swap_tx = $4, swap_out = $5, evm_pending = null, error = null`, [o.evm_pending.hash, f.paidOut?.toString() ?? null])
    if (done) {
      const got = `${f.paidOut ? '' : 'At least '}${coin(f.paidOut ?? o.swap_min)} ${o.swap_asset}`
      void tellLanded(ctx, o.address, { id: o.id, title: `Your ${o.swap_asset} is on ${nameOf(o)}`, body: `${got} arrived for your ${o.amount} USDC.` })
      await event(ctx, { address: o.address, kind: 'cross_chain', title: `Swapped ${o.amount} USDC to ${got.replace(/^At/, 'at')} on ${nameOf(o)}`, detail: { transferId: o.id, recipient: o.swap_to, swapTx: done.swap_tx }, txHash: o.burn_tx, status: 'confirmed' })
    }
    return null
  }
  const units = BigInt(o.minted_units)
  const least = BigInt(o.swap_min)
  let why = 'The price is below the least you agreed to. Klyro is trying again.'
  if (Date.now() < new Date(o.swap_until).getTime())
    try {
      const chainId = w.contracts.chain.id
      const data = await kyberCallFor(ctx, chainId, await kyberQuote(ctx, chainId, units), units, { from: w.address, to: o.swap_to as Hex, least })
      if (data) {
        await w.allow(KYBER_ROUTER, units)
        await w.sendSaved({ to: KYBER_ROUTER, data }, saveFor(ctx, o))
        return again(ctx, o.id)
      }
    } catch (e) {
      ctx.log.warn({ transfer: o.id, err: (e as Error).message }, 'cctp swap not made this time')
      const now = await again(ctx, o.id)
      // It may have gone out: only its fate decides what happens next.
      if (now?.evm_pending) return now
      why = 'The swap did not go through. Klyro is trying again.'
    }
  else {
    ctx.log.warn({ transfer: o.id }, 'cctp swap given up: sending the USDC back')
    return move(ctx, o, `swap_state = 'returning', error = $4`, ['The swap could not be made at the price you agreed to. Your USDC is coming back.'])
  }
  await move(ctx, o, 'attempts = attempts + 1, error = $4', [why])
  return null
}

async function sendBack(ctx: Ctx, n: StellarDeployment, w: EvmWallet, o: Row): Promise<Row | null> {
  if (o.evm_pending) {
    const f = await w.fateOf(o.evm_pending as Pending)
    if (f.state === 'unknown') return null
    if (f.state === 'dead') return move(ctx, o, 'evm_pending = null')
    await move(ctx, o, `swap_state = 'coming_back', return_tx = $4, evm_pending = null`, [o.evm_pending.hash])
    return null // Circle needs a moment.
  }
  const units = BigInt(o.minted_units)
  await w.allow(w.contracts.tokenMessenger, units)
  await w.sendSaved(w.burnCall(burnToStellarArgs(n, units, n.paymaster.publicKey())), saveFor(ctx, o))
  return again(ctx, o.id)
}

async function bringHome(ctx: Ctx, n: StellarDeployment, o: Row): Promise<Row | null> {
  const key = `cctp-home:${o.id}`
  const sent = (await ctx.db.query('select hash, max_time from payouts where key = $1', [key])).rows[0]
  const f = sent?.hash ? await fate(ctx, n.name, sent) : 'dead'
  if (f === 'unknown') return null
  if (f === 'dead') {
    const a = await attestation(ctx, n.name, EVM_CCTP[o.to_chain as EvmChain].domain, o.return_tx)
    if (!a) return null
    const p = a.parsed
    const fwd = contractBytes32(STELLAR_CCTP[n.name].forwarder)
    if (p.destinationDomain !== DOMAIN.stellar || p.mintRecipient !== fwd || p.amount !== BigInt(o.minted_units) || p.hookData.toLowerCase() !== forwarderHook(n.paymaster.publicKey()).toLowerCase()) throw new Error(`attested message for ${o.return_tx} is not this transfer coming back`)
    await mintAndForward(n, a, await track(ctx, key))
  }
  await ctx.db.query('update payouts set done = true where key = $1', [key])
  await giveBack(ctx, n, o)
  return null
}

/** Pays back everything the person paid. Claimed first, so it goes out once; one cut off part way is finished by healTick. */
async function giveBack(ctx: Ctx, n: StellarDeployment, o: Row) {
  const onSigned = await track(ctx, `cctp-return:${o.id}`)
  if (!(await move(ctx, o, `swap_state = 'refunding'`))) return
  await payBack(ctx, n, o, onSigned)
}

async function payBack(ctx: Ctx, n: StellarDeployment, o: Row, onSigned: Awaited<ReturnType<typeof track>>) {
  const paidBy = (await ctx.db.query('select paid_by from payment_requests where id = $1', [o.request_id])).rows[0]?.paid_by ?? o.address
  const sent = await refundToWallet(ctx, n, n.usdcSac, paidBy, toUnits(o.amount) + toUnits(o.fee), onSigned)
  await returned(ctx, o, sent.hash)
}

async function returned(ctx: Ctx, o: Row, hash: string) {
  const total = fromUnits(toUnits(o.amount) + toUnits(o.fee))
  const { rowCount } = await ctx.db.query(
    `update cctp_transfers set status = 'refunded', swap_state = 'returned', refund_amount = $2, refund_tx = $3, error = 'The swap could not be made, so everything you paid came back.', updated_at = now() where id = $1 and swap_state = 'refunding'`,
    [o.id, total, hash],
  )
  await ctx.db.query('update payouts set done = true where key = $1', [`cctp-return:${o.id}`])
  if (!rowCount) return
  void tellLanded(ctx, o.address, { id: o.id, title: `${total} USDC came back`, body: `The swap to ${o.swap_asset} could not be made at the price you agreed to. You have everything you paid.` })
  await event(ctx, { address: o.address, kind: 'cross_chain', title: `Swap to ${o.swap_asset} could not be made; ${total} USDC came back`, detail: { transferId: o.id }, txHash: hash, status: 'failed' })
}

/** healTick, for a pay-back whose outcome was not known: it went out, or it never did and is made again. */
export async function settleReturn(ctx: Ctx, id: string, f: 'sent' | 'dead', hash: string) {
  const n = stellarNet(ctx)
  const o = (await ctx.db.query(`select * from cctp_transfers where id = $1 and swap_state = 'refunding' and refund_tx is null`, [id])).rows[0]
  if (!n || !o) return
  if (f === 'sent') return returned(ctx, o, hash)
  await payBack(ctx, n, o, await track(ctx, `cctp-return:${id}`))
}
