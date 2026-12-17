/** Per-request values that guards and middleware set (session, network, ipHash...), and the raw body. */
import type { Request } from 'express'

const VARS = Symbol('klyro.vars')
export type KlyroRequest = Request & { [VARS]?: Map<string, unknown>; rawBody?: Buffer }

/** Per-request values set by middleware and guards (requestId, ipHash, network, session, ...). */
export function vars(req: Request) {
  const r = req as KlyroRequest
  return (r[VARS] ??= new Map())
}

export const rawBody = (req: Request) => (req as KlyroRequest).rawBody
