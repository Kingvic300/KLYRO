/**
 * Shared pieces of the Stellar wallet flow: the deployment check, contract error text, payment
 * request checks and settlement, and bookkeeping after a confirmed action. The HTTP routes are in
 * src/modules/stellar.
 */
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { bad, notFound, unavailable } from '../../exception/errors'
import { decodeB64 } from '../../utils/encoding'
import { classicAccountExists, server, uncompressed } from './core'
import { stellarNet, type StellarDeployment } from './net'
import { baseAccount, fromUnits, short, toUnits, type StellarAction } from './actions'
import { webhookRequest } from '../connect/amounts'
import { usdPrice } from '../../gateway/market'
import { fulfilBill } from './bills'
import { fulfilGnoBuy } from '../gno-desk.service'
import { CHAINS, fundBridge } from './bridge'
import { fundCctp } from '../cctp/transfers'
import { fundActivation } from './activations'
import { fundCashout } from './cashout'
import { fulfilUsername } from './usernames'
import { meter } from '../connect/connect'
import { event } from './events'
export { event }
import { enqueueWebhook } from './webhooks'
import { tellApp } from '../connect/notify'

export const PREP_TTL = 600
/** A sign-in lasts 30 days from the last use: the app lock (passkey or PIN) guards the device in between. */
export const TOKEN_TTL = 30 * 24 * 3600
export const pubKeyField = z.string().min(40).max(100)

export function net(ctx: Ctx): StellarDeployment {
  const n = stellarNet(ctx)
  if (!n) throw unavailable('Stellar is not enabled on this deployment.', 'not_configured')
  return n
}

const keyB64 = (k: string) => Buffer.from(uncompressed(decodeB64(k))).toString('base64')

/** Contract errors by code, in words. */
const CONTRACT_ERRORS: Record<number, string> = {
  1: 'That key is not a signer on this account.',
  8: 'The app session has expired.',
  9: 'The app session was voided by a recovery.',
  10: 'App sessions can only send their one token.',
  11: 'Over the app session\'s spending limit.',
  12: 'The app session may only pay its one recipient.',
  13: 'Over the per-transfer limit.',
  14: 'Over the daily limit.',
  17: 'You cannot remove your last passkey.',
  18: 'An account can have at most 5 passkeys.',
  19: 'That passkey is already on the account.',
  27: 'Approvals are refused for tokens with a limit.',
  28: 'The account is locked.',
  29: 'The recipient is not on your allowlist.',
  30: 'The allowlist is full (50 addresses).',
  31: 'Unlimited approvals are refused.',
  32: 'That batch is not allowed.',
}
export function explainChainError(msg: string) {
  // Token contracts number their errors like ours do (their #10 is "balance too low"), so read the words first.
  if (/balance is not sufficient|resulting balance is not within/i.test(msg)) return 'There is not enough balance for this, counting the fees. Try a smaller amount.'
  const m = /Error\(Contract, #(\d+)\)/.exec(msg)
  if (m && CONTRACT_ERRORS[Number(m[1])]) return CONTRACT_ERRORS[Number(m[1])]
  if (/Auth, InvalidAction/.test(msg)) return 'The account refused this: it breaks one of its rules (limit, allowlist or lock), or the signature did not match.'
  if (/Account not found|#13|trustline/i.test(msg)) return 'The recipient cannot receive this asset (no account or no trustline).'
  if (/#10\b|balance/i.test(msg)) return 'Not enough balance.'
  return 'The network refused this transaction.'
}

export async function accountExists(n: StellarDeployment, a: string): Promise<boolean> {
  const s = server(n)
  try {
    if (!a.startsWith('C')) return await classicAccountExists(n, baseAccount(a))
    await s.getContractInstance(a)
    return true
  } catch {
    return false
  }
}

/**
 * Transactions Klyro paid the fee for today (UTC). Only `feeMode: 'sponsored'` counts: account
 * creation, cash-outs, bridges, deposits and anything the user paid for never use a free one.
 */
export async function sponsoredToday(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query(
    `select count(*)::int as n from stellar_events where address = $1 and tx_hash is not null and kind <> 'account' and coalesce(detail->>'feeMode', 'sponsored') = 'sponsored' and at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
    [address],
  )
  return rows[0].n as number
}

/** Settings changes today whose fee Klyro paid (feeMode 'settings'). */
export async function settingsToday(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query(
    `select count(*)::int as n from stellar_events where address = $1 and tx_hash is not null and detail->>'feeMode' = 'settings' and at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
    [address],
  )
  return rows[0].n as number
}

/** Klyro's swap fee on `amount` units: STELLAR_SWAP_FEE_BPS of it, rounded up, at least one unit. */
export const swapFeeOn = (ctx: Ctx, amount: bigint) => (ctx.cfg.STELLAR_SWAP_FEE_BPS > 0 ? (amount * BigInt(ctx.cfg.STELLAR_SWAP_FEE_BPS) + 9_999n) / 10_000n : 0n)

/** The fee in USDC for a transaction with this resource fee: XLM cost at the DEX price, plus the inclusion fee, 50% margin, at least 0.001. */
export async function usdcFee(ctx: Ctx, resourceStroops: bigint) {
  const xlm = (await usdPrice(ctx, 'stellar')) ?? 0.5
  const usd = (Number(resourceStroops + 200_000n) / 1e7) * xlm * 1.5
  return Math.max(0.01, Math.ceil(usd * 1e4) / 1e4).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
}

/** USDC fees this wallet owes from before fees were taken on the spot, in 7-decimal units: its next payment settles them. */
export async function feesOwed(ctx: Ctx, address: string): Promise<bigint> {
  const { rows } = await ctx.db.query<{ u: string }>(`select (usdc * 10000000)::bigint::text as u from stellar_fees_owed where address = $1`, [address])
  return rows[0] ? BigInt(rows[0].u) : 0n
}

/** Adds (positive) or settles (negative) fees owed. Settling never goes below zero. */
export async function changeFeesOwed(ctx: Ctx, address: string, units: bigint) {
  if (units === 0n) return
  await ctx.db.query(
    `insert into stellar_fees_owed (address, usdc) values ($1, greatest($2::numeric / 10000000, 0))
     on conflict (address) do update set usdc = greatest(stellar_fees_owed.usdc + $2::numeric / 10000000, 0), updated_at = now()`,
    [address, units.toString()],
  )
}

export async function knownRecipients(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query<{ to: string }>(
    `select distinct jsonb_array_elements_text(detail->'counterparties') as to from stellar_events where address = $1 and kind = 'transfer' and status = 'confirmed'`,
    [address],
  )
  return new Set(rows.map((r) => r.to))
}

/** Bookkeeping after a confirmed action: device labels. */
export async function afterSuccess(ctx: Ctx, _n: StellarDeployment, address: string, a: StellarAction, _signer: Uint8Array) {
  if (a.type === 'add_passkey')
    await ctx.db.query(
      'insert into stellar_devices (address, public_key, credential_id, label) values ($1,$2,$3,$4) on conflict (address, public_key) do update set label = excluded.label, removed_at = null',
      [address, Buffer.from(uncompressed(decodeB64(a.publicKey))), a.credentialId ?? null, a.label],
    )
  if (a.type === 'remove_passkey') await ctx.db.query('update stellar_devices set removed_at = now() where address = $1 and public_key = $2', [address, Buffer.from(uncompressed(decodeB64(a.publicKey)))])
}

export async function checkRequest(ctx: Ctx, id: string, a: StellarAction) {
  const { rows } = await ctx.db.query('select * from payment_requests where id = $1', [id])
  const p = rows[0]
  if (!p) throw notFound('No such payment request.')
  if (p.status !== 'open' || (p.expires_at && p.expires_at < new Date())) throw bad(`This request is ${p.status === 'open' ? 'expired' : p.status}.`, 'request_closed')
  if (a.type !== 'transfer' || a.to !== p.to_address || a.asset !== p.asset || (p.amount && toUnits(a.amount) !== toUnits(p.amount))) throw bad('The payment does not match the request.', 'request_mismatch')
}

/**
 * Records a paid request and tells its app. `amount` is what was actually sent: a request may leave
 * the amount open. The webhook's `memo` is the request's own memo: payments from Klyro wallets are
 * Soroban transactions, which carry no on-chain memo.
 */
/** What Klyro did with a payment made to it (a cash-out, bridge or new account), for the success screen. */
export interface PaidOutcome {
  kind: 'cashout' | 'bridge' | 'activation' | 'cross_chain' | 'gnot'
  status: string
  ok: boolean
  error: string | null
}

export async function markPaid(ctx: Ctx, n: StellarDeployment, id: string, payer: string, hash: string, transfer: string | null = null, klyroFee: string | null = null): Promise<PaidOutcome | null> {
  let outcome: PaidOutcome | null = null
  // `transfer`: what reached `to`; `klyroFee`: Klyro's fee sent alongside it (null: none, the developer balance pays).
  const paidTotal = transfer ? fromUnits(toUnits(transfer) + (klyroFee ? toUnits(klyroFee) : 0n)) : null
  const { rows } = await ctx.db.query(`update payment_requests set status = 'paid', paid_tx = $2, paid_by = $3, paid_at = now(), paid_amount = coalesce($4, amount), klyro_fee = $5 where id = $1 returning *, (select status from payment_requests where id = $1) as was_status`, [id, hash, payer, paidTotal, klyroFee])
  const p = rows[0]
  // The same payment reported twice (a retry, a replayed submit) is charged and announced once.
  const again = p?.was_status === 'paid'
  const paid = p?.paid_amount ?? p?.amount ?? null
  // Klyro's fee came inside the payment. When it couldn't (allowlist, wallet PIN), nobody is charged for it later.
  if (p?.app_id && !again) await meter(ctx, p.app_id, 'payment', p.asset === 'USDC' ? Number(paid ?? 0) : Number(paid ?? 0) * ((await usdPrice(ctx, 'stellar')) ?? 0))
  // An app's request goes to the address the app has now, which may have changed since the request was made.
  if (p?.app_id && !again) await tellApp(ctx, ctx.db, p.app_id, 'payment.confirmed', webhookRequest(p, n.name))
  else if (p?.webhook_url && !again) await enqueueWebhook(ctx, p.webhook_url, p.webhook_secret, 'payment.confirmed', webhookRequest(p, n.name))
  await event(ctx, { address: baseAccount(p.to_address), kind: 'request', title: `Payment request paid: ${paid ?? ''} ${p.asset}`.replace('  ', ' '), detail: { requestId: id, from: payer }, txHash: hash })
  // A cash-out or bridge paid to Klyro: send the amount on now (or pay the user back).
  const co = await fundCashout(ctx, id, payer)
  if (co) outcome = { kind: 'cashout', status: co.order.status, ok: co.status === 'deposited', error: co.status === 'deposited' ? null : (co.order.error ?? null) }
  if (co) await event(ctx, { address: payer, kind: 'cashout', title: co.status === 'deposited' ? `Cash-out started: ₦${co.order.amount_ngn} to ${co.order.bank_name} ••${co.order.account_last4}` : 'Cash-out could not start; refunded', detail: { orderId: co.order.id }, txHash: co.order.deposit_tx, status: co.status === 'deposited' ? 'confirmed' : 'failed' })
  const br = await fundBridge(ctx, id, payer)
  if (br) outcome = { kind: 'bridge', status: br.order.status, ok: br.status === 'deposited', error: br.status === 'deposited' ? null : (br.order.error ?? null) }
  if (br) await event(ctx, { address: payer, kind: 'bridge', title: br.status === 'deposited' ? `Sent ${br.order.amount_in} ${br.order.asset} to ${short(br.order.recipient)} on ${CHAINS[br.order.dest_chain]?.name ?? br.order.dest_chain}` : `Could not send to ${CHAINS[br.order.dest_chain]?.name ?? br.order.dest_chain}; refunded`, detail: { orderId: br.order.id, recipient: br.order.recipient, chain: br.order.dest_chain, chainName: CHAINS[br.order.dest_chain]?.name ?? br.order.dest_chain, symbol: br.order.dest_symbol }, txHash: br.order.deposit_tx, status: br.status === 'deposited' ? 'confirmed' : 'failed' })
  // USDC to Base by Circle CCTP: burn now (or pay back).
  const xc = await fundCctp(ctx, id, payer)
  if (xc) outcome = { kind: 'cross_chain', status: xc.order.status, ok: xc.status === 'burned', error: xc.status === 'burned' ? null : (xc.order.error ?? null) }
  // XLM to an account that did not exist: create it with that XLM now, or pay it back.
  const act = await fundActivation(ctx, id, payer)
  if (act) outcome = { kind: 'activation', status: act.order.status, ok: act.status === 'created', error: act.status === 'created' ? null : (act.order.error ?? null) }
  if (act)
    await event(ctx, {
      address: payer,
      kind: 'transfer',
      title: act.status === 'created' ? `Created ${short(act.order.recipient)} with ${act.order.amount} XLM` : act.status === 'refunded' ? `Could not create ${short(act.order.recipient)}; ${act.order.amount} XLM refunded` : `Creating ${short(act.order.recipient)}: Klyro is checking what happened`,
      detail: { activationId: act.order.id, recipient: act.order.recipient },
      txHash: act.order.created_tx ?? act.order.refund_tx ?? null,
      status: act.status === 'created' ? 'confirmed' : act.status === 'unknown' ? 'pending' : 'failed',
    })
  // A username bought or renewed: grant it now, or refund.
  const un = await fulfilUsername(ctx, id, payer)
  if (un)
    await event(ctx, {
      address: payer,
      kind: 'username',
      title: un.status === 'granted' ? `${un.name}@klyro ${un.kind === 'renew' ? 'renewed' : 'is yours'}${un.expiresAt ? ` until ${un.expiresAt.toISOString().slice(0, 10)}` : ''}` : `${un.name}@klyro could not be granted; ${un.status === 'refunded' ? 'refunded' : 'refund pending'}`,
      detail: un,
      status: un.status === 'granted' ? 'confirmed' : 'failed',
    })
  // GNOT bought from Klyro: the desk worker sends it within seconds, or pays the USDC back.
  const gnot = await fulfilGnoBuy(ctx, id, payer)
  if (gnot) outcome = { kind: 'gnot', status: gnot.status, ok: gnot.status === 'paid', error: gnot.error }
  // A bill order: buy it now, or refund.
  const bill = await fulfilBill(ctx, id, payer)
  if (bill)
    await event(ctx, {
      address: payer,
      kind: 'bill',
      title: bill.status === 'delivered' ? 'Bill paid and delivered' : bill.status === 'processing' ? 'Bill paid; the provider is delivering it' : `Bill ${bill.status}: ${'error' in bill ? bill.error : ''}`.trim(),
      detail: bill,
      status: bill.status === 'delivered' ? 'confirmed' : bill.status === 'processing' ? 'pending' : 'failed',
    })
  return outcome
}

export { keyB64 }

/** "Firefox on Linux"-style name for a user agent, for the phone's confirmation and the timeline. */
export function describeAgent(ua: string) {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'a browser'
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'another computer'
  return `${browser} on ${os}`
}
