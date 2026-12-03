import { Router, type FlatRoute } from './http/router'
import { klyroServer, type Feature } from './nest/server'
import { PublicKey } from '@solana/web3.js'
import type { Ctx, Env } from './context'
import { ApiError } from './lib/errors'
import { limit, requireSession, withNetwork, query } from './lib/http'
import { jsonSafe } from './lib/encoding'
import { authRoutes } from './auth/routes'
import { accountRoutes } from './accounts/routes'
import { relay, relaySchema, getJob, publicJob, reconcileJob } from './relayer/relayer'
import { tickAll } from './workers'
import { body } from './lib/http'
import { resolveName } from './names/names'
import { solPrice } from './prices/prices'
import { legacyFlags, mountLegacy } from './legacy/legacy'
import { assistantRoute } from './assistant/assistant'
import { appKey, sponsorRoutes } from './sponsor/appkeys'
import { ngnRoutes } from './ngn/routes'
import { handleWebhook, liveAdapter } from './ngn/ngn'
import { linqWebhook } from './stellar/cashout'
import { mockNgnRoutes } from './legacy/mock-naira'
import { privacyRoutes } from './privacy'
import { openapi } from './openapi'
import { metrics } from './lib/metrics'
import { safeEqual } from './lib/encoding'
import { paymasterBalance } from './sponsor/sponsor'
import { recoveryRoutes } from './recovery/routes'
import { emailRoutes } from './email/routes'
import { z } from 'zod'
import { stellarRoutes } from './stellar/routes'
import { stellarNet } from './stellar/net'
import { marketRoutes } from './market/market'
import { connectRoutes } from './connect/connect'
import { accessRoutes } from './connect/access'
import { adminRoutes } from './admin/admin'
import { suiRoutes } from './sui/sui'
import { evmRoutes } from './evm/evm'

/* ---------------------------------------------------------------- readiness */

interface NetReady {
  rpc: boolean
  program: boolean
  paymaster: { configured: boolean; kind: string | null; address: string | null; lamports: string | null; ok: boolean }
  relay: boolean
}
let readyCache: { at: number; value: Record<string, NetReady> } | null = null

export async function networkReadiness(ctx: Ctx, force = false) {
  if (!force && readyCache && Date.now() - readyCache.at < 30_000) return readyCache.value
  const out: Record<string, NetReady> = {}
  for (const chain of Object.values(ctx.chains)) {
    if (!chain) continue
    let rpc = false
    let program = false
    try {
      const info = await chain.conn.getAccountInfo(new PublicKey(chain.net.programId), 'confirmed')
      rpc = true
      program = !!info?.executable
    } catch {
      /* rpc down */
    }
    const lamports = rpc ? await paymasterBalance(ctx, chain.net.name) : null
    const ok = lamports !== null && lamports >= ctx.cfg.PAYMASTER_MIN_BALANCE_LAMPORTS
    out[chain.net.name] = {
      rpc,
      program,
      paymaster: { configured: !!chain.paymaster, kind: chain.paymaster?.kind ?? null, address: chain.paymaster?.publicKey.toBase58() ?? null, lamports: lamports?.toString() ?? null, ok },
      relay: rpc && program && ok,
    }
  }
  readyCache = { at: Date.now(), value: out }
  return out
}

async function deps(ctx: Ctx) {
  const db = await ctx.db.query('select 1 from schema_migrations limit 1').then(() => true, () => false)
  const redis = await ctx.redis.ping().then((r) => r === 'PONG', () => false)
  return { db, redis }
}

/* ---------------------------------------------------------------- app */

/** Every route, grouped into features in match order. */
export function routeTable(ctx: Ctx): Feature[] {
  const app = new Router<Env>()

  /** Which features this deployment can actually serve right now (not merely which routes exist). */
  app.get('/health', async (c) => {
    const f = legacyFlags(ctx)
    const nets = await networkReadiness(ctx)
    const relayReady = Object.values(nets).some((n) => n.relay)
    const d = await deps(ctx)
    return c.json({
      ok: true,
      features: { assistant: !!ctx.cfg.GROQ_API_KEY, linq: f.naira || (ctx.cfg.LINQ_ENABLED && !!liveAdapter(ctx)), email: !!ctx.email && d.db, emailGuardian: !!ctx.email && !!ctx.guardians, relay: relayReady && d.db && d.redis, swap: false, accounts: d.db && d.redis && relayReady, contacts: d.db && d.redis, recovery: relayReady && d.db && d.redis },
      mock: { naira: f.naira, email: false, relay: false, swap: false },
      providers: { email: ctx.email?.name ?? null, keyStore: ctx.guardians?.kind ?? null, paymasterSigner: Object.values(nets)[0]?.paymaster.kind ?? null },
      model: ctx.cfg.GROQ_API_KEY ? ctx.cfg.GROQ_MODEL : null,
      networks: Object.fromEntries(Object.entries(nets).map(([k, v]) => [k, { relay: v.relay, program: v.program }])),
      stellar: stellarNet(ctx) ? { network: stellarNet(ctx)!.name, enabled: d.db && d.redis } : null,
    })
  })
  app.get('/v1/health/ready', async (c) => {
    const d = await deps(ctx)
    const nets = await networkReadiness(ctx, true)
    const ok = d.db && d.redis
    return c.json({ ok, ...d, networks: nets }, ok ? 200 : 503)
  })

  const v1 = new Router<Env>()
  v1.get('/price/sol', limit(ctx, 'price', 120, 60), async (c) => c.json(await solPrice(ctx)))
  const spec = openapi()
  v1.get('/openapi.json', (c) => c.json(spec))
  // One pass of every background worker, for serverless hosts (Vercel Cron sends Bearer CRON_SECRET).
  v1.get('/cron/tick', async (c) => {
    const t = ctx.cfg.CRON_SECRET
    const got = (c.req.header('authorization') ?? '').replace(/^Bearer /, '')
    if (!t || !safeEqual(new TextEncoder().encode(got), new TextEncoder().encode(t))) throw new ApiError(401, 'unauthorized', 'The cron tick needs CRON_SECRET.')
    return c.json({ ran: await tickAll(ctx) })
  })
  v1.get('/metrics', async (c) => {
    const t = ctx.cfg.METRICS_TOKEN
    const got = (c.req.header('authorization') ?? '').replace(/^Bearer /, '')
    if (!t || !safeEqual(new TextEncoder().encode(got), new TextEncoder().encode(t))) throw new ApiError(401, 'unauthorized', 'Metrics need the metrics token.')
    const nets = await networkReadiness(ctx)
    for (const [n, v] of Object.entries(nets)) metrics.gauge('paymaster_balance_lamports', Number(v.paymaster.lamports ?? 0), { network: n })
    const g = (await ctx.db.query(`select
        (select count(*) from relay_jobs where status in ('received','reserved','signed','submitted','unknown'))::int as open_jobs,
        (select count(*) from relay_jobs where status = 'unknown')::int as unknown_jobs,
        (select count(*) from relay_jobs where status in ('failed','expired') and created_at > now() - interval '1 hour')::int as failed_1h,
        (select count(*) from relay_jobs where created_at > now() - interval '1 hour')::int as total_1h,
        (select count(*) from notifications where status in ('pending','failed'))::int as pending_notifications,
        (select count(*) from notifications where status = 'dead')::int as dead_notifications,
        (select count(*) from recovery_requests where status in ('pending','executing'))::int as open_recoveries,
        coalesce(extract(epoch from now() - (select max(received_at) from webhook_events)), -1)::int as webhook_lag_seconds`)).rows[0]
    for (const [k, v] of Object.entries(g)) metrics.gauge(k, Number(v))
    metrics.gauge('relay_failure_rate_1h', g.total_1h ? g.failed_1h / g.total_1h : 0)
    return c.text(metrics.render())
  })
  // The one Linq webhook URL, for every chain and order type. Before withNetwork: Linq sends no network.
  v1.post('/webhooks/linq', async (c) => {
    const raw = await c.req.text()
    const legacy = ctx.cfg.LINQ_ENABLED ? liveAdapter(ctx) : null // the older Solana naira rail, only if ever configured
    if (legacy) return c.json(await handleWebhook(ctx, legacy, raw, { signature: c.req.header('x-linq-signature'), timestamp: c.req.header('x-linq-timestamp') }))
    return c.json(await linqWebhook(ctx, raw, c.req.header('x-linq-signature')))
  })
  v1.use('*', withNetwork(ctx))
  v1.get('/protocol', (c) => {
    const n = ctx.chains[c.get('network')]!.net
    return c.json({ network: n.name, programId: n.programId, chainId: n.chainId, rpId: ctx.cfg.WEBAUTHN_RP_ID, usdcMint: n.usdcMint ?? null, domain: 'KLYRO_V1', paymaster: ctx.chains[n.name]!.paymaster?.publicKey.toBase58() ?? null })
  })
  v1.route('/auth', authRoutes(ctx))
  v1.route('/accounts', accountRoutes(ctx))
  v1.route('/recovery', recoveryRoutes(ctx))
  v1.post('/assistant/chat', requireSession(ctx), assistantRoute(ctx))
  v1.route('/', emailRoutes(ctx))
  // Test mode (NAIRA_MOCK) swaps in a stand-in with the same routes and shapes; nothing moves money.
  v1.route('/', legacyFlags(ctx).naira ? mockNgnRoutes(ctx) : ngnRoutes(ctx))
  v1.route('/', privacyRoutes(ctx))
  v1.get('/names/:name', requireSession(ctx), limit(ctx, 'names', 60, 60, 'account'), async (c) => c.json(await resolveName(ctx, c.req.param('name'))))

  v1.route('/sponsor', sponsorRoutes(ctx))
  v1.post('/relay', requireSession(ctx), appKey(ctx), limit(ctx, 'relay', 30, 60, 'account'), async (c) => {
    const input = await body(c, relaySchema)
    const k = c.get('appKey')
    if (k && !k.scopes.includes('relay')) throw new ApiError(403, 'unauthorized', 'This app key lacks the relay scope.')
    const out = await relay(ctx, c.get('session'), input, k ?? undefined, c.get('ipHash'))
    return c.json({ ...publicJob(out.job), replayed: out.replay || undefined }, out.replay ? 200 : 202)
  })
  v1.get('/relay/:id', requireSession(ctx), async (c) => {
    const accountId = c.get('session').accountId
    let j = await getJob(ctx, accountId, c.req.param('id'))
    if (!j) throw new ApiError(404, 'not_found', 'No such relay job for this account.')
    // Serverless hosts run no background relay loop: advance this job while the client polls it.
    if (ctx.cfg.SERVERLESS && ['received', 'reserved', 'signed', 'submitted', 'unknown'].includes(j.status)) {
      await reconcileJob(ctx, j).catch((e) => ctx.log.warn({ job: j!.id, err: (e as Error).message }, 'inline reconcile failed; next poll retries'))
      j = (await getJob(ctx, accountId, j.id)) ?? j
    }
    return c.json(publicJob(j))
  })
  v1.get('/activity', requireSession(ctx), async (c) => {
    const s = c.get('session')
    const q = query(c, z.object({ cursor: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(25) }))
    const { rows } = await ctx.db.query(
      `select id, kind, signature, ix_index, slot, block_time, status, detail, source from activity
        where account_id = $1 and network = $2 and ($3::bigint is null or id < $3) order by id desc limit $4`,
      [s.accountId, s.network, q.cursor ?? null, q.limit],
    )
    return c.json(
      jsonSafe({
        items: rows.map((r) => ({ id: String(r.id), kind: r.kind, signature: r.signature, slot: r.slot, at: r.block_time?.toISOString() ?? null, status: r.status, detail: r.detail })),
        nextCursor: rows.length === q.limit ? String(rows[rows.length - 1].id) : null,
      }),
    )
  })
  // The path the frontend already uses, now with the same session requirement.
  const legacy = new Router<Env>()
  legacy.post('/assistant/chat', withNetwork(ctx), requireSession(ctx), assistantRoute(ctx))
  mountLegacy(legacy, ctx)

  // Mount order is match order: the first route that matches a request serves it.
  // Stellar and market routes pick no Solana network, so they sit outside withNetwork.
  const features: Feature[] = [
    { name: 'Health', routes: app.flatten() },
    { name: 'Stellar', routes: stellarRoutes(ctx).flatten('/v1/stellar') },
    { name: 'Market', routes: marketRoutes(ctx).flatten('/v1/market') },
    { name: 'Admin', routes: adminRoutes(ctx).flatten('/v1/admin') },
    { name: 'ConnectAccess', routes: accessRoutes(ctx).flatten('/v1/connect') },
    { name: 'Connect', routes: connectRoutes(ctx).flatten('/v1/connect') },
    { name: 'Sui', routes: suiRoutes(ctx).flatten('/v1/sui') },
    { name: 'Evm', routes: evmRoutes(ctx).flatten('/v1/evm') },
    ...byArea(v1.flatten('/v1')),
    { name: 'Legacy', routes: legacy.flatten() },
  ]
  return features
}

/** Splits /v1 routes into one feature per area (/v1/auth, /v1/accounts, ...), keeping their order. */
function byArea(routes: FlatRoute[]): Feature[] {
  const out: Feature[] = []
  for (const r of routes) {
    const seg = r.path.split('/')[2] || 'root'
    const name = `V1${seg.replace(/(^|[-_:])(\w)/g, (_, __, ch: string) => ch.toUpperCase()).replace(/\W/g, '')}`
    const last = out[out.length - 1]
    if (last?.name.replace(/_\d+$/, '') === name) last.routes.push(r)
    else {
      const n = out.filter((f) => f.name.replace(/_\d+$/, '') === name).length
      out.push({ name: n ? `${name}_${n}` : name, routes: [r] })
    }
  }
  return out
}

/** The NestJS server for this context. Nothing starts until it is first used. */
export function createApp(ctx: Ctx) {
  return klyroServer(ctx, () => routeTable(ctx))
}
