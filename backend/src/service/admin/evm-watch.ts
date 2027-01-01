/**
 * Watches Klyro's EVM gas money, every 15 minutes: the paymaster's deposit and the relayer's balance on each
 * network. The paymaster's signing key is a hot key, so a leak shows up first as the deposit draining.
 * Alerts go to the error log (Admin lists them) and into the daily summary email.
 */
import type { Ctx } from '../../configuration/context'
import { evmNets, handleOpsGas, paymasterDeposit, publicClient, sponsor } from '../../gateway/evm-wallet'

const KEY = 'evm:watch'
/** Gas of one costly send (it creates the wallet), at its limits: what the paymaster and the relayer must each be able to cover. */
const SEND_GAS = handleOpsGas({ callGasLimit: 200_000n, verificationGasLimit: 700_000n, preVerificationGas: 80_000n })
/** Low when it can't cover this many such sends at today's gas price, on any network. */
const LOW_DEPOSIT_SENDS = 10n
const LOW_RELAYER_SENDS = 3n
export const lowGas = (balance: bigint, maxFeePerGas: bigint, sends: bigint) => balance < SEND_GAS * maxFeePerGas * sends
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
    if (n.userGas) continue // Klyro holds nothing there to watch
    try {
      const [dep, rel, fees] = await Promise.all([n.noPaymaster ? 0n : paymasterDeposit(n, sp.paymaster), publicClient(n).getBalance({ address: sp.signer.address }), publicClient(n).estimateFeesPerGas()])
      if (dep === null) continue
      const price = fees.maxFeePerGas ?? 0n
      const alerts: string[] = []
      const prev = before?.networks.find((x) => x.id === n.id)
      if (!n.noPaymaster && prev && fellFast(BigInt(prev.deposit), dep)) alerts.push(`The ${n.name} paymaster deposit fell from ${prev.deposit} to ${dep} wei since the last check. If you did not withdraw it, rotate the relayer key.`)
      if (!n.noPaymaster && lowGas(dep, price, LOW_DEPOSIT_SENDS)) alerts.push(`The ${n.name} paymaster deposit is low. Sends fail when it reaches zero.`)
      if (lowGas(rel, price, LOW_RELAYER_SENDS)) alerts.push(`The ${n.name} relayer is low on ${n.native.symbol}.`)
      // Logged when it starts, not again every 15 minutes while it lasts. The summary email lists it until it is fixed.
      for (const a of alerts) if (!prev?.alerts.includes(a)) ctx.log.error({ network: n.id }, a)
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
