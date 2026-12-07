import { createHash } from 'node:crypto'
import type { Ctx } from '../../configuration/context'

/** Events worth an email to the wallet's verified address: someone may be in the account. */
const ALERT = (e: { kind: string; title: string; status?: string }) =>
  e.status !== 'failed' && (e.kind === 'device' || e.kind === 'recovery' || e.kind === 'lock' || (e.kind === 'sign_in' && e.title !== 'Signed in'))

async function alert(ctx: Ctx, e: { address: string; title: string }) {
  if (!ctx.email) return
  const r = (await ctx.db.query<{ email: string }>('select email from stellar_emails where address = $1 and verified_at is not null', [e.address])).rows[0]
  if (!r) return
  const text = `${e.title} on your Klyro wallet ${e.address.slice(0, 4)}…${e.address.slice(-4)} at ${new Date().toUTCString()}.\n\nIf this was you, there is nothing to do. If not, open Klyro now and lock your wallet from Security.`
  await ctx.email.send({ to: r.email, subject: `Klyro security alert: ${e.title}`, text })
}

/** One line on a Stellar wallet's timeline. */
export async function event(ctx: Ctx, e: { address: string; kind: string; title: string; detail?: unknown; txHash?: string | null; status?: 'pending' | 'confirmed' | 'failed'; ipHash?: string }) {
  await ctx.db.query('insert into stellar_events (address, kind, title, detail, tx_hash, status, ip_hash) values ($1,$2,$3,$4,$5,$6,$7)', [
    e.address,
    e.kind,
    e.title,
    e.detail === undefined ? null : JSON.stringify(e.detail),
    e.txHash ?? null,
    e.status ?? 'confirmed',
    e.ipHash ?? null,
  ])
  // Best effort: a mail outage never blocks the action itself.
  if (ALERT(e)) alert(ctx, e).catch((err) => ctx.log.warn({ err: (err as Error).message }, 'security alert email failed'))
}

/**
 * Records that a browser (the random id it keeps, see the app's deviceId) has used this wallet, and
 * says whether it had before. No id (an older app) counts as not seen.
 */
export async function seenDevice(ctx: Ctx, address: string, device: string | undefined): Promise<boolean> {
  if (!device) return false
  const id = createHash('sha256').update(device).digest('hex').slice(0, 32)
  return (await ctx.redis.sadd(`st:devices:${address}`, id)) === 0
}
