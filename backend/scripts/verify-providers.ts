/**
 * Live, read-only provider checks: Jupiter price and the SPL Name Service on mainnet RPC.
 * Sends only public identifiers (the SOL mint, a public .sol name). Nothing user-specific.
 *   npx tsx scripts/verify-providers.ts [name.sol]
 */
import { loadConfig } from '../src/configuration/config'
import { buildCtx } from '../src/configuration/bootstrap'
import { solPrice } from '../src/gateway/prices'
import { resolveName } from '../src/service/names/names'

const cfg = loadConfig({ ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://localhost/klyro_dev', LOG_LEVEL: 'silent' })
const ctx = await buildCtx(cfg, { email: null })
await ctx.redis.del('price:sol', `name:${(process.argv[2] ?? 'bonfida').replace(/\.sol$/, '')}`).catch(() => {})
const out: Record<string, unknown> = { at: new Date().toISOString() }
try {
  out.jupiter = await solPrice(ctx)
} catch (e) {
  out.jupiter = { error: (e as Error).message, code: (e as { code?: string }).code }
}
try {
  out.sns = await resolveName(ctx, process.argv[2] ?? 'bonfida.sol', { fresh: true })
} catch (e) {
  out.sns = { error: (e as Error).message, code: (e as { code?: string }).code }
}
console.log(JSON.stringify(out, null, 2))
await ctx.db.end()
await ctx.redis.quit()
