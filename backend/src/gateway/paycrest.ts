/**
 * Paycrest Sender API v2 (https://docs.paycrest.io): naira rates, banks, account names, and
 * payment orders in both directions, settled in USDC on Base.
 *
 *   offramp: Klyro sends USDC on Base to the order's receiveAddress; Paycrest pays the bank account.
 *   onramp:  the customer pays naira into the order's bank account; Paycrest sends USDC on Base.
 *
 * Paycrest runs on mainnet only: every order moves real money. Auth is the API-Key header; the
 * API secret only signs webhooks (HMAC-SHA256 of the raw body, hex, X-Paycrest-Signature).
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Ctx } from '../configuration/context'
import { ApiError, unavailable } from '../exception/errors'

export const PAYCREST_NETWORK = 'base'
export const PAYCREST_TOKEN = 'USDC'

export type PaycrestStatus = 'initiated' | 'deposited' | 'pending' | 'fulfilling' | 'fulfilled' | 'validated' | 'settling' | 'settled' | 'cancelled' | 'refunding' | 'refunded' | 'expired'

export interface PaycrestOrder {
  id: string
  status: PaycrestStatus
  direction?: 'offramp' | 'onramp'
  amount: string
  amountPaid?: string
  amountReturned?: string
  rate: string
  senderFee?: string
  transactionFee?: string
  reference?: string
  txHash?: string | null
  statusDetail?: string
  refundReason?: string
  paymentReference?: string | null
  providerAccount?: {
    // offramp
    network?: string
    receiveAddress?: string
    amountToTransfer?: string
    memo?: string
    // onramp
    institution?: string
    accountIdentifier?: string
    accountName?: string
    currency?: string
    validUntil?: string
  }
}

/** Null when Paycrest is usable, else why not. */
export function paycrestOff(ctx: Ctx): string | null {
  if (!ctx.cfg.PAYCREST_ENABLED || !ctx.cfg.PAYCREST_API_KEY || !ctx.cfg.PAYCREST_API_SECRET) return 'Naira payments are not enabled on this deployment.'
  return null
}

const RETRY_MS = [1_000, 3_000]

/** One call to Paycrest. Reads retry on 5xx; writes are sent once. */
export async function paycrest<T>(ctx: Ctx, path: string, init?: { method?: 'GET' | 'POST'; body?: unknown; auth?: boolean }): Promise<T> {
  const method = init?.method ?? 'GET'
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
  if (init?.auth !== false) headers['API-Key'] = ctx.cfg.PAYCREST_API_KEY ?? ''
  const tries = method === 'GET' || path === '/v2/verify-account' ? RETRY_MS.length + 1 : 1
  let r: Response | null = null
  for (let i = 0; i < tries; i++) {
    if (i > 0) await new Promise((x) => setTimeout(x, RETRY_MS[i - 1]))
    r = await ctx
      .fetch(`${ctx.cfg.PAYCREST_API_URL.replace(/\/$/, '')}${path}`, { method, headers, body: init?.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(30_000) })
      .catch(() => null)
    if (r && r.status < 500) break
  }
  if (!r) throw unavailable('The naira payment provider is not answering. Try again shortly.', 'naira_unavailable')
  const j = (await r.json().catch(() => null)) as { status?: string; message?: string; data?: unknown } | null
  if (!r.ok || !j || j.status === 'error') {
    const detail = Array.isArray(j?.data) ? (j!.data as { message?: string }[]).map((d) => d.message).filter(Boolean).join('; ') : typeof (j?.data as { message?: string })?.message === 'string' ? (j!.data as { message: string }).message : ''
    // Paycrest often repeats its message in data.message: say it once.
    const msg = [...new Set([j?.message, detail].filter(Boolean))].join(': ').slice(0, 240) || `HTTP ${r.status}`
    if (r.status === 401 || r.status === 403) ctx.log.error({ status: r.status, msg }, 'Paycrest refused the request')
    // The account itself can't trade (inactive, suspended, KYB): pause naira so nobody pays into a
    // cash-out that can only be refunded. Lifts by itself; the next refusal sets it again.
    if (/inactive|suspend|cannot create orders|not (?:yet )?(?:approved|verified)|kyb/i.test(msg)) {
      ctx.log.error({ status: r.status, msg }, 'Paycrest account cannot trade; naira paused')
      await ctx.redis.set(PAUSE_KEY, msg, 'EX', 15 * 60).catch(() => {})
    }
    throw new ApiError(r.status >= 500 || r.status === 401 || r.status === 403 || !j ? 503 : r.status === 429 ? 429 : 422, 'naira_refused', `The naira payment provider refused this: ${msg}`)
  }
  return j.data as T
}

/** Naira per USDC. `side`: 'sell' for cash-out (USDC → NGN), 'buy' for buying USDC with naira. */
export async function paycrestRate(ctx: Ctx, side: 'buy' | 'sell', usdc: number) {
  const amount = Math.max(1, Math.round(usdc * 100) / 100)
  // Token first, then fiat, in both directions (checked against the live API: NGN first is refused).
  const d = await paycrest<Record<'buy' | 'sell', { rate?: string; providerIds?: string[] } | undefined>>(ctx, `/v2/rates/${PAYCREST_NETWORK}/${PAYCREST_TOKEN}/${amount}/NGN?side=${side}`, { auth: false })
  const q = d?.[side]
  const rate = Number(q?.rate)
  if (!Number.isFinite(rate) || rate < 100 || rate > 100_000) throw unavailable('The naira rate is not available right now.', 'naira_unavailable')
  return { rate, providerIds: q?.providerIds ?? [] }
}

let banksCache: { at: number; list: { name: string; code: string }[] } | null = null
/** Nigerian banks and wallets Paycrest pays to. `code` is Paycrest's institution code. */
export async function paycrestBanks(ctx: Ctx) {
  if (banksCache && Date.now() - banksCache.at < 24 * 3600_000) return banksCache.list
  const d = await paycrest<{ name?: unknown; code?: unknown; type?: unknown; available?: unknown }[]>(ctx, '/v2/institutions/NGN', { auth: false })
  const list = (Array.isArray(d) ? d : [])
    .filter((b) => typeof b.name === 'string' && typeof b.code === 'string' && /^[A-Z0-9]{4,12}$/.test(b.code) && b.available !== false)
    .map((b) => ({ name: b.name as string, code: b.code as string }))
    .sort((a, b) => a.name.localeCompare(b.name))
  if (!list.length) throw unavailable('The bank list is not available right now.', 'naira_unavailable')
  banksCache = { at: Date.now(), list }
  return list
}

/** The name on a bank account, or null when the bank confirms the account but gives no name. */
export async function paycrestAccountName(ctx: Ctx, institution: string, accountNumber: string): Promise<string | null> {
  const name = await paycrest<string>(ctx, '/v2/verify-account', { method: 'POST', body: { institution, accountIdentifier: accountNumber } })
  return typeof name === 'string' && name.trim() && name.trim() !== 'OK' ? name.trim() : null
}

/** USDC on Base → naira in a bank account. Klyro then sends `providerAccount.amountToTransfer` USDC to `receiveAddress`. */
const PAUSE_KEY = 'paycrest:paused'
/**
 * Why naira is paused right now (Paycrest refused Klyro's account), or null. Checked before anyone
 * pays, so a cash-out never starts while Paycrest won't take orders.
 */
export async function paycrestPaused(ctx: Ctx): Promise<string | null> {
  const why = await ctx.redis.get(PAUSE_KEY).catch(() => null)
  return why ? 'Naira payments are paused for a short while. Your money is safe; try again later.' : null
}

export function paycrestOfframp(ctx: Ctx, o: { amountNgn: string; reference: string; refundAddress: string; bank: { institution: string; accountNumber: string; accountName: string }; memo: string }) {
  return paycrest<PaycrestOrder>(ctx, '/v2/sender/orders', {
    method: 'POST',
    body: {
      // Priced in naira so the bank receives exactly what the user was quoted; Paycrest works out the USDC.
      amount: o.amountNgn,
      amountIn: 'fiat',
      reference: o.reference,
      senderFee: '0',
      source: { type: 'crypto', currency: PAYCREST_TOKEN, network: PAYCREST_NETWORK, refundAddress: o.refundAddress },
      destination: { type: 'fiat', currency: 'NGN', recipient: { institution: o.bank.institution, accountIdentifier: o.bank.accountNumber, accountName: o.bank.accountName, memo: o.memo } },
    },
  })
}

export interface OnrampKyc {
  fullName: string
  birthDate: string
  idType: 'BVN' | 'NIN'
  idNumber: string
  email?: string
  phone?: string
}

/** Naira → USDC on Base at `deliverTo`. The customer pays `providerAccount` from a bank account in their own name. */
export function paycrestOnramp(ctx: Ctx, o: { amountUsdc: string; reference: string; deliverTo: string; refund: { institution: string; accountNumber: string; accountName: string }; kyc: OnrampKyc }) {
  return paycrest<PaycrestOrder>(ctx, '/v2/sender/orders', {
    method: 'POST',
    body: {
      amount: o.amountUsdc,
      amountIn: 'crypto',
      reference: o.reference,
      senderFee: '0',
      source: {
        type: 'fiat',
        currency: 'NGN',
        refundAccount: { institution: o.refund.institution, accountIdentifier: o.refund.accountNumber, accountName: o.refund.accountName },
        kyc: {
          entityType: 'person',
          personDetails: { fullName: o.kyc.fullName, birthDate: o.kyc.birthDate, ...(o.kyc.email ? { email: o.kyc.email } : {}), ...(o.kyc.phone ? { phone: o.kyc.phone } : {}) },
          idDocument: { type: o.kyc.idType === 'BVN' ? 'BVN' : 'nationalID', number: o.kyc.idNumber, issuerCountry: 'NG' },
        },
      },
      destination: { type: 'crypto', currency: PAYCREST_TOKEN, recipient: { address: o.deliverTo, network: PAYCREST_NETWORK } },
    },
  })
}

export const paycrestOrder = (ctx: Ctx, id: string) => paycrest<PaycrestOrder>(ctx, `/v2/sender/orders/${encodeURIComponent(id)}`)

/** True when `signature` is Paycrest's HMAC-SHA256 (hex) of the raw body under the API secret. */
export function paycrestSignatureOk(secret: string, raw: string | Buffer, signature: string | undefined) {
  if (!signature || !secret) return false
  const want = createHmac('sha256', secret).update(raw).digest('hex')
  const got = signature.trim().toLowerCase()
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
}
