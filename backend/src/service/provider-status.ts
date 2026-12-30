/**
 * Whether the companies and networks Klyro depends on are answering: Stellar, the naira partner, the coin swap network and
 * Circle. Checked every minute in the background and kept in Redis, so the public status page never makes anyone wait on them.
 *
 * One missed answer is not an outage: a service is `down` after two checks in a row fail, and back after one works. With no
 * recent check it is `unknown`, never "fine". Nothing here switches a payment off; it only tells people.
 */
import type { Ctx } from '../configuration/context'
import { CHAINS, bridgeOff, catalog, oc } from './stellar/bridge'
import { bridgeRoutes } from './stellar/bridge-routes'
import { cashoutOff, linq } from './stellar/cashout'
import { server } from './stellar/core'
import { stellarNet } from './stellar/net'

const KEY = 'providers:status'
const WAIT_MS = 15_000
/** Older than this, the check has stopped running and its answer means nothing. */
const FRESH_MS = 5 * 60_000

export type ServiceId = 'stellar' | 'naira' | 'swaps' | 'circle'
export type ServiceState = 'ok' | 'down' | 'unknown'
interface Kept {
  at: number
  services: Partial<Record<ServiceId, { state: 'ok' | 'down'; since: number; fails: number }>>
}

const SERVICES: { id: ServiceId; name: string; affects: string; on: (ctx: Ctx) => boolean; check: (ctx: Ctx) => Promise<unknown> }[] = [
  { id: 'stellar', name: 'Stellar network', affects: 'Sending, receiving and balances', on: (ctx) => !!stellarNet(ctx), check: (ctx) => server(stellarNet(ctx)!).getLatestLedger() },
  {
    id: 'naira',
    name: 'Naira payments',
    affects: 'Buying with naira and cashing out',
    on: (ctx) => cashoutOff(ctx) === null,
    check: async (ctx) => {
      const { rate } = await linq<{ rate?: number }>(ctx, '/b2b/rate', { auth: false })
      if (typeof rate !== 'number' || !(rate > 0)) throw new Error('No naira rate')
    },
  },
  {
    id: 'swaps',
    name: 'Coin swaps between networks',
    affects: 'Bringing in, sending and cashing out coins on other networks',
    on: (ctx) => bridgeOff(ctx) === null,
    check: async (ctx) => {
      if (!(await oc<unknown[]>(ctx, '/v0/tokens')).length) throw new Error('No coins listed')
    },
  },
  {
    id: 'circle',
    name: 'USDC transfers between networks',
    affects: 'Sending USDC to other networks through Circle',
    on: (ctx) => stellarNet(ctx)?.name === 'mainnet',
    check: async (ctx) => {
      // What it costs to move USDC from Stellar (27) to Base (6): a public read.
      const r = await ctx.fetch('https://iris-api.circle.com/v2/burn/USDC/fees/27/6', { signal: AbortSignal.timeout(WAIT_MS) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
    },
  },
]

const read = async (ctx: Ctx): Promise<Kept | null> => {
  const s = await ctx.redis.get(KEY).catch(() => null)
  return s ? (JSON.parse(s) as Kept) : null
}

async function answers(ctx: Ctx, check: (ctx: Ctx) => Promise<unknown>) {
  let stop: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([check(ctx), new Promise((_, no) => (stop = setTimeout(() => no(new Error(`No answer in ${WAIT_MS / 1000} s`)), WAIT_MS)))])
    return null
  } catch (e) {
    return (e as Error).message.slice(0, 200)
  } finally {
    clearTimeout(stop)
  }
}

export async function providerStatusTick(ctx: Ctx) {
  const before = await read(ctx)
  const now = Date.now()
  const services: Kept['services'] = {}
  await Promise.all(
    SERVICES.filter((s) => s.on(ctx)).map(async (s) => {
      const was = before?.services[s.id]
      const problem = await answers(ctx, s.check)
      const fails = problem ? (was?.fails ?? 0) + 1 : 0
      const state = !problem ? 'ok' : fails >= 2 ? 'down' : (was?.state ?? 'ok')
      services[s.id] = { state, fails, since: was?.state === state ? was.since : now }
      if (state === 'down' && was?.state !== 'down') ctx.log.error({ service: s.id, problem }, 'a provider is down')
      if (state === 'ok' && was?.state === 'down') ctx.log.info({ service: s.id, minutes: Math.round((now - was.since) / 60_000) }, 'a provider is back')
    }),
  )
  await ctx.redis.set(KEY, JSON.stringify({ at: now, services } satisfies Kept), 'EX', 3600)
}

/** Coins the swap network refuses or limits now, in words. Empty when there are none or the list can't be read. */
async function coinNotes(ctx: Ctx) {
  if (bridgeOff(ctx)) return []
  const [routes, list] = await Promise.all([bridgeRoutes(ctx), catalog(ctx).then((c) => c.all, () => [])])
  return list.flatMap((t) => {
    const [i, o] = [routes.in[t.assetId], routes.out[t.assetId]]
    if (!i && !o) return []
    return [{ symbol: t.symbol, network: CHAINS[t.blockchain]?.name ?? t.blockchain, receive: !i?.off, send: !o?.off, minUsd: i?.minUsd ?? null }]
  })
}

/** The public answer. Says what is affected, never why: provider errors stay in the log. */
export async function providerStatus(ctx: Ctx) {
  const kept = await read(ctx)
  const fresh = !!kept && Date.now() - kept.at < FRESH_MS
  const services = SERVICES.filter((s) => s.on(ctx)).map((s) => {
    const k = fresh ? kept.services[s.id] : undefined
    return { id: s.id, name: s.name, affects: s.affects, state: (k?.state ?? 'unknown') as ServiceState, since: k ? new Date(k.since).toISOString() : null }
  })
  const state: ServiceState = services.some((s) => s.state === 'down') ? 'down' : services.some((s) => s.state === 'unknown') ? 'unknown' : 'ok'
  return { state, checkedAt: kept ? new Date(kept.at).toISOString() : null, services, coins: await coinNotes(ctx) }
}
