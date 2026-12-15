/**
 * Watches Klyro's EVM gas money, every 15 minutes: the paymaster's deposit and the relayer's balance on each
 * network. The paymaster's signing key is a hot key, so a leak shows up first as the deposit draining.
 * Alerts go to the error log (Admin lists them) and into the daily summary email.
 */
import type { Ctx } from '../../configuration/context'
import { evmNets, paymasterDeposit, publicClient, sponsor } from '../../gateway/evm-wallet'

const KEY = 'evm:watch'
/** Under this the paymaster may not pay for the next sends (ETH networks). */
export const LOW_DEPOSIT_WEI = 2_500_000_000_000_000n
export const LOW_RELAYER_WEI = 1_000_000_000_000_000n
/** A fall of this share, and at least this much, since the last look. Normal sends cost cents. */
const FALL_SHARE = 25n
const FALL_MIN_WEI = 2_000_000_000_000_000n

/** True when the deposit dropped by far more than sends explain. */
export function fellFast(prev: bigint, now: bigint) {
  const fall = prev - now
  return fall > 0n && fall >= FALL_MIN_WEI && fall * 100n >= prev * FALL_SHARE
}

export interface EvmWatch {
  at: string
  networks: { id: string; name: string; symbol: string; deposit: string; relayer: string; alerts: string[] }[]
}

export async function evmWatchTick(ctx: Ctx): Promise<EvmWatch | null> {
  const sp = ctx.cfg.EVM_WALLETS_ENABLED ? sponsor(ctx) : null
  if (!sp) return null
  const before = JSON.parse((await ctx.redis.get(KEY)) ?? 'null') as EvmWatch | null
  const networks: EvmWatch['networks'] = []
  for (const n of evmNets(ctx)) {
    try {
      const [dep, rel] = await Promise.all([paymasterDeposit(n, sp.paymaster), publicClient(n).getBalance({ address: sp.signer.address })])
      if (dep === null) continue
      const eth = n.native.symbol === 'ETH'
      const alerts: string[] = []
      const prev = before?.networks.find((x) => x.id === n.id)
      if (prev && fellFast(BigInt(prev.deposit), dep)) alerts.push(`The ${n.name} paymaster deposit fell from ${prev.deposit} to ${dep} wei since the last check. If you did not withdraw it, rotate the relayer key.`)
      if (eth && dep < LOW_DEPOSIT_WEI) alerts.push(`The ${n.name} paymaster deposit is low. Sends fail when it reaches zero.`)
      if (eth && rel < LOW_RELAYER_WEI) alerts.push(`The ${n.name} relayer is low on ETH.`)
      for (const a of alerts) ctx.log.error({ network: n.id }, a)
      networks.push({ id: n.id, name: n.name, symbol: n.native.symbol, deposit: dep.toString(), relayer: rel.toString(), alerts })
    } catch (e) {
      ctx.log.warn({ network: n.id, err: (e as Error).message }, 'evm watch could not read a network')
    }
  }
  const out = { at: new Date().toISOString(), networks }
  await ctx.redis.set(KEY, JSON.stringify(out), 'EX', 3 * 3600).catch(() => {})
  return out
}

export async function lastEvmWatch(ctx: Ctx): Promise<EvmWatch | null> {
  const raw = await ctx.redis.get(KEY).catch(() => null)
  return raw ? (JSON.parse(raw) as EvmWatch) : null
}
