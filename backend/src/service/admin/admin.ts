/**
 * Klyro Admin: staff routes for running Klyro day to day, under /v1/admin, Bearer ADMIN_TOKEN.
 * Lists what needs attention (merchants, tier-3 identity, deposits, naira orders, apps) and the
 * few actions that need a person: forwarding or resolving a deposit, revoking an app. Reviews of
 * merchants and identity use their existing routes; developer requests live in connect/access.ts.
 */
import { createHash } from 'node:crypto'
import type { Ctx } from '../../configuration/context'
import { safeEqual } from '../../utils/encoding'
import { stellarNet } from '../stellar/net'

export const HORIZON = { mainnet: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' } as const
export const n0 = (r: { rows: { n: number }[] }) => r.rows[0]?.n ?? 0

export async function balances(ctx: Ctx, account: string) {
  const n = stellarNet(ctx)
  if (!n) return null
  // One retry: Horizon blips. Only a 404 means the account really doesn't exist.
  let r: Response | null = null
  for (let i = 0; i < 2 && !(r && (r.ok || r.status === 404)); i++) r = await ctx.fetch(`${HORIZON[n.name]}/accounts/${account}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (r?.status === 404) return { exists: false, xlm: null, usdc: null }
  if (!r?.ok) return { exists: null, xlm: null, usdc: null }
  const j = (await r.json()) as { balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[] }
  return {
    exists: true,
    xlm: j.balances.find((b) => b.asset_type === 'native')?.balance ?? '0',
    usdc: j.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === n.usdcIssuer)?.balance ?? null,
  }
}

/**
 * Who is calling as staff: the ADMIN_TOKEN, or a Klyro wallet on the staff list signed in with its
 * passkey (its Stellar session token). Null when neither.
 */
export async function staffOf(ctx: Ctx, authorization: string | undefined): Promise<{ by: 'token' } | { by: 'wallet'; address: string } | null> {
  const got = (authorization ?? '').replace(/^Bearer /, '')
  if (!got) return null
  const t = ctx.cfg.ADMIN_TOKEN
  if (t && safeEqual(new TextEncoder().encode(got), new TextEncoder().encode(t))) return { by: 'token' }
  const address = await ctx.redis.get(`st:tok:${createHash('sha256').update(got).digest('hex')}`).catch(() => null)
  if (address && (await ctx.db.query('select 1 from staff_wallets where address = $1', [address])).rowCount) return { by: 'wallet', address }
  return null
}
