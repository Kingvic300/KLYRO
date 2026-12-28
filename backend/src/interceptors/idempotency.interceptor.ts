import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Request, Response } from 'express'
import { from, mergeMap, of, catchError, throwError } from 'rxjs'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { refuseExpiredAnswer } from '../service/connect/problems'
import { ApiError } from '../exception/errors'
import type { DevApp } from '../service/connect/connect'
import { rawBody, vars } from '../utils/request'

const KEY = /^[\w.:-]{8,128}$/

/**
 * `Idempotency-Key` on developer API writes. The first request with a key runs; its response is
 * stored for 24 hours and replayed (with `Idempotent-Replayed: true`) for the same key and the same
 * method, path and body. The same key with a different request is refused (422), and a request still
 * running answers 409, so a retry can never run a payment twice. A request that fails frees its key
 * for a retry. Without the header nothing changes.
 *
 * One answer is not replayed: a payout that has since expired unpaid is refused (409 payout_expired), so its address is never paid.
 *
 * Keys are per app. Routes that already take an idempotencyKey in the body keep it; both may be used.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  intercept(h: ExecutionContext, next: CallHandler) {
    const req = h.switchToHttp().getRequest<Request>()
    const res = h.switchToHttp().getResponse<Response>()
    const key = req.header('idempotency-key')
    const app = vars(req).get('devApp') as DevApp | undefined
    if (req.method !== 'POST' || !key || !app) return next.handle()
    if (!KEY.test(key)) throw new ApiError(400, 'invalid_idempotency_key', 'Idempotency-Key must be 8 to 128 letters, digits, dots, colons, dashes or underscores.')
    const scope = `app:${app.id}`
    const hash = createHash('sha256')
      .update(`${req.method} ${req.path}\n`)
      .update(rawBody(req) ?? Buffer.alloc(0))
      .digest('hex')
    const db = this.ctx.db

    return from(
      (async () => {
        await db.query(`delete from idempotency_keys where scope = $1 and key = $2 and created_at < now() - interval '24 hours'`, [scope, key])
        const claim = await db.query(`insert into idempotency_keys (scope, key, request_hash, status) values ($1,$2,$3,'running') on conflict do nothing returning key`, [scope, key, hash])
        if (claim.rowCount) return null
        const prior = (await db.query<{ request_hash: string; status: string; http_status: number; response: unknown }>('select request_hash, status, http_status, response from idempotency_keys where scope = $1 and key = $2', [scope, key])).rows[0]
        if (!prior) throw new ApiError(409, 'idempotency_in_progress', 'A request with this Idempotency-Key is still running. Try again shortly.')
        if (prior.request_hash !== hash) throw new ApiError(422, 'idempotency_conflict', 'This Idempotency-Key was used for a different request.')
        if (prior.status === 'running') throw new ApiError(409, 'idempotency_in_progress', 'A request with this Idempotency-Key is still running. Try again shortly.')
        await refuseExpiredAnswer(db, app.id, req.path, prior.response)
        return prior
      })(),
    ).pipe(
      mergeMap((prior) => {
        if (prior) {
          res.status(prior.http_status)
          res.setHeader('Idempotent-Replayed', 'true')
          return of(prior.response)
        }
        return next.handle().pipe(
          mergeMap(async (body) => {
            await db.query(`update idempotency_keys set status = 'done', http_status = $3, response = $4 where scope = $1 and key = $2`, [scope, key, res.statusCode, JSON.stringify(body ?? null)])
            return body
          }),
          catchError((e) => from(db.query('delete from idempotency_keys where scope = $1 and key = $2', [scope, key]).catch(() => {})).pipe(mergeMap(() => throwError(() => e)))),
        )
      }),
    )
  }
}
