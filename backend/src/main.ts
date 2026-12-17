/** Starts the server: config, context, HTTP, and the background workers when WORKERS is on. Shuts all of it down cleanly. */
import { loadConfig } from './configuration/config'
import { buildCtx } from './configuration/bootstrap'
import { log } from './utils/log'
import { startLogSink } from './data/log-sink'
import { createApp } from './app'
import { startWorkers } from './service/workers'
import { migrationStatus } from './data/expected-migrations'

export async function main() {
  const cfg = loadConfig()
  const ctx = await buildCtx(cfg)
  const { db, redis, chains } = ctx
  const app = createApp(ctx)
  const stopLogSink = startLogSink(db)
  const stopWorkers = cfg.WORKERS ? startWorkers(ctx) : async () => {}
  const server = await app.listen(cfg.PORT, cfg.HOST)
  const nets = Object.values(chains).map((c) => `${c.net.name}(${c.net.programId.slice(0, 6)}…, paymaster=${c.paymaster?.kind ?? 'none'})`).join(' ')
  log.info(`klyro server (NestJS) on http://${cfg.HOST}:${cfg.PORT} networks=[${nets || 'none'}] mock=${cfg.MOCK ? 'ON' : 'off'} workers=${cfg.WORKERS}`)
  // A release that starts on an older schema fails in odd places: say so loudly at the start.
  const mig = await migrationStatus(db)
  if (mig?.missing.length) log.error({ missing: mig.missing }, 'DATABASE IS BEHIND THIS RELEASE: migrations not applied')
  let closing = false
  const shutdown = async (sig: string) => {
    if (closing) return
    closing = true
    log.info({ sig }, 'shutting down')
    server.close()
    await app.close()
    await stopWorkers()
    await stopLogSink()
    await Promise.allSettled([db.end(), redis.quit()])
    process.exit(0)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}
