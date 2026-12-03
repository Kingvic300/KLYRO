/**
 * Parameter decorators for controllers: the signed-in session, the network, the caller's
 * hashed IP, and request bodies / queries validated with zod (same error messages as before).
 */
import { createParamDecorator, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'
import type { z } from 'zod'
import { bad } from '../exception/errors'
import { rawBody, vars } from '../utils/request'

const req = (h: ExecutionContext) => h.switchToHttp().getRequest<Request>()

/** A value a guard or middleware put on the request: 'session', 'network', 'ipHash', 'stellarAddress', 'appKey', ... */
export const Var = createParamDecorator((name: string, h: ExecutionContext) => vars(req(h)).get(name))
export const CurrentSession = () => Var('session')
export const CurrentNetwork = () => Var('network')
export const IpHash = () => Var('ipHash')
export const StellarAddress = () => Var('stellarAddress')

/** The request body as JSON, checked against a zod schema. */
export function parseBody<T extends z.ZodType>(r: Request, schema: T): z.infer<T> {
  let raw: unknown
  try {
    raw = JSON.parse(rawBody(r)?.toString('utf8') ?? '')
  } catch {
    throw bad('Body must be JSON.')
  }
  const out = schema.safeParse(raw)
  if (!out.success) throw bad(`Invalid request: ${out.error.issues.map((i) => `${i.path.join('.') || 'body'} ${i.message}`).join('; ')}`)
  return out.data
}

/** The query string (first value of each key), checked against a zod schema. */
export function parseQuery<T extends z.ZodType>(r: Request, schema: T): z.infer<T> {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(r.query as Record<string, unknown>)) {
    const f = Array.isArray(v) ? v[0] : v
    if (typeof f === 'string') q[k] = f
  }
  const out = schema.safeParse(q)
  if (!out.success) throw bad(`Invalid query: ${out.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`)
  return out.data
}

// Each use makes its own decorator, with the schema in a closure (Nest would read a bare zod
// schema passed as decorator data as a pipe, because it has a .transform method).
/** The JSON body, validated: `@ZBody(schema) b: z.infer<typeof schema>`. */
export const ZBody = (schema: z.ZodType) => createParamDecorator((_: unknown, h: ExecutionContext) => parseBody(req(h), schema))()
/** The query string, validated: `@ZQuery(schema) q: z.infer<typeof schema>`. */
export const ZQuery = (schema: z.ZodType) => createParamDecorator((_: unknown, h: ExecutionContext) => parseQuery(req(h), schema))()
/** The raw body as text (webhooks verify signatures over the exact bytes). */
export const RawText = createParamDecorator((_: unknown, h: ExecutionContext) => rawBody(req(h))?.toString('utf8') ?? '')

/** Reads and validates the body or query on demand, for handlers that must check something first. */
export type Reader = <T extends z.ZodType>(schema: T) => z.infer<T>
/** `@BodyReader() body: Reader`, then `body(schema)` where the handler is ready for it. */
export const BodyReader = createParamDecorator((_: unknown, h: ExecutionContext): Reader => (schema) => parseBody(req(h), schema))
/** `@QueryReader() query: Reader`, then `query(schema)`. */
export const QueryReader = createParamDecorator((_: unknown, h: ExecutionContext): Reader => (schema) => parseQuery(req(h), schema))
/** One query value (the first, when repeated), or undefined. */
export const QueryValue = createParamDecorator((name: string, h: ExecutionContext) => {
  const v = (req(h).query as Record<string, unknown>)[name]
  const f = Array.isArray(v) ? v[0] : v
  return typeof f === 'string' ? f : undefined
})
