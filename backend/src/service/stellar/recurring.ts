/** Runs due recurring payments with their session keys. The contract holds each key to its one recipient and limit. */
import { Keypair } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { prepare, sessionSignature, submit } from './core'
import { build, describe, effects } from './actions'
import { stellarNet } from './net'
import { decryptSecret } from './secrets'
import { changeFeesOwed, event, explainChainError, sponsoredToday, usdcFee } from './wallet'
import { toUnits } from './actions'
import { tierRisks } from './kyc'

export async function recurringTick(ctx: Ctx) {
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
      const tier = (await tierRisks(ctx, n, r.address, action)).find((x) => x.level === 'block')
      if (tier) throw new Error(`tier: ${tier.title}`)
      const kp = Keypair.fromSecret(decryptSecret(ctx, r.session_secret_enc))
      const b = build(n, r.address, action)
      const p = await prepare(n, r.address, b.contract, b.fn, b.args)
      // Past the free transactions, the fee is the user's. A session key can only make this one
      // transfer, so the fee is added to the next payment the user signs.
      const later = (await sponsoredToday(ctx, r.address)) >= ctx.cfg.STELLAR_SPONSORED_PER_DAY ? await usdcFee(ctx, BigInt(p.resourceFee)) : null
      const sent = await submit(n, p, sessionSignature(kp.rawPublicKey(), kp.sign(Buffer.from(p.payload))), ctx.cfg.STELLAR_MAX_FEE_STROOPS)
      if (later) await changeFeesOwed(ctx, r.address, toUnits(later))
      await ctx.db.query(`update stellar_recurring set runs = runs + 1, last_tx = $2, last_error = null, next_at = now() + make_interval(secs => every_secs) where id = $1`, [r.id, sent.hash])
      await event(ctx, { address: r.address, kind: 'transfer', title: `${what.title} (recurring${r.label ? `: ${r.label}` : ''})`, detail: { action, effects: effects(n, action), counterparties: [r.to_address], recurringId: r.id, feeStroops: sent.feeCharged, feeMode: later ? 'later' : 'sponsored', feeUsdc: later }, txHash: sent.hash })
    } catch (e) {
      const raw = (e as Error).message
      const msg = raw.startsWith('tier: ') ? raw.slice(6) : explainChainError(raw)
      await ctx.db.query(`update stellar_recurring set last_error = $2, next_at = now() + interval '1 hour' where id = $1`, [r.id, msg])
      await event(ctx, { address: r.address, kind: 'transfer', title: `${what.title} (recurring, refused)`, detail: { action, error: msg, recurringId: r.id }, status: 'failed' })
    }
  }
  return rows.length
}
