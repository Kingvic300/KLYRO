/**
 * The request context every handler and middleware receives. It wraps the Express request and
 * response that NestJS hands to a controller, with a small, typed surface: params, query,
 * headers and body in, JSON or text out, and per-request variables (session, network, ...).
 */
import type { Request, Response } from 'express'

export type Vars = Record<string, unknown>
export type EnvShape = { Variables: Vars }

/** What a handler (or a middleware that answers early) returns. Written to the socket by the controller. */
export class Reply {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly type: string,
  ) {}
}

const VARS = Symbol('klyro.vars')
export type WithVars = Request & { [VARS]?: Map<string, unknown>; rawBody?: Buffer }

/** Per-request variables live on the request, so Express middleware and handlers share them. */
export function requestVars(req: Request) {
  const r = req as WithVars
  return (r[VARS] ??= new Map())
}

export function firstValue(v: unknown): string | undefined {
  if (Array.isArray(v)) return firstValue(v[0])
  return typeof v === 'string' ? v : undefined
}

export class Context<E extends EnvShape = EnvShape> {
  /** Headers set by handlers; applied when the reply is written. */
  readonly headers = new Map<string, string>()

  readonly req: {
    param: { (name: string): string; (): Record<string, string> }
    query: { (name: string): string | undefined; (): Record<string, string> }
    header: (name: string) => string | undefined
    text: () => Promise<string>
    json: <T = any>() => Promise<T> // eslint-disable-line @typescript-eslint/no-explicit-any
    readonly method: string
    readonly path: string
  }

  constructor(
    readonly raw: Request,
    readonly res: Response,
  ) {
    const req = raw as WithVars
    this.req = {
    param: ((name?: string) => {
      const p = req.params as Record<string, string>
      return name === undefined ? { ...p } : (p[name] as string)
    }) as { (name: string): string; (): Record<string, string> },
    query: ((name?: string) => {
      const q = req.query as Record<string, unknown>
      if (name !== undefined) return firstValue(q[name])
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(q)) {
        const f = firstValue(v)
        if (f !== undefined) out[k] = f
      }
      return out
    }) as { (name: string): string | undefined; (): Record<string, string> },
    header: (name: string): string | undefined => req.get(name) ?? undefined,
    text: async (): Promise<string> => req.rawBody?.toString('utf8') ?? '',
    json: async <T = any>(): Promise<T> => // eslint-disable-line @typescript-eslint/no-explicit-any
      JSON.parse(req.rawBody?.toString('utf8') ?? ''),
    get method() {
      return req.method
    },
    get path() {
      return req.path
    },
  }
  }

  get<K extends keyof E['Variables'] & string>(key: K): E['Variables'][K] {
    return requestVars(this.raw).get(key) as E['Variables'][K]
  }

  set<K extends keyof E['Variables'] & string>(key: K, value: E['Variables'][K]) {
    requestVars(this.raw).set(key, value)
  }

  header(name: string, value: string) {
    this.headers.set(name, value)
  }

  json(data: unknown, status = 200): Reply {
    return new Reply(status, JSON.stringify(data), 'application/json')
  }

  text(body: string, status = 200): Reply {
    return new Reply(status, body, 'text/plain; charset=UTF-8')
  }
}

export type Next = () => Promise<void>
export type MiddlewareHandler<E extends EnvShape = EnvShape> = (c: Context<E>, next: Next) => Promise<Reply | void> | Reply | void
export type Handler<E extends EnvShape = EnvShape> = (c: Context<E>) => Promise<Reply> | Reply

/** Writes a reply (with any headers the handler set) to the Express response. */
export function send(res: Response, reply: Reply, headers?: Map<string, string>) {
  if (headers) for (const [k, v] of headers) res.setHeader(k, v)
  res.status(reply.status).type(reply.type).send(reply.body)
}
