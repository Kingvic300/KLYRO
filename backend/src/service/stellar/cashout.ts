/**
 * Cashing out USDC from a Klyro account on Stellar to a Nigerian bank account, through Paycrest
 * (settled on Base) and Circle CCTP.
 *
 *   1. POST /accounts/:address/cashout: Klyro checks the bank account with Paycrest and quotes
 *      the naira at Paycrest's rate. Nothing reaches Paycrest yet.
 *   2. The user pays Klyro the amount and fee (a payment request): review, passkey, Klyro's rules.
 *   3. Paid (fundCashout): the paymaster burns the USDC on Stellar towards Klyro's Base wallet.
 *      If the burn fails, the user gets everything back at once.
 *   4. The worker follows it: once Circle attests, the Base wallet receives the USDC, opens the
 *      Paycrest order (priced in naira, so the bank gets exactly the quote) and sends Paycrest the
 *      USDC it asks for. Paycrest pays the bank.
 *   5. A failure after the burn (Paycrest refuses, the rate moved past what was paid, Paycrest
 *      refunds) sends the USDC back from Base to the account over CCTP.
 *
 * Connect apps' payouts (openPayout) work the same way, funded by a deposit with the order's memo.
 * Paycrest is mainnet only and every order moves real money. The browser never talks to Paycrest.
 */
import { z } from 'zod'
import type { Hex } from 'viem'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { baseWallet, notSent } from '../../gateway/base'
import { paycrestAccountName, paycrestBanks, paycrestOff, paycrestOfframp, paycrestOrder, paycrestRate, paycrestSignatureOk } from '../../gateway/paycrest'
import { burnFromStellar, completeToBase, completeToStellar, sendToStellar, toCctp, toStellar } from '../cctp/cctp'
import { paymasterTransfer } from './core'
import { fromUnits, toUnits } from './actions'
import { stellarNet, tokens, type StellarDeployment } from './net'
import { event } from './events'

type Status = 'awaiting_deposit' | 'deposited' | 'processing' | 'success' | 'refund_due' | 'refunding' | 'refunded' | 'failed' | 'expired'
const FINAL = new Set<Status>(['success', 'refunded', 'failed', 'expired'])
export const HORIZON = { mainnet: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' } as const

/** Null when cash-out is available, else why not. */
export function cashoutOff(ctx: Ctx): string | null {
  const n = stellarNet(ctx)
  if (!n) return 'Stellar is not enabled on this deployment.'
  const off = paycrestOff(ctx)
  if (off) return off.replace('Naira payments are', 'Cash-out to a bank is')
  if (!baseWallet(ctx)) return 'Cash-out to a bank is not enabled on this deployment.'
  // Paycrest has no test network: on Stellar testnet only the CCTP leg could run.
  if (n.name !== 'mainnet') return 'Cash-out runs on Stellar mainnet only: Paycrest has no test network.'
  return null
}

/** A decimal string with at most `dp` places (trailing zeros dropped). */
export const dec = (n: unknown, dp: number) => {
  const v = typeof n === 'string' ? Number(n) : n
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw unavailable('The naira payment provider gave an unusable amount.', 'cashout_unavailable')
  return v.toFixed(dp).replace(/\.?0+$/, '') || '0'
}

/** USDC as a 6-decimal CCTP amount (Base units) from a decimal string, rounded down. */
const baseUnits = (usdc: string) => toCctp(toUnits(usdc))
/** CCTP / Base units as a decimal USDC string. */
const fromBase = (units: bigint) => fromUnits(toStellar(units))

export const banks = (ctx: Ctx) => paycrestBanks(ctx)
/** Supported banks (from Paycrest), cached for a day. */
export const nairaBanks = banks

/** The name the bank holds for an account, or a 'bank_not_found' error. */
export async function verifyBank(ctx: Ctx, bankCode: string, accountNumber: string) {
  const name = await paycrestAccountName(ctx, bankCode, accountNumber).catch((e: ApiError) => {
    if (e.status === 422) throw bad('The bank did not recognise that account.', 'bank_not_found')
    throw e
  })
  if (!name) throw bad('The bank confirmed that account but gave no name for it. Use another account.', 'bank_not_found')
  return name
}

export function publicOrder(o: Record<string, any>) {
  return {
    id: o.id,
    amountNgn: o.amount_ngn,
    amountUsdc: o.amount_usdc,
    rate: o.rate,
    bank: { name: o.bank_name, code: o.bank_code, accountLast4: o.account_last4, accountName: o.account_name },
    // Users and apps pay Klyro, never Paycrest directly: Klyro forwards the deposit and keeps its fee.
    klyroFeeUsdc: o.fee_usdc ?? null,
    status: o.status as Status,
    depositTx: o.deposit_tx && o.deposit_tx !== 'sending' ? o.deposit_tx : null,
    paidNgn: o.paid_ngn,
    refund: o.refund_amount ? { amount: o.refund_amount, tx: o.refund_tx && o.refund_tx !== 'sending' ? o.refund_tx : null } : null,
    error: o.error,
    deadline: o.deadline,
    createdAt: o.created_at,
  }
}

/** Reads the order's progress and moves it on. Returns the row. */
export async function refresh(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  const before = o.status
  const after = await advance(ctx, o)
  if (after.app_id && after.status !== before) await notifyApp(ctx, after).catch((e) => ctx.log.warn({ order: after.id, err: (e as Error).message }, 'app webhook enqueue failed'))
  if (after.status !== before) await notifyVia(ctx, after)
  return after
}

/** A user's cash-out opened from an app's cashOut(), as that app may see it: no account name or number. */
export function viaAppCashout(o: Record<string, any>) {
  return { id: o.id as string, status: o.status as Status, amountNgn: o.amount_ngn, amountUsdc: o.amount_usdc, bank: { name: o.bank_name, accountLast4: o.account_last4 }, paidNgn: o.paid_ngn ?? null, refunded: !!o.refund_tx && o.refund_tx !== 'sending', error: o.error ?? null, createdAt: o.created_at, updatedAt: o.updated_at }
}

/** Tells the app that opened this user's cash-out (cashOut()) about its new status: cashout.<status>. */
export async function notifyVia(ctx: Ctx, o: Record<string, any>) {
  if (!o?.via_app_id) return
  try {
    const { rows } = await ctx.db.query('select webhook_url, webhook_secret from dev_apps where id = $1 and revoked_at is null', [o.via_app_id])
    if (!rows[0]?.webhook_url) return
    const { enqueueWebhook } = await import('./webhooks')
    await enqueueWebhook(ctx, rows[0].webhook_url, rows[0].webhook_secret, `cashout.${o.status}`, viaAppCashout(o))
  } catch (e) {
    ctx.log.warn({ order: o.id, err: (e as Error).message }, 'cashout webhook enqueue failed')
  }
}

/** Tells a Connect app its payout changed (signed webhook, retried by the webhook worker). */
async function notifyApp(ctx: Ctx, o: Record<string, any>) {
  const { rows } = await ctx.db.query('select webhook_url, webhook_secret from dev_apps where id = $1 and revoked_at is null', [o.app_id])
  if (!rows[0]?.webhook_url) return
  const { enqueueWebhook } = await import('./webhooks')
  await enqueueWebhook(ctx, rows[0].webhook_url, rows[0].webhook_secret, `naira.payout.${o.status}`, appPayout(o))
}

/** A payout as a Connect app sees it. */
export function appPayout(o: Record<string, any>) {
  return { ...publicOrder(o), customerRef: o.app_customer_ref ?? null, refundTo: o.address, metadata: o.metadata ?? null }
}

const set = async (ctx: Ctx, id: string, cols: Record<string, unknown>, where = '') => {
  const keys = Object.keys(cols)
  const { rows } = await ctx.db.query(`update cashout_orders set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 ${where} returning *`, [id, ...keys.map((k) => cols[k])])
  return rows[0] as Record<string, any> | undefined
}

/** Something failed after the USDC left Stellar: send what is on Base back to the account. */
const giveBack = (ctx: Ctx, o: Record<string, any>, why: string, units?: bigint) =>
  set(ctx, o.id, { status: 'refunding', error: why, refund_amount: fromBase(units ?? baseUnits(o.base_received_usdc ?? '0')) }, `and status in ('deposited', 'processing', 'refund_due')`).then((r) => r ?? o)

async function advance(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  if (FINAL.has(o.status)) return o
  const n = stellarNet(ctx)
  const w = baseWallet(ctx)
  if (!n || !w) return o

  if (o.status === 'awaiting_deposit') {
    if (!o.deposit_tx && new Date(o.deadline).getTime() < Date.now()) {
      // A quote nobody paid: close it and its payment request.
      const { rows } = await ctx.db.query(
        `update cashout_orders c set status = 'expired', updated_at = now() where c.id = $1 and c.status = 'awaiting_deposit' and c.deposit_tx is null
           and not exists (select 1 from payment_requests p where p.id = c.request_id and p.status in ('paid', 'pending')) returning *`,
        [o.id],
      )
      if (rows[0]?.request_id) await ctx.db.query(`update payment_requests set status = 'expired' where id = $1 and status = 'open'`, [rows[0].request_id])
      return rows[0] ?? o
    }
    return o
  }

  // 1. The burn on Stellar reaches Klyro's Base wallet.
  if (o.status === 'deposited' && o.bridge_tx && !o.base_mint_tx) {
    const claimed = await set(ctx, o.id, { base_mint_tx: 'sending' }, `and base_mint_tx is null`)
    if (!claimed) return o
    try {
      const got = await completeToBase(ctx, w, n, o.bridge_tx)
      if (!got) return (await set(ctx, o.id, { base_mint_tx: null })) ?? o
      o = (await set(ctx, o.id, { base_mint_tx: got.hash, base_received_usdc: fromBase(got.cctpUnits), error: null })) ?? o
    } catch (e) {
      ctx.log.error({ order: o.id, err: (e as Error).message }, 'receiving a cash-out on Base failed')
      return (await set(ctx, o.id, { base_mint_tx: null, error: `receiving on Base: ${(e as Error).message.slice(0, 200)}` })) ?? o
    }
  }

  // 2. Open the Paycrest order and pay it from Base.
  if (o.status === 'deposited' && o.base_mint_tx && o.base_mint_tx !== 'sending' && !o.paycrest_order_id) {
    const claimed = await set(ctx, o.id, { paycrest_order_id: `creating:${o.id}` }, `and paycrest_order_id is null`)
    if (!claimed) return o
    const accountNumber = await ctx.redis.get(ACCT(o.id))
    if (!accountNumber) return giveBack(ctx, { ...o, paycrest_order_id: null }, 'The bank details for this cash-out expired before it reached the bank. Refunded.')
    let p
    try {
      p = await paycrestOfframp(ctx, { amountNgn: dec(o.amount_ngn, 2), reference: o.id, refundAddress: w.address, bank: { institution: o.bank_code, accountNumber, accountName: o.account_name }, memo: `Klyro ${o.id}` })
    } catch (e) {
      return giveBack(ctx, o, `${e instanceof ApiError ? e.message : 'The payout provider could not take this cash-out.'} Refunded.`)
    }
    const pa = p.providerAccount
    const need = pa?.amountToTransfer ? baseUnits(dec(pa.amountToTransfer, 6)) : 0n
    if (!p.id || !pa?.receiveAddress || !/^0x[0-9a-fA-F]{40}$/.test(pa.receiveAddress) || (pa.network && pa.network !== 'base') || need <= 0n) {
      return giveBack(ctx, { ...o, paycrest_order_id: p.id ?? null }, 'The payout provider answered with a deposit Klyro cannot pay safely. Refunded.')
    }
    o = (await set(ctx, o.id, { paycrest_order_id: p.id, paycrest_status: p.status, rate: dec(p.rate, 2) })) ?? o
    const have = baseUnits(o.base_received_usdc ?? '0')
    // More than reached Base: the rate moved against the user by more than Klyro's fee covers.
    if (need > have) return giveBack(ctx, o, 'The naira rate moved before your cash-out reached the bank. Refunded.')
    const sendClaim = await set(ctx, o.id, { base_send_tx: 'sending' }, `and base_send_tx is null`)
    if (!sendClaim) return o
    try {
      const hash = await w.transferUsdc(pa.receiveAddress as Hex, need)
      await ctx.redis.del(ACCT(o.id)).catch(() => {})
      return (await set(ctx, o.id, { base_send_tx: hash, status: 'processing', amount_usdc: fromBase(need), error: null })) ?? o
    } catch (e) {
      if (notSent(e)) {
        ctx.log.warn({ order: o.id, err: (e as Error).message }, 'paying Paycrest from Base not sent; retrying')
        return (await set(ctx, o.id, { base_send_tx: null, error: `paying Paycrest from Base will retry: ${(e as Error).message.slice(0, 200)}` })) ?? o
      }
      // Unknown whether it went out: a person checks before anything is sent again.
      ctx.log.error({ order: o.id, err: (e as Error).message }, 'paying Paycrest from Base failed; needs a manual check')
      return (await set(ctx, o.id, { error: `paying Paycrest from Base failed: ${(e as Error).message.slice(0, 200)}` })) ?? o
    }
  }

  // 3. Paycrest pays the bank, or refunds to the Base wallet.
  if (o.status === 'processing' && o.paycrest_order_id) {
    const p = await paycrestOrder(ctx, o.paycrest_order_id)
    if (p.status !== o.paycrest_status) o = (await set(ctx, o.id, { paycrest_status: p.status })) ?? o
    if (p.status === 'settled' || p.status === 'validated') return (await set(ctx, o.id, { status: 'success', paid_ngn: o.amount_ngn, error: null }, `and status = 'processing'`)) ?? o
    // Paycrest returns amount + sender fee; the network fee it spent is gone. Klyro's fee goes back too.
    if (p.status === 'refunded') {
      const returned = p.amountReturned && Number(p.amountReturned) > 0 ? baseUnits(dec(p.amountReturned, 6)) : baseUnits(o.amount_usdc)
      const keep = baseUnits(o.base_received_usdc ?? '0') - baseUnits(o.amount_usdc)
      return giveBack(ctx, o, 'The bank payout failed. Refunded.', returned + (keep > 0n ? keep : 0n))
    }
    if (p.status === 'refunding') return (await set(ctx, o.id, { status: 'refund_due' }, `and status = 'processing'`)) ?? o
  }
  if (o.status === 'refund_due' && o.paycrest_order_id) {
    const p = await paycrestOrder(ctx, o.paycrest_order_id)
    if (p.status === 'refunded') {
      const returned = p.amountReturned && Number(p.amountReturned) > 0 ? baseUnits(dec(p.amountReturned, 6)) : baseUnits(o.amount_usdc)
      const keep = baseUnits(o.base_received_usdc ?? '0') - baseUnits(o.amount_usdc)
      return giveBack(ctx, o, 'The bank payout failed. Refunded.', returned + (keep > 0n ? keep : 0n))
    }
    if (p.status === 'settled' || p.status === 'validated') return (await set(ctx, o.id, { status: 'success', paid_ngn: o.amount_ngn }, `and status = 'refund_due'`)) ?? o
  }

  // 4. A refund on Base goes back to the account over CCTP.
  if (o.status === 'refunding') return payBack(ctx, n, o)
  return o
}

/** Sends a refund from Base back to the account (CCTP), then mints it on Stellar. Each step is claimed once. */
async function payBack(ctx: Ctx, n: StellarDeployment, o: Record<string, any>) {
  const w = baseWallet(ctx)!
  if (!o.refund_bridge_tx) {
    const units = baseUnits(o.refund_amount ?? '0')
    if (units <= 0n) return (await set(ctx, o.id, { status: 'failed', error: `${o.error ?? ''} Nothing reached Base to refund.`.trim() })) ?? o
    const claimed = await set(ctx, o.id, { refund_bridge_tx: 'sending' }, `and refund_bridge_tx is null`)
    if (!claimed) return o
    try {
      const hash = await sendToStellar(w, n, units, o.address)
      return (await set(ctx, o.id, { refund_bridge_tx: hash })) ?? o
    } catch (e) {
      // Never sent (the simulation reverted): release the claim so the next tick tries again.
      if (notSent(e)) {
        ctx.log.warn({ order: o.id, err: (e as Error).message }, 'cash-out refund burn on Base not sent; retrying')
        return (await set(ctx, o.id, { refund_bridge_tx: null })) ?? o
      }
      ctx.log.error({ order: o.id, err: (e as Error).message }, 'cash-out refund burn on Base failed; needs a manual check')
      return (await set(ctx, o.id, { error: `refund from Base failed: ${(e as Error).message.slice(0, 200)}` })) ?? o
    }
  }
  if (o.refund_bridge_tx === 'sending' || (o.refund_tx && o.refund_tx !== 'sending')) return o
  const claimed = await set(ctx, o.id, { refund_tx: 'sending' }, `and refund_tx is null`)
  if (!claimed) return o
  try {
    const done = await completeToStellar(ctx, n, o.refund_bridge_tx)
    if (!done) return (await set(ctx, o.id, { refund_tx: null })) ?? o
    return (await set(ctx, o.id, { status: 'refunded', refund_tx: done.hash, refund_amount: fromUnits(done.stellarUnits) })) ?? o
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'cash-out refund mint on Stellar failed; needs a manual check')
    return (await set(ctx, o.id, { error: `refund mint on Stellar failed: ${(e as Error).message.slice(0, 200)}` })) ?? o
  }
}

/**
 * Starts a paid cash-out (the user paid Klyro's payment request): the paymaster burns the USDC on
 * Stellar towards Klyro's Base wallet. If the burn fails, the user gets everything back. Returns
 * null when the request is not a cash-out.
 */
export async function fundCashout(ctx: Ctx, requestId: string, payer: string) {
  const n = stellarNet(ctx)
  const w = baseWallet(ctx)
  if (!n || !w) return null
  // Claim it so it is funded once.
  const { rows } = await ctx.db.query(`update cashout_orders set deposit_tx = 'sending', updated_at = now() where request_id = $1 and status = 'awaiting_deposit' and deposit_tx is null returning *`, [requestId])
  const o = rows[0]
  if (!o) {
    // Paid after the quote lapsed: nothing was sent on, so the USDC goes straight back.
    const late = await refundLapsed(ctx, requestId)
    return late ? { status: 'failed' as const, order: late } : null
  }
  const total = toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)
  // CCTP carries 6 decimals: the 7th stays with the paymaster.
  const burn = total - (total % 10n)
  try {
    const sent = await burnFromStellar(n, burn, w.address)
    const up = await set(ctx, o.id, { status: 'deposited', deposit_tx: sent.hash, bridge_tx: sent.hash })
    await notifyVia(ctx, up!)
    return { status: 'deposited' as const, order: up! }
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'burning the cash-out on Stellar failed; paying the user back')
    const back = await paymasterTransfer(n, tokens(n).USDC.contract, payer, total).catch(() => null)
    const up = await set(ctx, o.id, {
      status: back ? 'refunded' : 'failed',
      deposit_tx: null,
      refund_amount: fromUnits(total),
      refund_tx: back?.hash ?? null,
      error: back ? 'Could not send your cash-out on. Refunded.' : `sending on failed and the refund failed too: ${(e as Error).message.slice(0, 150)}`,
    })
    await notifyVia(ctx, up!)
    return { status: 'failed' as const, order: up! }
  }
}

/**
 * A Connect app's payout deposit reached the deposit account (worker, from depositTick). The app must
 * send the amount plus Klyro's fee; the deposit account burns it towards Base and pays back any extra.
 * Too little, or an order that is no longer waiting, is sent back in full.
 */
export async function fundAppPayout(ctx: Ctx, kp: import('@stellar/stellar-sdk').Keypair, o: Record<string, any>, received: string, txHash: string) {
  const n = stellarNet(ctx)!
  const w = baseWallet(ctx)
  const from = { ...n, paymaster: kp }
  const need = toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)
  const got = toUnits(received)
  const claim = await ctx.db.query(`update cashout_orders set deposit_tx = 'sending', updated_at = now() where id = $1 and status = 'awaiting_deposit' and deposit_tx is null returning *`, [o.id])
  if (!claim.rowCount || got < need || !w) {
    const back = await paymasterTransfer(from, tokens(n).USDC.contract, o.address, got)
    if (claim.rowCount) {
      const up = await set(ctx, o.id, { status: 'failed', deposit_tx: null, error: !w ? 'Payouts are paused. Sent back.' : `Paid ${received} USDC but ${fromUnits(need)} was due; sent back.` })
      await notifyApp(ctx, up!).catch(() => {})
    }
    return { forwarded: false, tx: back.hash, note: got < need ? 'underpaid; sent back' : 'order no longer waiting; sent back' }
  }
  const burn = need - (need % 10n)
  const sent = await burnFromStellar(from, burn, w.address)
  const up = await set(ctx, o.id, { status: 'deposited', deposit_tx: txHash, bridge_tx: sent.hash })
  await notifyApp(ctx, up!).catch(() => {})
  if (got > need) await paymasterTransfer(from, tokens(n).USDC.contract, o.address, got - need).catch((e) => ctx.log.error({ order: o.id, err: (e as Error).message }, 'returning the overpayment failed'))
  return { forwarded: true, tx: sent.hash, note: got > need ? 'overpayment sent back' : null }
}

/**
 * A cash-out paid after its quote lapsed: nothing went on, so everything paid (amount and fee)
 * goes back to whoever paid. Claimed once (refund_tx = 'sending'), so it can never be paid back twice.
 */
async function refundLapsed(ctx: Ctx, requestId: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  const { rows } = await ctx.db.query(
    `update cashout_orders c set status = 'refunding', refund_tx = 'sending', updated_at = now()
       from payment_requests p
      where c.request_id = $1 and p.id = c.request_id and p.status = 'paid' and p.paid_by is not null
        and c.status in ('awaiting_deposit', 'expired', 'failed') and c.deposit_tx is null and c.refund_tx is null
      returning c.*, p.amount as paid_amount, p.paid_by`,
    [requestId],
  )
  const o = rows[0]
  if (!o) return null
  try {
    const sent = await paymasterTransfer(n, tokens(n).USDC.contract, o.paid_by, toUnits(o.paid_amount))
    const up = await set(ctx, o.id, { status: 'refunded', refund_amount: o.paid_amount, refund_tx: sent.hash, error: 'Paid after the cash-out timed out; refunded.' })
    await event(ctx, { address: o.paid_by, kind: 'cashout', title: `Cash-out timed out: ${o.paid_amount} USDC refunded`, detail: { orderId: o.id }, txHash: sent.hash, status: 'failed' })
    return up
  } catch (e) {
    // Unknown whether it went out: a person checks before anything is sent again.
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'refunding a lapsed cash-out failed; needs a manual check')
    return set(ctx, o.id, { status: 'failed', error: `lapsed cash-out refund failed: ${(e as Error).message.slice(0, 150)}` })
  }
}

/**
 * Paid but never sent on: pay them back. The payment itself normally burns or refunds at once;
 * this catches what it missed, 30 seconds after payment (a burn in progress holds
 * deposit_tx = 'sending', so it is never refunded too). `address` narrows it to one wallet.
 */
export async function refundStranded(ctx: Ctx, address?: string) {
  const lapsed = await ctx.db.query(
    `select c.request_id from cashout_orders c join payment_requests p on p.id = c.request_id
      where c.status in ('awaiting_deposit', 'expired', 'failed') and c.deposit_tx is null and c.refund_tx is null
        and p.status = 'paid' and p.paid_at < now() - interval '30 seconds' and ($1::text is null or c.address = $1) limit 20`,
    [address ?? null],
  )
  for (const r of lapsed.rows) await refundLapsed(ctx, r.request_id).catch((e) => ctx.log.warn({ request: r.request_id, err: (e as Error).message }, 'stranded cash-out refund failed'))
}

/** Logs an error, at most hourly, when the Base wallet is running out of ETH for gas. */
let gasCheckedAt = 0
async function checkGas(ctx: Ctx) {
  const w = baseWallet(ctx)
  if (!w || Date.now() - gasCheckedAt < 3600_000) return
  gasCheckedAt = Date.now()
  const wei = await w.ethBalance().catch(() => null)
  if (wei !== null && wei < ctx.cfg.BASE_MIN_ETH_WEI) ctx.log.error({ address: w.address, wei: String(wei) }, 'Base settlement wallet is low on ETH for gas: top it up')
}

/** Follows open orders (worker). */
export async function cashoutTick(ctx: Ctx) {
  if (cashoutOff(ctx)) return
  await checkGas(ctx)
  await refundStranded(ctx)
  const { rows } = await ctx.db.query(
    `select * from cashout_orders
      where status in ('deposited', 'processing', 'refund_due', 'refunding') or (status = 'awaiting_deposit' and deadline < now())
      order by updated_at limit 20`,
  )
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'cash-out refresh failed'))
}

/**
 * Paycrest's webhook, one URL for every Paycrest order (POST /v1/webhooks/paycrest):
 * X-Paycrest-Signature = hex HMAC-SHA256(API secret, raw body). The payload is never trusted: the
 * order is re-read from Paycrest. Orders are found by Paycrest's ID in each table that holds them.
 */
export async function paycrestWebhook(ctx: Ctx, raw: string, signature: string | undefined) {
  const secret = ctx.cfg.PAYCREST_API_SECRET
  if (!secret) throw unavailable('Webhooks are not configured.', 'not_configured')
  if (!paycrestSignatureOk(secret, raw, signature)) throw new ApiError(401, 'unauthorized', 'Bad webhook signature.')
  let ev: { event?: string; data?: { id?: string } }
  try {
    ev = JSON.parse(raw)
  } catch {
    throw bad('Webhook body must be JSON.')
  }
  const id = ev.data?.id
  if (!id) return { ok: true, matched: false }
  await ctx.db.query('insert into webhook_events (provider, event_id, order_ref) values ($1,$2,$3) on conflict do nothing', ['paycrest', `${id}:${ev.event ?? ''}`, id]).catch(() => {})
  const { rows } = await ctx.db.query('select * from cashout_orders where paycrest_order_id = $1', [id])
  if (rows[0]) {
    if (!cashoutOff(ctx)) await refresh(ctx, rows[0]).catch((e) => ctx.log.warn({ order: rows[0].id, err: (e as Error).message }, 'cash-out webhook refresh failed'))
    return { ok: true, matched: true }
  }
  // Naira purchases (imported here, not at the top: onramp.ts imports this module).
  const { onrampWebhook } = await import('./onramp')
  if (await onrampWebhook(ctx, id)) return { ok: true, matched: true }
  ctx.log.warn({ id, event: ev.event }, 'Paycrest webhook for an unknown order')
  return { ok: true, matched: false }
}

/** Where a quote keeps the full account number until it reaches Paycrest: never in the database. */
const ACCT = (id: string) => `cashout:acct:${id}`
const QUOTE_MINUTES = 30
/** How long the account number is kept: the quote, plus time for the USDC to reach Base. */
const ACCT_TTL = QUOTE_MINUTES * 60 + 6 * 3600

/**
 * A cash-out quote: the bank account is checked (the name comes from the bank) and the naira
 * priced at Paycrest's rate. Paycrest gets the order once the USDC has reached Base.
 */
export async function quotePayout(ctx: Ctx, p: { bankCode: string; accountNumber: string; amountNgn: number; owner: string }) {
  const n = stellarNet(ctx)!
  const amountNgn = Math.round(p.amountNgn * 100) / 100
  const bank = (await banks(ctx)).find((b) => b.code === p.bankCode)
  if (!bank) throw bad('Klyro cannot pay out to that bank.')
  const accountName = await verifyBank(ctx, p.bankCode, p.accountNumber)
  const { rate } = await paycrestRate(ctx, 'sell', amountNgn / 1500)
  // USDC that buys the naira at this rate, rounded up to whole cents.
  const units = BigInt(Math.ceil((amountNgn / rate) * 100)) * 100_000n
  if (units <= 0n) throw bad('That amount is too small.')
  const id = `cso_${randomToken(8)}`
  const { rows } = await ctx.db.query(
    `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'', now() + make_interval(mins => $11)) returning *`,
    [id, p.owner, n.name, dec(amountNgn, 2), fromUnits(units), dec(rate, 2), p.bankCode, bank.name, p.accountNumber.slice(-4), accountName, QUOTE_MINUTES],
  )
  await ctx.redis.set(ACCT(id), p.accountNumber, 'EX', ACCT_TTL)
  return rows[0]
}

/**
 * A Connect app's payout: checks the account with the bank and quotes it. The app then deposits
 * amount + fee to Klyro's deposit account with the order's memo (see fundAppPayout).
 */
export async function openPayout(ctx: Ctx, p: { bankCode: string; accountNumber: string; amountNgn: number; owner: string; appId?: string; appCustomerRef?: string; metadata?: unknown; idempotencyKey?: string }) {
  const n = stellarNet(ctx)!
  const amountNgn = Math.round(p.amountNgn * 100) / 100
  const bank = (await banks(ctx)).find((b) => b.code === p.bankCode)
  if (!bank) throw bad('Klyro cannot pay out to that bank.')
  // The name on the account comes from the bank, never from the caller.
  const accountName = await verifyBank(ctx, p.bankCode, p.accountNumber)
  const { rate } = await paycrestRate(ctx, 'sell', amountNgn / 1500)
  const units = BigInt(Math.ceil((amountNgn / rate) * 100)) * 100_000n
  if (units <= 0n) throw bad('That amount is too small.')
  const id = `cso_${randomToken(8)}`
  const { rows } = await ctx.db.query(
    `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, app_id, app_customer_ref, metadata, idempotency_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'', now() + interval '30 minutes', $11, $12, $13, $14) returning *`,
    [id, p.owner, n.name, dec(amountNgn, 2), fromUnits(units), dec(rate, 2), p.bankCode, bank.name, p.accountNumber.slice(-4), accountName, p.appId ?? null, p.appCustomerRef ?? null, p.metadata === undefined ? null : JSON.stringify(p.metadata), p.idempotencyKey ?? null],
  )
  await ctx.redis.set(ACCT(id), p.accountNumber, 'EX', ACCT_TTL)
  return rows[0]
}

/**
 * Klyro's fee on a cash-out of `amount` USDC, as a decimal string; null when it rounds to nothing.
 * It covers Klyro's share and Paycrest's network fee on Base (NAIRA_CASHOUT_NETWORK_USDC).
 */
export function cashoutFee(ctx: Ctx, amount: string): string | null {
  const units = (toUnits(amount) * BigInt(ctx.cfg.STELLAR_CASHOUT_FEE_BPS)) / 10_000n + toUnits(ctx.cfg.NAIRA_CASHOUT_NETWORK_USDC)
  return units > 0n ? fromUnits(units) : null
}

/** Paycrest institution codes (GTBINGLA, OPAYNGPC) and 10-digit NUBAN account numbers. */
export const bankFields = { bankCode: z.string().regex(/^[A-Z0-9]{4,12}$/, 'Choose a bank from the list.'), accountNumber: z.string().regex(/^\d{10}$/, 'Account numbers are 10 digits.') }
