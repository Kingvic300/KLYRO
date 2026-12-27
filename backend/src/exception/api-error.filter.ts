import { Catch, HttpException, NotFoundException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common'
import type { Request, Response } from 'express'
import type { Ctx } from '../configuration/context'
import { ApiError } from './errors'
import { jsonSafe } from '../utils/encoding'
import { vars } from '../utils/request'

export const sendJson = (res: Response, status: number, body: unknown) => {
  res.setHeader('Cache-Control', 'no-store')
  res.status(status).type('application/json').send(JSON.stringify(body))
}

/** Emails and long numbers (accounts, phones, NINs) never go into the log. */
const plain = (s: string) => s.replace(/\S+@\S+/g, '[email]').replace(/\d{6,}/g, '[number]').slice(0, 200)

/** Every error becomes `{ error, code }`. Unknown errors are logged and hidden from the client. */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  constructor(private readonly ctx: Ctx) {}
  catch(err: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp()
    const res = http.getResponse<Response>()
    const req = http.getRequest<Request>()
    if (res.headersSent) return
    // A developer's call that failed: the request's log line says why, for Admin's Developers page.
    if (vars(req).get('devApp') && (err instanceof ApiError || err instanceof HttpException)) vars(req).set('devError', { code: err instanceof ApiError ? err.code : 'invalid_request', reason: plain(err.message) })
    // Why a 5xx was answered goes on the request's log line. `final`: a deliberate no, not a fault.
    if (err instanceof ApiError && err.status >= 500) vars(req).set('refused', { reason: plain(err.message), final: err.extra?.retry === false || err.code === 'chain_paused' })
    // 429 and 503 that say when to come back carry the standard header too.
    if (err instanceof ApiError && typeof err.extra?.retryAfterSeconds === 'number') res.setHeader('Retry-After', String(Math.ceil(err.extra.retryAfterSeconds)))
    if (err instanceof ApiError) return sendJson(res, err.status, { error: err.message, code: err.code, ...(jsonSafe(err.extra) as object) })
    if (err instanceof NotFoundException) return sendJson(res, 404, { error: 'No such route.', code: 'not_found' })
    if (err instanceof HttpException && err.getStatus() < 500) return sendJson(res, err.getStatus(), { error: err.message, code: 'invalid_request' })
    const e = err as Error
    this.ctx.log.error({ requestId: vars(req).get('requestId'), err: { message: e?.message, stack: e?.stack } }, 'unhandled error')
    if (process.env.DEBUG_ERRORS === '1') console.error(err)
    sendJson(res, 500, { error: 'Something failed on the server.', code: 'internal_error' })
  }
}
