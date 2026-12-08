/**
 * Buying USDC with naira for a Klyro account on Stellar, through Paycrest (settled on Base) and
 * Circle CCTP.
 *
 *   1. Once per account: a naira profile (naira_profiles). Paycrest needs the buyer's legal name,
 *      date of birth and BVN or NIN on every order, plus a refund bank account in the same name.
 *      The name is the one the bank holds for that account. The ID and account number are sealed.
 *   2. POST /accounts/:address/onramp: a Paycrest order for an amount of USDC, delivered to
 *      Klyro's Base wallet. Paycrest answers with a bank account to pay and the exact naira.
 *   3. Paycrest settles: the Base wallet burns the USDC less Klyro's fee over CCTP, with Circle's
 *      CctpForwarder on Stellar as recipient and the account in the hook. Once Circle attests,
 *      the paymaster calls mint_and_forward and the USDC lands in the account.
 *
 * Paycrest sells stablecoins only: buying XLM waits for a swap step (Soroswap).
 * Mainnet only, every order moves real money. Off unless PAYCREST_ENABLED=1, the keys, a Base
 * settlement key, Stellar mainnet, and STELLAR_ONRAMP_ENABLED is not 0.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { baseWallet, notSent } from '../../gateway/base'
import { paycrestOnramp, paycrestOrder, paycrestRate, type OnrampKyc, type PaycrestStatus } from '../../gateway/paycrest'
import { completeToStellar, sendToStellar, toCctp, toStellar } from '../cctp/cctp'
import { fromUnits, toUnits } from './actions'
import { stellarNet } from './net'
import { banks, cashoutOff, dec, verifyBank } from './cashout'
import { hash } from './kyc'
import { namesMatch } from './names'
import { decryptSecret, encryptSecret } from './secrets'

export type OnrampAsset = 'USDC'
type Status = 'awaiting_payment' | 'processing' | 'received' | 'delivered' | 'failed' | 'expired' | 'refunding' | 'refunded'
const FINAL = new Set<Status>(['delivered', 'failed', 'expired', 'refunded'])

export function onrampOff(ctx: Ctx): string | null {
  const why = cashoutOff(ctx)
  if (why) return why.replace('Cash-out to a bank', 'Buying with naira').replace('Cash-out runs', 'Buying with naira runs')
  if (!ctx.cfg.STELLAR_ONRAMP_ENABLED) return 'Buying with naira is not enabled on this deployment.'
  return null
}

/** Klyro's fee on `usdc` delivered, in base units. */
const feeUnits = (ctx: Ctx, usdc: bigint) => (usdc * BigInt(ctx.cfg.STELLAR_ONRAMP_FEE_BPS)) / 10_000n

export function publicOrder(o: Record<string, any>) {
  return {
    id: o.id,
    asset: 'USDC' as OnrampAsset,
    amountUsdc: o.amount_usdc,
    feeUsdc: o.fee_usdc,
    deliverUsdc: o.deliver_usdc,
    amountNgn: o.amount_ngn,
    rate: o.rate,
    payTo: { bank: o.pay_bank, accountNumber: o.pay_account, accountName: o.pay_account_name },
    expiresAt: o.expires_at,
    status: o.status as Status,
    deliveredTx: o.delivered_tx && o.delivered_tx !== 'sending' ? o.delivered_tx : null,
    error: o.error,
    createdAt: o.created_at,
  }
}

// ---------------------------------------------------------------- naira profile

export interface NairaProfileInput {
  birthDate: string
  idType: 'BVN' | 'NIN'
  idNumber: string
  /** The full name as it is on the BVN or NIN. */
  idName: string
  bankCode: string
  accountNumber: string
  email?: string
  phone?: string
}
interface Sealed {
  birthDate: string
  idNumber: string
  bankCode: string
  accountNumber: string
  email?: string
  phone?: string
}

/** A profile as its owner sees it: nothing that identifies them beyond last four digits. */
export const publicProfile = (p: Record<string, any> | undefined) =>
  p ? { fullName: p.full_name, idType: p.id_type, idLast4: p.id_last4, refundBank: p.refund_bank, refundAccountLast4: p.refund_last4, verified: true, nameMatches: p.name_match !== false } : null

/**
 * Saves the naira profile for `key` (a wallet address, or app:<id>:<customerRef> for a Connect
 * customer). The legal name is the one the bank holds for the refund account. One BVN or NIN
 * serves one profile.
 */
export async function saveProfile(ctx: Ctx, key: string, i: NairaProfileInput) {
  const age = (Date.now() - Date.parse(i.birthDate)) / (365.25 * 86400_000)
  if (!Number.isFinite(age) || age < 18 || age > 120) throw bad('You must be 18 or older to buy with naira.', 'too_young')
  const idHash = hash(ctx, i.idType.toLowerCase(), i.idNumber)
  const taken = (await ctx.db.query('select 1 from naira_profiles where id_hash = $1 and address <> $2', [idHash, key])).rowCount
  if (taken) throw new ApiError(409, 'kyc_in_use', `That ${i.idType} is already used by another Klyro account.`)
  const bank = (await banks(ctx)).find((b) => b.code === i.bankCode)
  if (!bank) throw bad('Choose a bank from the list.')
  const fullName = await verifyBank(ctx, i.bankCode, i.accountNumber)
  // No paid BVN/NIN lookup: the person types the name on their ID, and a mismatch with the bank's
  // name flags the profile for review (it does not block them).
  const match = namesMatch(i.idName, fullName)
  const sealed: Sealed = { birthDate: i.birthDate, idNumber: i.idNumber, bankCode: i.bankCode, accountNumber: i.accountNumber, email: i.email, phone: i.phone }
  const { rows } = await ctx.db
    .query(
      `insert into naira_profiles (address, full_name, id_type, id_last4, id_hash, refund_bank, refund_last4, sealed, id_name, name_match, flagged_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, case when $10 then null else now() end)
       on conflict (address) do update set full_name = $2, id_type = $3, id_last4 = $4, id_hash = $5, refund_bank = $6, refund_last4 = $7, sealed = $8,
         id_name = $9, name_match = $10, flagged_at = case when $10 then null else coalesce(naira_profiles.flagged_at, now()) end, updated_at = now() returning *`,
      [key, fullName, i.idType, i.idNumber.slice(-4), idHash, bank.name, i.accountNumber.slice(-4), encryptSecret(ctx, JSON.stringify(sealed)), i.idName, match],
    )
    .catch((e) => {
      if ((e as { code?: string }).code === '23505') throw new ApiError(409, 'kyc_in_use', `That ${i.idType} is already used by another Klyro account.`)
      throw e
    })
  return rows[0]
}

export async function loadProfile(ctx: Ctx, key: string) {
  return (await ctx.db.query('select * from naira_profiles where address = $1', [key])).rows[0] as Record<string, any> | undefined
}

// ---------------------------------------------------------------- orders

/** Paycrest's status → order status; null leaves the order as it is. */
function next(s: PaycrestStatus): Status | null {
  if (s === 'settled') return 'received'
  if (s === 'pending' || s === 'fulfilling' || s === 'fulfilled' || s === 'validated' || s === 'settling' || s === 'deposited') return 'processing'
  if (s === 'expired') return 'expired'
  if (s === 'cancelled') return 'failed'
  if (s === 'refunding') return 'refunding'
  if (s === 'refunded') return 'refunded'
  return null
}

const set = async (ctx: Ctx, id: string, cols: Record<string, unknown>, where = '') => {
  const keys = Object.keys(cols)
  const { rows } = await ctx.db.query(`update onramp_orders set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 ${where} returning *`, [id, ...keys.map((k) => cols[k])])
  return rows[0] as Record<string, any> | undefined
}

/** Reads Paycrest's view of an order, then delivers the USDC over CCTP once it has settled on Base. */
export async function refresh(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  const before = o.status
  const after = await advance(ctx, o)
  if (after.app_id && after.status !== before) await notifyApp(ctx, after).catch((e) => ctx.log.warn({ order: after.id, err: (e as Error).message }, 'app webhook enqueue failed'))
  return after
}

async function advance(ctx: Ctx, o: Record<string, any>): Promise<Record<string, any>> {
  if (FINAL.has(o.status)) return o
  if (['awaiting_payment', 'processing', 'refunding'].includes(o.status) && o.paycrest_order_id) {
    const p = await paycrestOrder(ctx, o.paycrest_order_id)
    const to = next(p.status)
    if (to !== null || p.status !== o.paycrest_status) {
      const error = p.refundReason === 'payer_mismatch' ? 'The naira came from a bank account in another name, so it was sent back. Pay from your own account.' : null
      o = (await set(ctx, o.id, { status: to ?? o.status, paycrest_status: p.status, ...(error ? { error } : {}) }, `and status in ('awaiting_payment', 'processing', 'refunding')`)) ?? o
    }
  }
  if (o.status === 'received') return deliver(ctx, o)
  return o
}

/** Burns the order's USDC (less Klyro's fee) on Base to the account, then mints it on Stellar. Each step is claimed once. */
async function deliver(ctx: Ctx, o: Record<string, any>) {
  const n = stellarNet(ctx)
  const w = baseWallet(ctx)
  if (!n || !w) return o
  if (!o.bridge_tx) {
    const units = toCctp(toUnits(o.deliver_usdc))
    // Paycrest says settled; make sure the USDC is really on Base before sending it on.
    if ((await w.usdcBalance()) < units) {
      if (!o.error && Date.now() - new Date(o.updated_at).getTime() > 2 * 3600_000)
        return (await set(ctx, o.id, { error: `Paycrest reports this order settled, but Klyro's Base wallet holds less than ${o.deliver_usdc} USDC. Check the wallet and deliver by hand.` }, `and error is null`)) ?? o
      return o
    }
    const claimed = await set(ctx, o.id, { bridge_tx: 'sending' }, `and bridge_tx is null and status = 'received'`)
    if (!claimed) return o
    try {
      return (await set(ctx, o.id, { bridge_tx: await sendToStellar(w, n, units, o.address), error: null })) ?? o
    } catch (e) {
      if (notSent(e)) {
        ctx.log.warn({ order: o.id, err: (e as Error).message }, 'onramp burn on Base not sent; retrying')
        return (await set(ctx, o.id, { bridge_tx: null, error: `sending from Base will retry: ${(e as Error).message.slice(0, 200)}` })) ?? o
      }
      // Unknown whether the burn went out: a person checks before anything is sent again.
      ctx.log.error({ order: o.id, err: (e as Error).message }, 'onramp burn on Base failed; needs a manual check')
      return (await set(ctx, o.id, { error: `sending from Base failed: ${(e as Error).message.slice(0, 200)}` })) ?? o
    }
  }
  if (o.bridge_tx === 'sending' || o.delivered_tx) return o
  const claimed = await set(ctx, o.id, { delivered_tx: 'sending' }, `and delivered_tx is null`)
  if (!claimed) return o
  try {
    const done = await completeToStellar(ctx, n, o.bridge_tx)
    if (!done) return (await set(ctx, o.id, { delivered_tx: null })) ?? o
    return (await set(ctx, o.id, { status: 'delivered', delivered_tx: done.hash, deliver_usdc: fromUnits(done.stellarUnits), error: null })) ?? o
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'onramp mint on Stellar failed; needs a manual check')
    return (await set(ctx, o.id, { error: `minting on Stellar failed: ${(e as Error).message.slice(0, 200)}` })) ?? o
  }
}

/** Follows open orders (worker). */
export async function onrampTick(ctx: Ctx) {
  if (onrampOff(ctx)) return
  const { rows } = await ctx.db.query(
    `select * from onramp_orders
      where paycrest_order_id is not null and (status in ('awaiting_payment', 'processing', 'refunding') or (status = 'received' and (bridge_tx is null or bridge_tx <> 'sending') and delivered_tx is null))
      order by updated_at limit 20`,
  )
  for (const o of rows) await refresh(ctx, o).catch((e) => ctx.log.warn({ order: o.id, err: (e as Error).message }, 'onramp refresh failed'))
}

/** For the Paycrest webhook: the onramp order with this Paycrest order ID, refreshed. True when found. */
export async function onrampWebhook(ctx: Ctx, paycrestId: string) {
  const { rows } = await ctx.db.query('select * from onramp_orders where paycrest_order_id = $1', [paycrestId])
  if (!rows[0]) return false
  if (!onrampOff(ctx)) await refresh(ctx, rows[0]).catch((e) => ctx.log.warn({ order: rows[0].id, err: (e as Error).message }, 'onramp webhook refresh failed'))
  return true
}

/**
 * Opens a naira purchase for the holder of `profileKey`'s profile: Paycrest shows a bank account to
 * pay, settles USDC on Base, and Klyro sends it (less its fee) to `deliverTo` on Stellar. For a
 * Connect app's order, appId, metadata and the app's idempotency key ride along.
 */
export async function openOrder(ctx: Ctx, o: { profileKey: string; amountNgn: number; deliverTo: string; appId?: string; appCustomerRef?: string; metadata?: unknown; idempotencyKey?: string }) {
  const n = stellarNet(ctx)!
  const w = baseWallet(ctx)!
  const profile = await loadProfile(ctx, o.profileKey)
  if (!profile) throw new ApiError(400, 'customer_not_verified', 'Add your details before buying with naira.')
  const s = JSON.parse(decryptSecret(ctx, profile.sealed)) as Sealed
  const { rate } = await onrampQuote(ctx, o.amountNgn)
  // Whole cents of USDC the naira buys at this rate (rounded down: never promise more).
  const usdc = toUnits((Math.floor((o.amountNgn / rate) * 100) / 100).toFixed(2))
  if (usdc <= 0n) throw bad('That amount is too small.')
  const fee = feeUnits(ctx, usdc)
  // CCTP carries 6 decimals; keep the delivery whole in them.
  const deliver = toStellar(toCctp(usdc - fee))
  const id = `onr_${randomToken(8)}`
  const kyc: OnrampKyc = { fullName: profile.full_name, birthDate: s.birthDate, idType: profile.id_type, idNumber: s.idNumber, email: s.email, phone: s.phone }
  // Not retried: a retry could open a second order.
  const p = await paycrestOnramp(ctx, { amountUsdc: fromUnits(usdc), reference: id, deliverTo: w.address, refund: { institution: s.bankCode, accountNumber: s.accountNumber, accountName: profile.full_name }, kyc })
  const pa = p.providerAccount
  if (!p.id || !pa?.accountIdentifier || !pa.amountToTransfer || (pa.currency && pa.currency !== 'NGN')) throw unavailable('The naira provider answered with an order Klyro cannot use.', 'onramp_unavailable')
  const bankName = pa.institution ? ((await banks(ctx).catch(() => [])).find((b) => b.code === pa.institution)?.name ?? pa.institution) : 'Bank'
  const expires = pa.validUntil && !Number.isNaN(Date.parse(pa.validUntil)) ? new Date(pa.validUntil) : new Date(Date.now() + 30 * 60_000)
  const { rows } = await ctx.db.query(
    `insert into onramp_orders (id, address, network, customer_ref, paycrest_order_id, paycrest_status, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, app_id, metadata, idempotency_key, app_customer_ref, asset)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'USDC') returning *`,
    [id, o.deliverTo, n.name, o.profileKey, p.id, p.status, fromUnits(usdc), fromUnits(usdc - deliver), fromUnits(deliver), dec(pa.amountToTransfer, 2), dec(p.rate ?? rate, 2), bankName, pa.accountIdentifier, pa.accountName ?? 'Paycrest', expires, o.appId ?? null, o.metadata === undefined ? null : JSON.stringify(o.metadata), o.idempotencyKey ?? null, o.appCustomerRef ?? null],
  )
  return rows[0]
}

/** Tells a Connect app its naira order changed (signed webhook, retried by the webhook worker). */
async function notifyApp(ctx: Ctx, o: Record<string, any>) {
  const { rows } = await ctx.db.query('select webhook_url, webhook_secret from dev_apps where id = $1 and revoked_at is null', [o.app_id])
  const app = rows[0]
  if (!app?.webhook_url) return
  const { enqueueWebhook } = await import('./webhooks')
  await enqueueWebhook(ctx, app.webhook_url, app.webhook_secret, `naira.order.${o.status}`, { ...appOrder(o) })
}

/** An order as a Connect app sees it. */
export function appOrder(o: Record<string, any>) {
  const { payTo, ...rest } = publicOrder(o)
  return { ...rest, customerRef: o.app_customer_ref ?? null, settleTo: o.address, payTo, metadata: o.metadata ?? null }
}

/**
 * Paycrest's naira per USDC for buying `amountNgn`' worth. For a preview (`cached`), a slow or
 * failed lookup falls back to the last good rate from the past 15 minutes; an order always prices live.
 */
export async function onrampQuote(ctx: Ctx, amountNgn = 10_000, { cached = false } = {}) {
  const KEY = 'onramp:rate'
  try {
    const q = await paycrestRate(ctx, 'buy', amountNgn / 1500)
    await ctx.redis.set(KEY, String(q.rate), 'EX', 900).catch(() => {})
    return q
  } catch (e) {
    if (!cached) throw e
    const last = Number(await ctx.redis.get(KEY).catch(() => null))
    if (last > 0) return { rate: last, providerIds: [] as string[] }
    throw e
  }
}

/** Naira per USDC (a number), for previews and Connect. */
export const onrampRate = async (ctx: Ctx, opts: { cached?: boolean } = {}) => (await onrampQuote(ctx, 10_000, opts)).rate
