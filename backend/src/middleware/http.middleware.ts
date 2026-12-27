/** Express middleware that runs before Nest routing, for every request. */
import { randomUUID } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import type { Ctx } from '../configuration/context'
import { hmacHex } from '../utils/encoding'
import { clientIp } from '../dtos/common.dto'
import { sendJson } from '../exception/api-error.filter'
import { vars, type KlyroRequest } from '../utils/request'

const BODY_LIMIT = 64 * 1024

/** Request id, the caller's hashed IP, no-store, and one log line when the response finishes. */
export function requestLog(ctx: Ctx) {
  return (req: Request, res: Response, next: NextFunction) => {
    const id = randomUUID()
    const t = performance.now()
    const v = vars(req)
    v.set('requestId', id)
    v.set('ipHash', hmacHex(ctx.cfg.IP_HASH_SECRET, clientIp(ctx, req)))
    res.setHeader('X-Request-Id', id)
    res.setHeader('Cache-Control', 'no-store')
    res.on('finish', () => {
      const s = v.get('session') as { address?: string } | undefined
      const app = v.get('devApp') as { id: string } | undefined
      ctx.log.info({ requestId: id, method: req.method, path: req.path, status: res.statusCode, ms: Math.round(performance.now() - t), account: s?.address, network: v.get('network'), origin: v.get('refusedOrigin'), app: app?.id, refused: v.get('refused'), ...(v.get('devError') as object | undefined) }, 'request')
    })
    next()
  }
}

/**
 * Public answers with nothing to protect: any page may read them. A Klyro ID's public card and payment addresses are here
 * so other wallets can look one up, and SEP-2 requires it of federation.
 */
const OPEN_READS = /^\/v1\/(price\/sol|federation|ids\/[^/]+(\/pay(\/[^/]+)?)?)$/

/**
 * Any page may call these, with any method: the USDC bridge returns unsigned transactions, and MCP only reads. Neither takes a
 * cookie, a session or a key, so there is nothing of the visitor's to misuse.
 */
const OPEN_TOOLS = /^\/(mcp|v1\/bridge(\/.*)?)$/

/** Browsers on other origins never reach a handler, except for the open reads and tools. */
export function originGuard(origins: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' && OPEN_READS.test(req.path)) {
      res.setHeader('Access-Control-Allow-Origin', '*')
      return next()
    }
    if (OPEN_TOOLS.test(req.path)) {
      res.setHeader('Access-Control-Allow-Origin', '*')
      if (req.method !== 'OPTIONS') return next()
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST')
      res.setHeader('Access-Control-Allow-Headers', 'content-type, accept, mcp-protocol-version, mcp-session-id')
      res.setHeader('Access-Control-Max-Age', '600')
      return res.status(204).end()
    }
    const o = req.get('origin')
    if (o && !origins.includes(o)) {
      vars(req).set('refusedOrigin', o.slice(0, 200))
      return sendJson(res, 403, { error: 'This origin may not call the Klyro server.', code: 'origin_not_allowed' })
    }
    next()
  }
}

/** Keeps the body as raw bytes (webhook signatures need them) and refuses anything over 64 KiB. */
export function rawBody(req: Request, res: Response, next: NextFunction) {
  const r = req as KlyroRequest
  if (Number(req.get('content-length') ?? 0) > BODY_LIMIT) return sendJson(res, 413, { error: 'Request body too large.', code: 'invalid_request' })
  if (req.method === 'GET' || req.method === 'HEAD') {
    r.rawBody = Buffer.alloc(0)
    return next()
  }
  const parts: Buffer[] = []
  let size = 0
  let done = false
  req.on('data', (chunk: Buffer) => {
    if (done) return
    size += chunk.length
    if (size > BODY_LIMIT) {
      done = true
      sendJson(res, 413, { error: 'Request body too large.', code: 'invalid_request' })
      req.resume()
      return
    }
    parts.push(chunk)
  })
  req.on('end', () => {
    if (done) return
    done = true
    r.rawBody = Buffer.concat(parts)
    next()
  })
  req.on('error', (e) => {
    if (!done) (done = true), next(e)
  })
}
