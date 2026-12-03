import type { Ctx } from './context'
import { klyroServer } from './nest/server'

export { networkReadiness } from './modules/health/health.service'

/** The NestJS server for this context. Nothing starts until it is first used. */
export function createApp(ctx: Ctx) {
  return klyroServer(ctx)
}
