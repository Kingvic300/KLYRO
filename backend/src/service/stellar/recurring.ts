/** Runs due recurring payments with their session keys. The contract holds each key to its one recipient and limit. */
import { Keypair } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { prepare, sessionSignature, submit, type OnSigned } from './core'
import { build, describe, effects, toUnits } from './actions'
import { stellarNet, type StellarDeployment } from './net'
import { decryptSecret } from './secrets'
import { schedulesTick, scheduleRan } from '../connect/schedules'
import { changeFeesOwed, event, explainChainError } from './wallet'

/**
 * Sends one transfer from `address`, signed by a stored session key. Klyro pays the network fee: a
 * session key fixed to one recipient cannot carry a fee, and fees are never put off to a later
 * payment. It counts as one of the day's free transactions.
 */
export async function sendWithSession(ctx: Ctx, n: StellarDeployment, address: string, secretEnc: string, action: { type: 'transfer'; asset: string; to: string; amount: string }, onSigned?: OnSigned) {
  const kp = Keypair.fromSecret(decryptSecret(ctx, secretEnc))
  const b = build(n, address, action)
  const p = await prepare(n, address, b.contract, b.fn, b.args)
  return submit(n, p, sessionSignature(kp.rawPublicKey(), kp.sign(Buffer.from(p.payload))), ctx.cfg.STELLAR_MAX_FEE_STROOPS, onSigned)
}

export async function recurringTick(ctx: Ctx) {
  await schedulesTick(ctx).catch((e: Error) => ctx.log.warn({ err: e.message }, 'app schedules check failed'))
  const n = stellarNet(ctx)
  if (!n) return 0
  const { rows } = await ctx.db.query(
    `update stellar_recurring set next_at = now() + interval '5 minutes' where id in (select id from stellar_recurring where active and next_at <= now() order by next_at limit 10 for update skip locked) returning *`,
  )
  for (const r of rows) {
    if (new Date(r.ends_at) <= new Date()) {
      await ctx.db.query(`update stellar_recurring set active = false, session_secret_enc = '', last_error = 'The session key expired. Schedule it again.' where id = $1`, [r.id])
      continue
    }
    const action = { type: 'transfer' as const, asset: r.asset, to: r.to_address, amount: r.amount }
    const what = describe(n, action)
    try {
      const sent = await sendWithSession(ctx, n, r.address, r.session_secret_enc, action)
      await ctx.db.query(`update stellar_recurring set runs = runs + 1, last_tx = $2, last_error = null, next_at = now() + make_interval(secs => every_secs) where id = $1`, [r.id, sent.hash])
      await event(ctx, { address: r.address, kind: 'transfer', title: `${what.title} (recurring${r.label ? `: ${r.label}` : ''})`, detail: { action, effects: effects(n, action), counterparties: [r.to_address], recurringId: r.id, feeStroops: sent.feeCharged, feeMode: 'later', feeUsdc: String(ctx.cfg.RUN_FEE_USDC) }, txHash: sent.hash })
      // A session key can't pay a fee: it is owed and rides with the next payment approved on the phone.
      await changeFeesOwed(ctx, r.address, toUnits(String(ctx.cfg.RUN_FEE_USDC)))
      await scheduleRan(ctx, r.id, { hash: sent.hash }).catch((e: Error) => ctx.log.error({ recurring: r.id, err: e.message }, 'telling an app about its schedule failed'))
    } catch (e) {
      const raw = (e as Error).message
      const msg = explainChainError(raw)
      await ctx.db.query(`update stellar_recurring set last_error = $2, next_at = now() + interval '1 hour' where id = $1`, [r.id, msg])
      await event(ctx, { address: r.address, kind: 'transfer', title: `${what.title} (recurring, refused)`, detail: { action, error: msg, recurringId: r.id }, status: 'failed' })
      await scheduleRan(ctx, r.id, { error: msg }).catch(() => {})
    }
  }
  return rows.length
}
