/**
 * Keeps a Stellar deployment running, hourly:
 *   - Rent. Every user account renews its own storage when used, but the account WASM code and
 *     the factory are shared: if their rent ran out, no account could run. They are renewed here
 *     (paid by the paymaster) once fewer than STELLAR_RENEW_BELOW_DAYS remain.
 *   - The paymaster. It pays every fee, every new account and refunds, so its XLM and USDC are
 *     checked against STELLAR_PAYMASTER_MIN_XLM / _USDC. Below half the XLM minimum, new account
 *     creation pauses (payments keep working) until it is topped up.
 * The last result is cached for GET /v1/stellar/health.
 */
import { Address } from '@stellar/stellar-sdk'
import { sha256 } from '@noble/hashes/sha2.js'
import type { Ctx } from '../../configuration/context'
import { codeKey, extendTtl, instanceKey, liveUntil, read, server } from './core'
import { stellarNet, tokens, type StellarDeployment } from './net'
import { fromUnits } from './actions'

const LEDGERS_PER_DAY = 17_280 // 5 s ledgers
/** Renew to about 180 days, the network's maximum lifetime for an entry. */
const RENEW_TO = 3_110_400 - 1
const KEY = 'st:upkeep'

export interface Upkeep {
  at: string
  rent: { name: string; daysLeft: number | null; renewed?: string }[]
  paymaster: { address: string; xlm: string; usdc: string; lowXlm: boolean; lowUsdc: boolean; paused: boolean }
}

const addr = (a: string) => new Address(a).toScVal()

/** The account WASM the factory deploys, and the factory's own WASM. */
async function codeHashes(n: StellarDeployment) {
  const account = Buffer.from((await read(n, n.factoryId, 'account_wasm', [])) as Uint8Array)
  const factory = await server(n)
    .getContractWasmByContractId(n.factoryId)
    .then((w) => Buffer.from(sha256(w)))
    .catch(() => null)
  return { account, factory }
}

export async function paymasterFunds(ctx: Ctx, n: StellarDeployment) {
  const t = tokens(n)
  const who = n.paymaster.publicKey()
  // The native balance through the XLM contract: what is spendable is this minus the minimum reserve.
  const [xlm, usdc] = await Promise.all([read(n, t.XLM.contract, 'balance', [addr(who)]).catch(() => 0n), read(n, t.USDC.contract, 'balance', [addr(who)]).catch(() => 0n)])
  const x = Number(BigInt(xlm as bigint)) / 1e7
  const u = Number(BigInt(usdc as bigint)) / 1e7
  return {
    address: who,
    xlm: fromUnits(BigInt(xlm as bigint)),
    usdc: fromUnits(BigInt(usdc as bigint)),
    lowXlm: x < ctx.cfg.STELLAR_PAYMASTER_MIN_XLM,
    lowUsdc: u < ctx.cfg.STELLAR_PAYMASTER_MIN_USDC,
    paused: x < ctx.cfg.STELLAR_PAYMASTER_MIN_XLM / 2,
  }
}
export async function upkeepTick(ctx: Ctx): Promise<Upkeep | null> {
  const n = stellarNet(ctx)
  if (!n) return null
  const hashes = await codeHashes(n)
  const entries = [
    { name: 'account code', key: codeKey(hashes.account) },
    { name: 'factory', key: instanceKey(n.factoryId) },
    ...(hashes.factory ? [{ name: 'factory code', key: codeKey(hashes.factory) }] : []),
  ]

  const { latest, until } = await liveUntil(n, entries.map((e) => e.key))
  const rent: Upkeep['rent'] = []
  const due = entries.filter((_, i) => until[i] === null || (until[i]! - latest) / LEDGERS_PER_DAY < ctx.cfg.STELLAR_RENEW_BELOW_DAYS)
  let renewed: string | undefined
  if (due.length) {
    try {
      const r = await extendTtl(n, due.map((e) => e.key), RENEW_TO)
      renewed = r.hash
      ctx.log.info({ entries: due.map((e) => e.name), tx: r.hash, feeXlm: Number(r.feeCharged) / 1e7 }, 'stellar rent renewed')
    } catch (e) {
      ctx.log.error({ entries: due.map((e) => e.name), err: (e as Error).message }, 'stellar rent renewal failed')
    }
  }
  const after = renewed ? await liveUntil(n, entries.map((e) => e.key)) : { latest, until }
  entries.forEach((e, i) => {
    const u = after.until[i]
    rent.push({ name: e.name, daysLeft: u === null ? null : Math.floor((u - after.latest) / LEDGERS_PER_DAY), ...(renewed && due.includes(e) ? { renewed } : {}) })
  })
  for (const x of rent) if (x.daysLeft === null || x.daysLeft < 14) ctx.log.error({ entry: x.name, daysLeft: x.daysLeft }, 'stellar contract rent is about to run out')

  const paymaster = await paymasterFunds(ctx, n)
  if (paymaster.lowXlm) ctx.log.error({ ...paymaster }, paymaster.paused ? 'stellar paymaster XLM critically low: new accounts paused' : 'stellar paymaster XLM low')
  if (paymaster.lowUsdc) ctx.log.warn({ usdc: paymaster.usdc }, 'stellar paymaster USDC low')
  const out: Upkeep = { at: new Date().toISOString(), rent, paymaster }
  await ctx.redis.set(KEY, JSON.stringify(out), 'EX', 3 * 3600).catch(() => {})
  return out
}

export async function lastUpkeep(ctx: Ctx): Promise<Upkeep | null> {
  const raw = await ctx.redis.get(KEY).catch(() => null)
  return raw ? (JSON.parse(raw) as Upkeep) : null
}
