/**
 * Klyro Connect: lets other apps use Klyro accounts.
 *
 *   Developer dashboard (signed-in Klyro account): apps, API keys (shown once, stored hashed),
 *   allowed origins for the popup, webhook URL, usage and an estimate of Klyro's fees.
 *   Server API (x-klyro-key): payment requests that notify the app's webhook, message
 *   verification. The popup flow (/connect in the web app) handles connect, pay, sign and
 *   session requests; it only answers origins the app registered.
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { bad, unavailable } from '../../exception/errors'
import { sha256 } from '../../utils/encoding'
import { findKlyroWallet } from '../stellar/klyro-payouts'
import { memoRequired } from '../stellar/memo-required'
import { stellarNet, tokens } from '../stellar/net'
import { accountExists } from '../stellar/wallet'

/**
 * What Klyro takes, always from inside the payment itself: a share of each payment to an app (below), and a share
 * of the USDC on naira in and out (STELLAR_ONRAMP_FEE_BPS, STELLAR_CASHOUT_FEE_BPS). Developers keep no balance
 * with Klyro and top nothing up. API calls are free.
 */
export const PRICING = { paymentFeeBps: 50 }
export const TX_METRICS = ['payment', 'naira_order', 'naira_payout', 'klyro_payout'] as const

/** Transactions made through the app this month (UTC). */
export const monthTransactions = async (ctx: Ctx, appId: string) =>
  Number(
    (await ctx.db.query(`select coalesce(sum(count), 0) as n from dev_usage where app_id = $1 and metric = any($2) and day >= date_trunc('month', now() at time zone 'utc')::date`, [appId, TX_METRICS])).rows[0].n,
  )

export const monthCalls = async (ctx: Ctx, appId: string) =>
  Number(
    (await ctx.db.query(`select coalesce(sum(count), 0) as n from dev_usage where app_id = $1 and metric = 'call' and day >= date_trunc('month', now() at time zone 'utc')::date`, [appId])).rows[0].n,
  )

export const hashKey = (k: string) => createHash('sha256').update(k).digest('hex')
export const origin = z.string().regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i, 'an origin like https://game.example')

/** Counts one use of an app, for its dashboard. Nothing is charged here. */
export async function meter(ctx: Ctx, appId: string, metric: string, amount = 0) {
  await ctx.db.query(
    `insert into dev_usage (app_id, day, metric, count, amount) values ($1, (now() at time zone 'utc')::date, $2, 1, $3)
     on conflict (app_id, day, metric) do update set count = dev_usage.count + 1, amount = dev_usage.amount + excluded.amount`,
    [appId, metric, amount],
  )
}

/** The app an API key belongs to (set by ConnectKeyGuard). */
export type DevApp = { id: string; owner: string; webhook_url: string | null; webhook_secret: string; scope?: 'full' | 'read' }

/** The message a Klyro account signs for an app: bound to the app, so it can't be replayed elsewhere. */
export const messageChallenge = (appId: string, message: string) => sha256(`KLYRO_MESSAGE_V1\napp:${appId}\n${message}`)

/** Whether USDC can reach a Stellar address: a G account needs a trustline, a contract does not. `unknown`: Horizon did not answer. */
export async function takesUsdc(ctx: Ctx, address: string): Promise<'yes' | 'no_account' | 'no_trustline' | 'unknown'> {
  const n = stellarNet(ctx)
  if (!n || address.startsWith('C')) return 'yes'
  const horizon = n.name === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'
  const r = await ctx.fetch(`${horizon}/accounts/${address}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (r?.status === 404) return 'no_account'
  const j = r?.ok ? ((await r.json().catch(() => null)) as { balances?: { asset_code?: string; asset_issuer?: string }[] } | null) : null
  if (!j?.balances) return 'unknown'
  return j.balances.some((b) => b.asset_code === 'USDC' && b.asset_issuer === n.usdcIssuer) ? 'yes' : 'no_trustline'
}

/** Refuses an address USDC could not be paid to, before anyone relies on it. */
export async function checkSettlement(ctx: Ctx, address: string) {
  const n = stellarNet(ctx)
  if (n && address.startsWith('C')) {
    const ours = [n.factoryId, ...Object.values(tokens(n)).map((x) => x.contract)]
    const known = !ours.includes(address) && ((await findKlyroWallet(ctx, n.name, address)) || (await accountExists(n, address)))
    if (!known) throw bad('That is not a Stellar wallet that can hold USDC. Check the address.', 'bad_address')
  }
  const memo = n ? await memoRequired(ctx, n, [address]) : {}
  if (address in memo) throw bad(`That address belongs to ${memo[address] || 'an exchange'} and needs a memo, which Klyro can't send. The money could be lost. Use a wallet address.`, 'bad_address')
  const t = await takesUsdc(ctx, address)
  if (t === 'no_account') throw bad('That Stellar account does not exist yet. Fund it and add a USDC trustline first.', 'no_trustline')
  if (t === 'no_trustline') throw bad('That account has no USDC trustline, so USDC payouts would fail. Add one first.', 'no_trustline')
  if (t === 'unknown') throw unavailable('Stellar did not answer, so that address could not be checked. Try again shortly.')
}

/** Dashboard routes, mounted inside /v1/stellar behind the passkey sign-in. */

/** Public and API-key routes under /v1/connect. */

