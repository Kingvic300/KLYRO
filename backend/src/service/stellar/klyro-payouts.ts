/**
 * Paying a Klyro user from a Connect app, for apps whose treasury can only make classic payments
 * (or that want idempotency and webhooks): the app opens a payout, sends exactly `amount` to
 * Klyro's deposit account with the payout's memo (or to the M address), and Klyro delivers it to
 * the user's wallet. Webhooks: klyro.payout.<status>.
 *
 *   awaiting_deposit → delivered      the deposit matched; the user has it
 *                    → failed         too little, the wrong asset, or delivery failed: sent back
 *                    → expired        nothing arrived in time (a late deposit is sent back)
 *
 * Delivery is claimed once (status moves out of awaiting_deposit in one update), so nothing is
 * paid twice. A delivery that may have gone through is never retried by itself.
 */
import { track } from './payouts'
import type { Keypair } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { paymasterTransfer } from './core'
import { fromUnits, muxed, toUnits } from './actions'
import { stellarNet, tokens } from './net'
import { enqueueWebhook } from './webhooks'
import { event } from './events'
import { LIVE } from './usernames'
import { webhookRequest } from '../connect/amounts'

export const PAYOUT_HOURS = 24

/** A Klyro wallet on this network, by address (G…/C…/M… resolved to its base) or live username. Null when not Klyro's. */
export async function findKlyroWallet(ctx: Ctx, network: string, who: string): Promise<{ address: string; username: string | null } | null> {
  const name = who.replace(/^@/, '').toLowerCase()
  if (/^[a-z0-9_]{3,20}$/.test(name) && !/^[GCM][A-Z2-7]{55,68}$/.test(who)) {
    const { rows } = await ctx.db.query(`select u.name, u.address from stellar_usernames u join stellar_accounts a on a.address = u.address and a.network = $2 where u.name = $1 and ${LIVE.replace(/\bexpires_at\b/g, 'u.expires_at')}`, [name, network])
    return rows[0] ? { address: rows[0].address, username: rows[0].name } : null
  }
  const { rows } = await ctx.db.query(`select a.address, u.name from stellar_accounts a left join stellar_usernames u on u.address = a.address and ${LIVE.replace(/\bexpires_at\b/g, 'u.expires_at')} where a.address = $1 and a.network = $2`, [who, network])
  return rows[0] ? { address: rows[0].address, username: rows[0].name ?? null } : null
}

export function publicPayout(o: Record<string, any>) {
  return {
    id: o.id as string,
    requestId: (o.request_id as string | null) ?? null,
    to: o.to_address as string,
    username: (o.username as string | null) ?? null,
    asset: o.asset as string,
    amount: o.amount as string,
    status: o.status as string,
    customerRef: o.customer_ref ?? null,
    metadata: o.metadata ?? null,
    depositTx: o.deposit_tx ?? null,
    deliveredTx: o.delivered_tx ?? null,
    refundTx: o.refund_tx ?? null,
    error: o.error ?? null,
    expiresAt: o.expires_at,
    createdAt: o.created_at,
  }
}

/** Where and what the app pays to fund the payout. */
export function payoutDeposit(kp: Keypair, o: Record<string, any>) {
  return { address: kp.publicKey(), memo: String(o.deposit_memo), muxed: muxed(kp.publicKey(), String(o.deposit_memo)), asset: o.asset as string, amount: o.amount as string, expiresAt: o.expires_at }
}

export async function notify(ctx: Ctx, o: Record<string, any>) {
  const { rows } = await ctx.db.query('select webhook_url, webhook_secret from dev_apps where id = $1 and revoked_at is null', [o.app_id])
  if (rows[0]?.webhook_url) await enqueueWebhook(ctx, rows[0].webhook_url, rows[0].webhook_secret, `klyro.payout.${o.status}`, publicPayout(o))
}

/**
 * A deposit with a payout's memo reached the deposit account (worker, from depositTick). Delivers it
 * when it is the payout's asset and at least its amount (any extra is sent back); otherwise sends it all back.
 */
export async function fundKlyroPayout(ctx: Ctx, kp: Keypair, o: Record<string, any>, d: { asset: 'XLM' | 'USDC' | null; amount: string; from: string | null }, txHash: string) {
  const n = stellarNet(ctx)!
  const from = { ...n, paymaster: kp }
  const got = toUnits(d.amount)
  const need = toUnits(o.amount)
  const back = async (amount: bigint) => (d.asset && d.from && amount > 0n ? (await paymasterTransfer(from, tokens(n)[d.asset].contract, d.from, amount)).hash : null)
  const claim = await ctx.db.query(`update klyro_payouts set status = 'delivering', deposit_tx = $2, updated_at = now() where id = $1 and status = 'awaiting_deposit' and expires_at > now() returning *`, [o.id, txHash])
  if (!claim.rowCount || d.asset !== o.asset || got < need) {
    const why = !claim.rowCount ? `payout ${o.status === 'awaiting_deposit' ? 'expired' : o.status}` : d.asset !== o.asset ? `sent ${d.asset ?? 'another asset'}, payout is ${o.asset}` : `sent ${d.amount}, payout needs ${o.amount}`
    const tx = await back(got).catch((e: Error) => (ctx.log.error({ payout: o.id, err: e.message }, 'returning a payout deposit failed'), null))
    if (claim.rowCount) {
      const up = await ctx.db.query(`update klyro_payouts set status = 'failed', refund_tx = $2, error = $3, updated_at = now() where id = $1 returning *`, [o.id, tx, `${why[0].toUpperCase()}${why.slice(1)}; sent back.`])
      await notify(ctx, up.rows[0]).catch(() => {})
    }
    return { forwarded: false, tx, note: `${why}; ${tx ? 'sent back' : 'could not send back'}` }
  }
  try {
    const sent = await paymasterTransfer(from, tokens(n)[o.asset as 'XLM' | 'USDC'].contract, o.to_address, need, await track(ctx, `klyro-payout:${o.id}`))
    const up = await ctx.db.query(`update klyro_payouts set status = 'delivered', delivered_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    const app = (await ctx.db.query('select name from dev_apps where id = $1', [o.app_id])).rows[0]?.name ?? 'An app'
    await event(ctx, { address: o.to_address, kind: 'deposit', title: o.request_id ? `Refund of ${o.amount} ${o.asset} from ${app}` : `Received ${o.amount} ${o.asset} from ${app}`, detail: { from: app, payout: o.id, requestId: o.request_id ?? null, depositTx: txHash, feeMode: 'deposit' }, txHash: sent.hash })
    await notify(ctx, up.rows[0]).catch(() => {})
    if (o.request_id) await refunded(ctx, o).catch((e: Error) => ctx.log.error({ payout: o.id, err: e.message }, 'recording a refund failed'))
    const extra = got - need
    const extraTx = extra > 0n ? await back(extra).catch((e: Error) => (ctx.log.error({ payout: o.id, err: e.message }, 'returning a payout overpayment failed'), null)) : null
    return { forwarded: true, tx: sent.hash, note: extra > 0n ? `overpaid ${fromUnits(extra)}; ${extraTx ? 'sent back' : 'could not send back'}` : null }
  } catch (e) {
    // It may have gone through: a person checks before anything is resent or refunded.
    const up = await ctx.db.query(`update klyro_payouts set status = 'failed', error = $2, updated_at = now() where id = $1 returning *`, [o.id, `Delivery failed; Klyro is checking it: ${(e as Error).message.slice(0, 200)}`])
    await notify(ctx, up.rows[0]).catch(() => {})
    throw e
  }
}

/** A refund reached the payer: add it to the request, mark the request refunded once it's all back, and tell the app. */
export async function refunded(ctx: Ctx, o: Record<string, any>) {
  const { rows } = await ctx.db.query(
    `update payment_requests set refunded_amount = (refunded_amount::numeric + $2::numeric)::text,
       status = case when refunded_amount::numeric + $2::numeric >= coalesce(paid_amount, amount)::numeric then 'refunded' else status end
     where id = $1 returning *`,
    [o.request_id, o.amount],
  )
  const p = rows[0]
  if (p?.webhook_url) await enqueueWebhook(ctx, p.webhook_url, p.webhook_secret, 'payment.refunded', { ...webhookRequest(p, o.network), refund: publicPayout(o) })
}

/** Payouts nothing arrived for (worker). A deposit that comes later is sent back. */
export async function expireKlyroPayouts(ctx: Ctx) {
  const { rows } = await ctx.db.query(`update klyro_payouts set status = 'expired', updated_at = now() where status = 'awaiting_deposit' and expires_at <= now() returning *`)
  for (const o of rows) await notify(ctx, o).catch(() => {})
}
