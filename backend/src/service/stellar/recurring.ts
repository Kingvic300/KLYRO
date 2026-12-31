/** Runs due recurring payments with their session keys. The contract holds each key to its one recipient and limit. */
import { Keypair } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'
import { prepare, sessionSignature, submit, type OnSigned } from './core'
import { build, describe, effects, toUnits } from './actions'
import { stellarNet, type StellarDeployment } from './net'
import { neverPaid, track } from './payouts'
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

type Row = Record<string, any>
const keyOf = (id: string) => `recurring:${id}`
const actionOf = (r: Row) => ({ type: 'transfer' as const, asset: r.asset as string, to: r.to_address as string, amount: r.amount as string })

/**
 * One payment certainly went out: counted once, and the next one set for its own day, however late this one was. Called by the
 * worker, or by the healer (payouts.ts) when the answer only came later. `hash` is what says it is the same payment.
 */
export async function recurringPaid(ctx: Ctx, id: string, hash: string, feeStroops?: string) {
  const n = stellarNet(ctx)!
  const r = await tx(ctx.db, async (c) => {
    const { rows } = await c.query(
      `update stellar_recurring set runs = runs + 1, last_tx = $2, last_error = null, slot_at = null,
         next_at = coalesce(slot_at, now()) + make_interval(secs => every_secs * greatest(1, ceil(extract(epoch from now() - coalesce(slot_at, now())) / every_secs)))
       where id = $1 and last_tx is distinct from $2 returning *`,
      [id, hash],
    )
    await c.query('update payouts set done = true, updated_at = now() where key = $1', [keyOf(id)])
    // Nothing left to pay before the key ends: finished, not expired. One an app proposed is ended by scheduleRan, which tells the app.
    await c.query(
      `update stellar_recurring set active = false, session_secret_enc = '' where id = $1 and active and next_at >= ends_at and not exists (select 1 from app_schedules where recurring_id = $1)`,
      [id],
    )
    return rows[0] as Row | undefined
  })
  if (!r) return
  const action = actionOf(r)
  await event(ctx, { address: r.address, kind: 'transfer', title: `${describe(n, action).title} (recurring${r.label ? `: ${r.label}` : ''})`, detail: { action, effects: effects(n, action), counterparties: [r.to_address], recurringId: id, feeStroops, feeMode: 'later', feeUsdc: String(ctx.cfg.RUN_FEE_USDC) }, txHash: hash })
  // A session key can't pay a fee: it is owed and rides with the next payment approved on the phone.
  await changeFeesOwed(ctx, r.address, toUnits(String(ctx.cfg.RUN_FEE_USDC)))
  await scheduleRan(ctx, id, { hash }).catch((e: Error) => ctx.log.error({ recurring: id, err: e.message }, 'telling an app about its schedule failed'))
}

export async function recurringTick(ctx: Ctx) {
  await schedulesTick(ctx).catch((e: Error) => ctx.log.warn({ err: e.message }, 'app schedules check failed'))
  const n = stellarNet(ctx)
  if (!n) return 0
  // One whose last payment is still unknown waits for the healer: sending again could pay twice.
  const { rows } = await ctx.db.query(
    `update stellar_recurring set slot_at = coalesce(slot_at, next_at), next_at = now() + interval '5 minutes' where id in (
       select id from stellar_recurring r where active and next_at <= now() and not exists (select 1 from payouts p where p.key = 'recurring:' || r.id and not p.done)
       order by next_at limit 10 for update skip locked) returning *`,
  )
  for (const r of rows) {
    if (new Date(r.ends_at) <= new Date()) {
      await ctx.db.query(`update stellar_recurring set active = false, session_secret_enc = '', last_error = 'The session key expired. Schedule it again.' where id = $1`, [r.id])
      continue
    }
    const action = actionOf(r)
    try {
      // The hash is saved before the payment is broadcast, so a crash or a timeout can be checked instead of paid again.
      const sent = await sendWithSession(ctx, n, r.address, r.session_secret_enc, action, await track(ctx, keyOf(r.id)))
      await recurringPaid(ctx, r.id, sent.hash, sent.feeCharged)
    } catch (e) {
      const raw = (e as Error).message
      if (!(await neverPaid(ctx, keyOf(r.id)))) {
        ctx.log.warn({ recurring: r.id, err: raw }, 'a scheduled payment has no answer yet; checking the chain before anything else')
        await ctx.db.query(`update stellar_recurring set last_error = 'Checking whether the last payment went out.' where id = $1 and last_tx is not distinct from $2`, [r.id, r.last_tx])
        continue
      }
      const msg = explainChainError(raw)
      await ctx.db.query('update payouts set done = true, updated_at = now() where key = $1', [keyOf(r.id)])
      await ctx.db.query(`update stellar_recurring set last_error = $2, next_at = now() + interval '1 hour' where id = $1`, [r.id, msg])
      await event(ctx, { address: r.address, kind: 'transfer', title: `${describe(n, action).title} (recurring, refused)`, detail: { action, error: msg, recurringId: r.id }, status: 'failed' })
      await scheduleRan(ctx, r.id, { error: msg }).catch(() => {})
    }
  }
  return rows.length
}
