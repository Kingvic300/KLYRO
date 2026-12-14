/**
 * Sending XLM to a Stellar account that does not exist yet ("activating" it), as classic wallets do
 * with create_account. A Klyro wallet is a contract and cannot create accounts, so:
 *
 *   1. prepare: the transfer to the new address becomes a transfer of the same XLM to Klyro's
 *      paymaster, tied to an activation order through a payment request.
 *   2. Once that is confirmed (markPaid), the paymaster creates the account with exactly that XLM.
 *   3. If Stellar refuses the creation (say someone created the account meanwhile), the XLM goes back.
 *
 *   awaiting_deposit → created     the account exists, holding the XLM
 *                    → refunded    creation refused; the XLM was sent back
 *                    → failed      creation refused and the refund failed too: a person must look
 *                    → unknown     the creation may have gone through: a person must look, never retried
 */
import { neverPaid, track } from './payouts'
import type { Ctx } from '../../configuration/context'
import { randomToken } from '../../utils/encoding'
import { paymasterCreateAccount } from './core'
import { refundToWallet } from './deposits'
import { toUnits } from './actions'
import { stellarNet, type StellarDeployment } from './net'

/** The least XLM a new Stellar account can start with: two base reserves of 0.5 XLM. */
export const MIN_STARTING_XLM = '1'

/** Opens an activation order and its payment request (to the paymaster, for `amount` XLM). */
export async function openActivation(ctx: Ctx, n: StellarDeployment, account: string, recipient: string, amount: string) {
  const id = `act_${randomToken(8)}`
  const requestId = randomToken(9)
  const expires = new Date(Date.now() + 3600_000)
  await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'XLM',$4,$5,$6)`, [requestId, n.name, n.paymaster.publicKey(), amount, `Klyro activation ${id}`, expires])
  await ctx.db.query(`insert into account_activations (id, address, network, recipient, amount, request_id, expires_at) values ($1,$2,$3,$4,$5,$6,$7)`, [id, account, n.name, recipient, amount, requestId, expires])
  return { id, requestId }
}

/**
 * After the sender paid Klyro: creates the recipient's account with that XLM, once. Returns null
 * when the request is not an activation.
 */
export async function fundActivation(ctx: Ctx, requestId: string, payer: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  // Claim it first so two workers can never create (or refund) twice.
  const { rows } = await ctx.db.query(`update account_activations set status = 'creating', updated_at = now() where request_id = $1 and status = 'awaiting_deposit' returning *`, [requestId])
  const o = rows[0]
  if (!o) return null
  try {
    const sent = await paymasterCreateAccount(n, o.recipient, toUnits(o.amount), await track(ctx, `activation:${o.id}`))
    const up = await ctx.db.query(`update account_activations set status = 'created', created_tx = $2, updated_at = now() where id = $1 returning *`, [o.id, sent.hash])
    return { status: 'created' as const, order: up.rows[0] }
  } catch (e) {
    const msg = (e as Error).message
    // Only a refusal is certain to have moved nothing. Anything else may have created the account.
    const refused = /^send failed|ended as FAILED/.test(msg) && (await neverPaid(ctx, `activation:${o.id}`))
    if (!refused) {
      ctx.log.error({ order: o.id, err: msg }, 'account activation outcome unknown')
      const up = await ctx.db.query(`update account_activations set status = 'unknown', error = $2, updated_at = now() where id = $1 returning *`, [o.id, msg.slice(0, 200)])
      return { status: 'unknown' as const, order: up.rows[0] }
    }
    ctx.log.warn({ order: o.id, err: msg }, 'account activation refused; paying the sender back')
    const back = await refundToWallet(ctx, n, n.xlmSac, payer, toUnits(o.amount), await track(ctx, `activation-refund:${o.id}`)).catch(() => null)
    const up = await ctx.db.query(`update account_activations set status = $2, refund_tx = $3, error = $4, updated_at = now() where id = $1 returning *`, [
      o.id,
      back ? 'refunded' : 'failed',
      back?.hash ?? null,
      back ? 'Stellar refused to create the account; refunded.' : `creating the account and the refund both failed: ${msg.slice(0, 150)}`,
    ])
    return { status: back ? ('refunded' as const) : ('failed' as const), order: up.rows[0] }
  }
}
