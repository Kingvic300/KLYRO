/** In-process background loops: relay reconciliation (2 s) and indexing (10 s). Stop waits for the current tick. */
import type { Ctx } from './context'
import { relayTick } from './relayer/relayer'
import { indexTick } from './activity/activity'
import { recoveryTick } from './recovery/recovery'
import { notifyTick } from './notify/notify'

export function startWorkers(ctx: Ctx, opts: { relayMs?: number; indexMs?: number; recoveryMs?: number; notifyMs?: number } = {}) {
  let stopped = false
  const running: Promise<unknown>[] = []
  const loop = (name: string, ms: number, fn: () => Promise<unknown>) => {
    const p = (async () => {
      while (!stopped) {
        try {
          await fn()
        } catch (e) {
          ctx.log.warn({ worker: name, err: (e as Error).message }, 'worker tick failed')
        }
        await new Promise((r) => setTimeout(r, ms))
      }
    })()
    running.push(p)
  }
  loop('relay', opts.relayMs ?? 2_000, () => relayTick(ctx))
  loop('indexer', opts.indexMs ?? 10_000, () => indexTick(ctx))
  loop('recovery', opts.recoveryMs ?? 3_000, () => recoveryTick(ctx))
  loop('notify', opts.notifyMs ?? 5_000, () => notifyTick(ctx))
  // Expired challenges and long-dead sessions.
  loop('cleanup', 3_600_000, () => ctx.db.query(`delete from auth_challenges where expires_at < now() - interval '1 day'; delete from sessions_auth where refresh_expires_at < now() - interval '30 days'; delete from email_codes where expires_at < now() - interval '1 day'; delete from cancel_links where expires_at < now()`))
  return async () => {
    stopped = true
    await Promise.race([Promise.all(running), new Promise((r) => setTimeout(r, 15_000))])
  }
}
