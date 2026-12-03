import { klyroServer, type Feature } from './nest/server'
import type { Ctx } from './context'
import { stellarRoutes } from './stellar/routes'
import { marketRoutes } from './market/market'
import { connectRoutes } from './connect/connect'
import { accessRoutes } from './connect/access'
import { adminRoutes } from './admin/admin'
import { suiRoutes } from './sui/sui'
import { evmRoutes } from './evm/evm'

export { networkReadiness } from './modules/health/health.service'

/** Route tables not yet moved into their own Nest module, in match order. */
export function routeTable(ctx: Ctx): Feature[] {
  const features: Feature[] = [
    { name: 'Stellar', routes: stellarRoutes(ctx).flatten('/v1/stellar') },
    { name: 'Market', routes: marketRoutes(ctx).flatten('/v1/market') },
    { name: 'Admin', routes: adminRoutes(ctx).flatten('/v1/admin') },
    { name: 'ConnectAccess', routes: accessRoutes(ctx).flatten('/v1/connect') },
    { name: 'Connect', routes: connectRoutes(ctx).flatten('/v1/connect') },
    { name: 'Sui', routes: suiRoutes(ctx).flatten('/v1/sui') },
    { name: 'Evm', routes: evmRoutes(ctx).flatten('/v1/evm') },
  ]
  return features
}

/** The NestJS server for this context. Nothing starts until it is first used. */
export function createApp(ctx: Ctx) {
  return klyroServer(ctx, () => routeTable(ctx))
}
