/**
 * Route tables for the NestJS app. Each feature describes its routes with a Router (method, path,
 * middleware, handler, in order); `controllerFor` then turns a router into a real Nest controller
 * class, one decorated method per route, so Nest's router, exception filter and lifecycle serve them.
 *
 * Middleware semantics: `use(path, mw)` applies to the routes registered after it whose path it
 * covers ('*' covers everything under this router's prefix). `route(prefix, child)` mounts a child
 * router; the parent's earlier middleware also runs for the child's routes.
 */
import { All, Controller, Delete, Get, Patch, Post, Put, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import { Context, Reply, send, type EnvShape, type Handler, type MiddlewareHandler } from './context'

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'ALL'
type AnyMw = MiddlewareHandler<any> // eslint-disable-line @typescript-eslint/no-explicit-any
type AnyHandler = Handler<any> // eslint-disable-line @typescript-eslint/no-explicit-any

type Entry =
  | { kind: 'route'; method: Method; path: string; mws: AnyMw[]; handler: AnyHandler }
  | { kind: 'use'; path: string; mw: AnyMw }
  | { kind: 'mount'; prefix: string; child: Router<any> } // eslint-disable-line @typescript-eslint/no-explicit-any

export interface FlatRoute {
  method: Method
  path: string
  chain: AnyMw[]
  handler: AnyHandler
}

const join = (a: string, b: string) => {
  const p = `${a}/${b}`.replace(/\/+/g, '/')
  return p.length > 1 ? p.replace(/\/$/, '') : p
}

/** Does a middleware path ('/x/*', '*', '/x') cover a route path? */
function covers(use: string, route: string) {
  if (use.endsWith('/*')) {
    const base = use.slice(0, -2) || '/'
    return route === base || route.startsWith(base === '/' ? '/' : `${base}/`)
  }
  return use === route
}

type Args<E extends EnvShape> = [...MiddlewareHandler<E>[], Handler<E>]

export class Router<E extends EnvShape = EnvShape> {
  private entries: Entry[] = []

  private add(method: Method, path: string, fns: Args<E>) {
    const handler = fns[fns.length - 1] as AnyHandler
    this.entries.push({ kind: 'route', method, path, mws: fns.slice(0, -1) as AnyMw[], handler })
    return this
  }
  get(path: string, ...fns: Args<E>) {
    return this.add('GET', path, fns)
  }
  post(path: string, ...fns: Args<E>) {
    return this.add('POST', path, fns)
  }
  put(path: string, ...fns: Args<E>) {
    return this.add('PUT', path, fns)
  }
  delete(path: string, ...fns: Args<E>) {
    return this.add('DELETE', path, fns)
  }
  patch(path: string, ...fns: Args<E>) {
    return this.add('PATCH', path, fns)
  }
  all(path: string, ...fns: Args<E>) {
    return this.add('ALL', path, fns)
  }
  use(path: string, ...mws: MiddlewareHandler<E>[]) {
    for (const mw of mws) this.entries.push({ kind: 'use', path, mw: mw as AnyMw })
    return this
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  route(prefix: string, child: Router<any>) {
    this.entries.push({ kind: 'mount', prefix, child })
    return this
  }

  /** Every route under `prefix`, in registration order, with the middleware that applies to it. */
  flatten(prefix = '', inherited: { path: string; mw: AnyMw }[] = []): FlatRoute[] {
    const uses = [...inherited]
    const out: FlatRoute[] = []
    for (const e of this.entries) {
      if (e.kind === 'use') uses.push({ path: e.path === '*' ? join(prefix, '/*') : join(prefix, e.path), mw: e.mw })
      else if (e.kind === 'mount') out.push(...e.child.flatten(join(prefix, e.prefix), uses))
      else {
        const path = join(prefix, e.path)
        out.push({ method: e.method, path, chain: [...uses.filter((u) => covers(u.path, path)).map((u) => u.mw), ...e.mws], handler: e.handler })
      }
    }
    return out
  }
}

/** Runs the middleware chain and the handler. A middleware may answer early by returning a reply. */
async function run(c: Context, chain: AnyMw[], handler: AnyHandler): Promise<Reply | undefined> {
  let reply: Reply | undefined
  const step = async (i: number): Promise<void> => {
    if (i === chain.length) {
      reply = await handler(c)
      return
    }
    const r = await chain[i](c, () => step(i + 1))
    if (r instanceof Reply && !reply) reply = r
  }
  await step(0)
  return reply
}

/** Express 5 names its wildcards: '/a/*' becomes '/a/*rest'. */
const toExpressPath = (p: string) => p.replace(/\/\*$/, '/*rest')

const DECORATORS = { GET: Get, POST: Post, PUT: Put, DELETE: Delete, PATCH: Patch, ALL: All } as const

/** Builds a Nest controller class serving the given routes, in order. */
export function controllerFor(name: string, routes: FlatRoute[]) {
  const Ctl = class {}
  Object.defineProperty(Ctl, 'name', { value: `${name}Controller` })
  routes.forEach((r, i) => {
    const key = `r${i}_${r.method.toLowerCase()}`
    const fn = async function (req: Request, res: Response) {
      const c = new Context(req, res)
      const reply = await run(c, r.chain, r.handler)
      if (!reply) throw new Error(`No reply from ${r.method} ${r.path}`)
      send(res, reply, c.headers)
    }
    Object.defineProperty(Ctl.prototype, key, { value: fn, writable: true, configurable: true })
    Req()(Ctl.prototype, key, 0)
    Res()(Ctl.prototype, key, 1)
    DECORATORS[r.method](toExpressPath(r.path))(Ctl.prototype, key, Object.getOwnPropertyDescriptor(Ctl.prototype, key)!)
  })
  Controller()(Ctl)
  return Ctl
}
