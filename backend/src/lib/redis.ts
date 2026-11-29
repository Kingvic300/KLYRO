import { Redis } from 'ioredis'

/** Commands fail fast while Redis is down instead of queueing, so callers can fail closed. */
export function createRedis(url: string) {
  const r = new Redis(url, { lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 2_000 })
  r.on('error', () => {
    /* reported through health checks and failing commands */
  })
  return r
}
export type RedisClient = Redis
