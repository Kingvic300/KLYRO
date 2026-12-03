import type { RedisClient } from '../data/redis'
import { ApiError, unavailable } from '../exception/errors'

/**
 * Fixed-window counter in Redis. Fails CLOSED: if Redis is unreachable the request is
 * refused (503), so abuse controls are never silently switched off.
 */
export async function rateLimit(redis: RedisClient, key: string, max: number, windowSec: number) {
  let n: number
  let ttl: number
  try {
    const res = await redis.multi().incr(`rl:${key}`).expire(`rl:${key}`, windowSec, 'NX').ttl(`rl:${key}`).exec()
    if (!res) throw new Error('no result')
    n = Number(res[0][1])
    ttl = Number(res[2][1])
  } catch {
    throw unavailable('Rate limiting is unavailable, so this request was refused. Try again shortly.')
  }
  if (n > max) throw new ApiError(429, 'veil_rate_limited', 'Too many requests. Wait a moment.', { retryAfterSeconds: Math.max(1, ttl) })
}
