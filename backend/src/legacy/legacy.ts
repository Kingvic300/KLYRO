/**
 * Routes that existed before Part 1, moved here unchanged in behaviour:
 *   stubs that point at /v1. The MOCK naira test mode now mounts under /v1 (see app.ts).
 *   The simulated relay, email codes and email guardian were removed: real ones exist under /v1.
 */
import { Router } from '../http/router'
import type { Context } from '../http/context'
import type { Ctx, Env } from '../context'

const fail = (c: Context, status: number, code: string, error: string, extra: Record<string, unknown> = {}) => c.json({ error, code, ...extra }, status as 400)

export const legacyFlags = (ctx: Ctx) => {
  const e = ctx.cfg
  const naira = (e.MOCK || e.NAIRA_MOCK) && !e.LINQ_API_KEY
  return { naira, mock: e.MOCK }
}

/** Mounts the pre-existing routes on `app` (root, as the frontend calls them today). */
export function mountLegacy(app: Router<Env>, _ctx: Ctx) {
  // Naira now lives under /v1 (real or, in test mode, the mock). The old root paths only explain that.
  for (const path of ['/ngn/*', '/offramp/*']) app.all(path, (c) => fail(c, 503, 'not_configured', 'Naira rails are not configured on this deployment. They live under /v1.'))
  app.all('/auth/email/*', (c) => fail(c, 410, 'not_found', 'Moved to /v1/auth/email/* (session required).'))
  app.all('/guardians/*', (c) => fail(c, 410, 'not_found', 'Moved to /v1/guardians/email (session required).'))
}
