/**
 * The public transparency page's figures: which contracts run Klyro, what the fee payer holds, how
 * many wallets and payments there are, how naira orders end, and which chains are paused. Totals only,
 * never a person's data, and each on-chain fact comes with what is needed to check it on an explorer.
 */
import type { Ctx } from '../../configuration/context'
import { stellarNet } from './net'
import { view } from './state'
import { lastUpkeep } from './upkeep'

const KEY = 'st:transparency'

export interface Transparency {
  at: string
  network: string
  explorer: string
  factory: string
  accountWasm: string | null
  usdcIssuer: string
  paymaster: { address: string; xlm: string | null; usdc: string | null; checkedAt: string | null }
  rent: { name: string; daysLeft: number | null }[]
  wallets: { total: number; last30d: number }
  payments30d: { confirmed: number; failed: number }
  naira30d: { buys: { delivered: number; refunded: number; failed: number; open: number }; cashouts: { paid: number; refunded: number; failed: number; open: number } }
  paused: { chain: string; network: string; reason: string | null; since: string }[]
}

/** Cached for 5 minutes: it is a public page and every figure here moves slowly. */
export async function transparency(ctx: Ctx): Promise<Transparency | null> {
  const cached = await ctx.redis.get(KEY).catch(() => null)
  if (cached) return JSON.parse(cached) as Transparency
  const n = stellarNet(ctx)
  if (!n) return null
  const one = async <T>(sql: string, args: unknown[] = []) => (await ctx.db.query<T & Record<string, unknown>>(sql, args)).rows[0]
  const [wasm, up, wallets, pay, buys, cash, paused] = await Promise.all([
    ctx.redis.get('st:latestWasm').catch(() => null).then((w) => w ?? view(n, n.factoryId, 'account_wasm').then((h) => Buffer.from(h as Uint8Array).toString('hex'), () => null)),
    lastUpkeep(ctx),
    one<{ total: string; recent: string }>(`select count(*) as total, count(*) filter (where created_at > now() - interval '30 days') as recent from stellar_accounts where network = $1`, [n.name]),
    one<{ ok: string; bad: string }>(`select count(*) filter (where status = 'confirmed') as ok, count(*) filter (where status = 'failed') as bad from stellar_events where kind = 'transfer' and at > now() - interval '30 days'`),
    one<{ delivered: string; refunded: string; failed: string; open: string }>(
      `select count(*) filter (where status = 'delivered') as delivered, count(*) filter (where status = 'refunded') as refunded,
              count(*) filter (where status = 'failed') as failed, count(*) filter (where status in ('processing', 'received', 'refunding')) as open
         from onramp_orders where created_at > now() - interval '30 days'`,
    ),
    one<{ paid: string; refunded: string; failed: string; open: string }>(
      `select count(*) filter (where status = 'success') as paid, count(*) filter (where status = 'refunded') as refunded,
              count(*) filter (where status = 'failed') as failed, count(*) filter (where status in ('deposited', 'processing', 'refund_due', 'refunding')) as open
         from cashout_orders where created_at > now() - interval '30 days'`,
    ),
    ctx.db.query<{ chain: string; network: string; reason: string | null; updated_at: Date }>(`select chain, network, reason, updated_at from chains where not enabled order by chain`),
  ])
  const num = (v: string | undefined) => Number(v ?? 0)
  const t: Transparency = {
    at: new Date().toISOString(),
    network: n.name,
    explorer: n.name === 'mainnet' ? 'https://stellar.expert/explorer/public' : 'https://stellar.expert/explorer/testnet',
    factory: n.factoryId,
    accountWasm: wasm,
    usdcIssuer: n.usdcIssuer,
    paymaster: { address: n.paymaster.publicKey(), xlm: up?.paymaster.xlm ?? null, usdc: up?.paymaster.usdc ?? null, checkedAt: up?.at ?? null },
    rent: (up?.rent ?? []).map((r) => ({ name: r.name, daysLeft: r.daysLeft })),
    wallets: { total: num(wallets?.total), last30d: num(wallets?.recent) },
    payments30d: { confirmed: num(pay?.ok), failed: num(pay?.bad) },
    naira30d: {
      buys: { delivered: num(buys?.delivered), refunded: num(buys?.refunded), failed: num(buys?.failed), open: num(buys?.open) },
      cashouts: { paid: num(cash?.paid), refunded: num(cash?.refunded), failed: num(cash?.failed), open: num(cash?.open) },
    },
    paused: paused.rows.map((r) => ({ chain: r.chain, network: r.network, reason: r.reason, since: r.updated_at.toISOString() })),
  }
  await ctx.redis.set(KEY, JSON.stringify(t), 'EX', 300).catch(() => {})
  return t
}
