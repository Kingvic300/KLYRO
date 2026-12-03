import type { Ctx } from './configuration/context'
import { klyroServer } from './configuration/server'

export { networkReadiness } from './service/health.service'

/** The NestJS server for this context. Nothing starts until it is first used. */
export function createApp(ctx: Ctx) {
  return klyroServer(ctx)
}
