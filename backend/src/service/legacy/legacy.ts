/**
 * Flags for the routes that existed before Part 1. The old root paths now live in modules/legacy;
 * the MOCK naira test mode is modules/ngn (MockNgnController).
 *   The simulated relay, email codes and email guardian were removed: real ones exist under /v1.
 */
import type { Ctx } from '../../configuration/context'

export const legacyFlags = (ctx: Ctx) => {
  const e = ctx.cfg
  const naira = (e.MOCK || e.NAIRA_MOCK) && !e.PAYCREST_ENABLED
  return { naira, mock: e.MOCK }
}
