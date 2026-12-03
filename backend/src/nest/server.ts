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
import { Module, type Type } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Ctx } from '../context'
import { ApiErrorFilter } from '../common/filters/api-error.filter'
import { originGuard, rawBody, requestLog } from '../common/middleware/http.middleware'
import { controllerFor, type FlatRoute } from '../http/router'
import { AppModule } from '../app.module'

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
  app.useGlobalFilters(new ApiErrorFilter(ctx))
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
