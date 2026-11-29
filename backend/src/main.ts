import { serve } from '@hono/node-server'
import { loadConfig } from './config'
import { buildCtx } from './bootstrap'
import { log } from './lib/log'
import { createApp } from './app'
import { startWorkers } from './workers'

export async function main() {
  const cfg = loadConfig()
  const ctx = await buildCtx(cfg)
  const { db, redis, chains } = ctx
  const app = createApp(ctx)
  const stopWorkers = cfg.WORKERS ? startWorkers(ctx) : async () => {}
  const server = serve({ fetch: app.fetch, port: cfg.PORT, hostname: cfg.HOST }, (i) => {
    const nets = Object.values(chains).map((c) => `${c.net.name}(${c.net.programId.slice(0, 6)}…, paymaster=${c.paymaster?.kind ?? 'none'})`).join(' ')
    log.info(`klyro server on http://${i.address}:${i.port} networks=[${nets || 'none'}] assistant=${cfg.GROQ_API_KEY ? cfg.GROQ_MODEL : 'off'} mock=${cfg.MOCK ? 'ON' : 'off'} workers=${cfg.WORKERS}`)
  })
  let closing = false
  const shutdown = async (sig: string) => {
    if (closing) return
    closing = true
    log.info({ sig }, 'shutting down')
    server.close()
    await stopWorkers()
    await Promise.allSettled([db.end(), redis.quit()])
    process.exit(0)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}
