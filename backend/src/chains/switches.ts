/**
 * Kill switches (migration 054). Read on every prepare and submit, cached briefly per process so a busy
 * chain costs no query per request. A switch takes effect on every instance within SWITCH_CACHE_MS.
 */
import type { Ctx } from '../configuration/context'
import { unavailable } from '../exception/errors'

export const SWITCH_CACHE_MS = 10_000

export interface Switch {
  enabled: boolean
  reason: string | null
  updatedBy: string | null
  updatedAt: Date | null
}

let cache: { at: number; rows: Map<string, Switch> } | null = null

export async function switches(ctx: Ctx): Promise<Map<string, Switch>> {
  if (cache && Date.now() - cache.at < SWITCH_CACHE_MS) return cache.rows
  const { rows } = await ctx.db.query<{ chain: string; network: string; enabled: boolean; reason: string | null; updated_by: string | null; updated_at: Date }>('select chain, network, enabled, reason, updated_by, updated_at from chains')
  const m = new Map(rows.map((r) => [`${r.chain}:${r.network}`, { enabled: r.enabled, reason: r.reason, updatedBy: r.updated_by, updatedAt: r.updated_at }]))
  cache = { at: Date.now(), rows: m }
  return m
}

export const forgetSwitches = () => {
  cache = null
}

export async function switchOf(ctx: Ctx, chain: string, network: string): Promise<Switch> {
  return (await switches(ctx)).get(`${chain}:${network}`) ?? { enabled: true, reason: null, updatedBy: null, updatedAt: null }
}

/** Refuses when staff paused the chain. Called before anything is built or sent on it. */
export async function assertChainEnabled(ctx: Ctx, chain: string, network: string) {
  const s = await switchOf(ctx, chain, network)
  if (!s.enabled) throw unavailable(`Klyro has paused ${chain} for now${s.reason ? `: ${s.reason}` : ''}. Your funds there are safe; try again later.`, 'chain_paused')
}

export async function setSwitch(ctx: Ctx, chain: string, network: string, enabled: boolean, reason: string | null, by: string) {
  await ctx.db.query(
    `insert into chains (chain, network, enabled, reason, updated_by) values ($1, $2, $3, $4, $5)
     on conflict (chain, network) do update set enabled = excluded.enabled, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = now()`,
    [chain, network, enabled, reason, by],
  )
  forgetSwitches()
}
