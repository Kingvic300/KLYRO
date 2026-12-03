/**
 * The Klyro HTTP server on NestJS (Express platform).
 *
 * Every feature is a Nest module with its own controller (built from the feature's route table),
 * mounted in a fixed order so the first matching route wins, as before. Cross-cutting behaviour
 * lives here: request ids and logging, CORS, the origin allow-list, a 64 KiB body limit (the raw
 * body is kept for webhook signatures), and one exception filter that turns errors into the
 * `{ error, code }` JSON every client expects.
 */
import 'reflect-metadata'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { Catch, HttpException, Module, NotFoundException, type ArgumentsHost, type ExceptionFilter, type Type } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { NextFunction, Request, Response } from 'express'
import type { Ctx } from '../context'
import { ApiError } from '../lib/errors'
import { hmacHex, jsonSafe } from '../lib/encoding'
import { clientIp } from '../lib/http'
import { requestVars, type WithVars } from '../http/context'
import { controllerFor, type FlatRoute } from '../http/router'
import { AppModule } from '../app.module'

const BODY_LIMIT = 64 * 1024

export interface Feature {
  name: string
  routes: FlatRoute[]
}

function named<T extends Type>(cls: T, name: string): T {
  Object.defineProperty(cls, 'name', { value: name })
  return cls
}

/** One module serving route tables, one controller per table, in order. */
function appModuleFor(features: Feature[]) {
  const M = named(class {}, 'RouteTablesModule')
  Module({ controllers: features.map((f) => controllerFor(f.name, f.routes)) })(M)
  return M
}

const sendJson = (res: Response, status: number, body: unknown) => {
  res.setHeader('Cache-Control', 'no-store')
  res.status(status).type('application/json').send(JSON.stringify(body))
}

/** Every error becomes `{ error, code }`. Unknown errors are logged and hidden from the client. */
@Catch()
class ErrorFilter implements ExceptionFilter {
  constructor(private readonly ctx: Ctx) {}
  catch(err: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp()
    const res = http.getResponse<Response>()
    const req = http.getRequest<Request>()
    if (res.headersSent) return
    if (err instanceof ApiError) return sendJson(res, err.status, { error: err.message, code: err.code, ...(jsonSafe(err.extra) as object) })
    if (err instanceof NotFoundException) return sendJson(res, 404, { error: 'No such route.', code: 'not_found' })
    if (err instanceof HttpException && err.getStatus() < 500) return sendJson(res, err.getStatus(), { error: err.message, code: 'invalid_request' })
    const e = err as Error
    this.ctx.log.error({ requestId: requestVars(req).get('requestId'), err: { message: e?.message, stack: e?.stack } }, 'unhandled error')
    if (process.env.DEBUG_ERRORS === '1') console.error(err)
    sendJson(res, 500, { error: 'Something failed on the server.', code: 'internal_error' })
  }
}

/** Request id, client fingerprint, no-store, and one log line when the response finishes. */
function requestLog(ctx: Ctx) {
  return (req: Request, res: Response, next: NextFunction) => {
    const id = randomUUID()
    const t = performance.now()
    const vars = requestVars(req)
    vars.set('requestId', id)
    vars.set('ipHash', hmacHex(ctx.cfg.IP_HASH_SECRET, clientIp(ctx, req)))
    res.setHeader('X-Request-Id', id)
    res.setHeader('Cache-Control', 'no-store')
    res.on('finish', () => {
      const s = vars.get('session') as { address?: string } | undefined
      ctx.log.info({ requestId: id, method: req.method, path: req.path, status: res.statusCode, ms: Math.round(performance.now() - t), account: s?.address, network: vars.get('network') }, 'request')
    })
    next()
  }
}

/** Browsers on other origins never reach a handler. */
function originGuard(origins: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const o = req.get('origin')
    if (o && !origins.includes(o)) return sendJson(res, 403, { error: 'This origin may not call the Klyro server.', code: 'origin_not_allowed' })
    next()
  }
}

/** Reads the body as raw bytes (webhook signatures need them), refusing anything over 64 KiB. */
function rawBody(req: Request, res: Response, next: NextFunction) {
  const r = req as WithVars
  const declared = Number(req.get('content-length') ?? 0)
  if (declared > BODY_LIMIT) return sendJson(res, 413, { error: 'Request body too large.', code: 'invalid_request' })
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
    if (done) return
    done = true
    next(e)
  })
}

export async function createNest(ctx: Ctx, features: Feature[]) {
  // Route tables not yet moved into their own module are served by one adapter module, after the rest.
  const legacy = features.length ? [appModuleFor(features)] : []
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(ctx, legacy), { logger: false, bodyParser: false })
  const origins = ctx.cfg.CORS_ALLOWED_ORIGINS
  app.disable('x-powered-by')
  app.use(requestLog(ctx))
  app.enableCors({
    origin: (o, cb) => cb(null, o && origins.includes(o) ? o : false),
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['content-type', 'authorization', 'x-network', 'x-klyro-app-key', 'x-klyro-key'],
    exposedHeaders: ['x-request-id'],
    maxAge: 600,
  })
  app.use(originGuard(origins))
  app.use(rawBody)
  app.useGlobalFilters(new ErrorFilter(ctx))
  await app.init()
  return app
}

/**
 * The server as the rest of the code uses it: `listener()` for Node's http server or a serverless
 * host, `listen()` for a long-running process, and `request()` for tests (a real HTTP round trip
 * to a private port, returning a fetch Response).
 */
export function klyroServer(ctx: Ctx, features: () => Feature[]) {
  let ready: Promise<NestExpressApplication> | null = null
  let testServer: Promise<Server> | null = null
  const init = () => (ready ??= createNest(ctx, features()))
  const listener = async () => (await init()).getHttpAdapter().getInstance() as RequestListener
  return {
    init,
    listener,
    async listen(port: number, host: string) {
      const server = createServer(await listener())
      await new Promise<void>((ok) => server.listen(port, host, ok))
      return server
    },
    async request(path: string, init: RequestInit = {}) {
      testServer ??= listener().then(
        (l) =>
          new Promise<Server>((ok) => {
            const s = createServer(l)
            s.listen(0, '127.0.0.1', () => ok(s))
            s.unref()
          }),
      )
      const s = await testServer
      const { port } = s.address() as AddressInfo
      const url = /^https?:/.test(path) ? path.replace(/^https?:\/\/[^/]+/, `http://127.0.0.1:${port}`) : `http://127.0.0.1:${port}${path}`
      return fetch(url, init)
    },
    async close() {
      if (testServer) (await testServer).close()
      if (ready) await (await ready).close()
    },
  }
}

export type KlyroServer = ReturnType<typeof klyroServer>
