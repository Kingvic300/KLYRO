/** Relay and activity routes for Solana smart accounts. The relayer itself is in relayer/relayer.ts. */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { AppKeyInfo, Ctx, SessionInfo } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { ApiError } from '../exception/errors'
import { jsonSafe } from '../utils/encoding'
import { getJob, publicJob, reconcileJob, relay, type relaySchema } from './relayer/relayer'

export const activityQuery = z.object({ cursor: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(25) })

@Injectable()
export class RelayService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** 202 for a new job, 200 when the same signed action was already received. */
  async submit(s: SessionInfo, input: z.infer<typeof relaySchema>, k: AppKeyInfo | null, ipHash: string) {
    if (k && !k.scopes.includes('relay')) throw new ApiError(403, 'unauthorized', 'This app key lacks the relay scope.')
    const out = await relay(this.ctx, s, input, k ?? undefined, ipHash)
    return { status: out.replay ? 200 : 202, body: { ...publicJob(out.job), replayed: out.replay || undefined } }
  }

  async job(s: SessionInfo, id: string) {
    const ctx = this.ctx
    let j = await getJob(ctx, s.accountId, id)
    if (!j) throw new ApiError(404, 'not_found', 'No such relay job for this account.')
    // Serverless hosts run no background relay loop: advance this job while the client polls it.
    if (ctx.cfg.SERVERLESS && ['received', 'reserved', 'signed', 'submitted', 'unknown'].includes(j.status)) {
      await reconcileJob(ctx, j).catch((e) => ctx.log.warn({ job: j!.id, err: (e as Error).message }, 'inline reconcile failed; next poll retries'))
      j = (await getJob(ctx, s.accountId, j.id)) ?? j
    }
    return publicJob(j)
  }

  async activity(s: SessionInfo, q: z.infer<typeof activityQuery>) {
    const { rows } = await this.ctx.db.query(
      `select id, kind, signature, ix_index, slot, block_time, status, detail, source from activity
        where account_id = $1 and network = $2 and ($3::bigint is null or id < $3) order by id desc limit $4`,
      [s.accountId, s.network, q.cursor ?? null, q.limit],
    )
    return jsonSafe({
      items: rows.map((r) => ({ id: String(r.id), kind: r.kind, signature: r.signature, slot: r.slot, at: r.block_time?.toISOString() ?? null, status: r.status, detail: r.detail })),
      nextCursor: rows.length === q.limit ? String(rows[rows.length - 1].id) : null,
    })
  }
}
