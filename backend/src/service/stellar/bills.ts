/**
 * Airtime, data, electricity and TV in Nigeria, paid in USDC from a Klyro account on Stellar.
 *
 *   1. POST /bills/orders: the price in USDC (from NGN_PER_USD) and a payment request to
 *      Klyro's settlement account (the paymaster), tied to the order.
 *   2. The user pays that request like any other: review, passkey. The amount and recipient
 *      are enforced, so the order can only be paid exactly.
 *   3. Once paid, Klyro buys the product from the provider. If the provider fails, the USDC
 *      goes straight back to the payer and the order is marked refunded.
 *
 * The browser never talks to the provider: only this server does.
 */
import { tx } from '../../data/db'
import { neverPaid, track } from './payouts'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { textLinkedPhone } from './phones'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../../exception/errors'
import { paymasterTransfer } from './core'
import { refundToWallet } from './deposits'
import { fromUnits, toUnits } from './actions'
import { stellarNet } from './net'

export type Category = 'airtime' | 'data' | 'electricity' | 'tv'
export interface Product {
  id: string
  category: Category
  name: string
  provider: string
  /** Fixed price in naira, or null when the customer picks the amount. */
  amountNgn: number | null
  /** What customerId means for this product. */
  customer: 'phone' | 'meter' | 'smartcard'
}

export interface BillsProvider {
  name: string
  catalog(category: Category): Promise<Product[]>
  /** The customer's name for a meter or smartcard, or null when the number is not valid. */
  verify(p: Product, customerId: string): Promise<string | null>
  /**
   * Buys it. `pending` means the provider finishes later (Linq): status() is then polled.
   * customerRef and amountUsdc are for providers paid in USDC per order.
   */
  purchase(p: Product, o: { orderId: string; customerId: string; amountNgn: number; amountUsdc: string; phone: string; customerRef?: string }): Promise<{ ok: true; ref: string; token?: string; pending?: boolean } | { ok: false; error: string }>
  /** For pending purchases: where the order is now. */
  status?(ref: string, customerRef: string): Promise<{ state: 'pending' } | { state: 'delivered'; token?: string } | { state: 'failed'; error: string }>
  /** Naira per USDC for pricing, when the provider sets it (otherwise NGN_PER_USD). */
  rate?(): Promise<number>
  /** The provider needs the user's verified Linq customer (NIN). */
  needsCustomer?: boolean
}

/* ---------------------------------------------------------------- mock (development) */

const NETWORKS = [
  ['mtn', 'MTN'],
  ['airtel', 'Airtel'],
  ['glo', 'Glo'],
  ['etisalat', '9mobile'],
] as const
const DISCOS = [
  ['ikeja-electric', 'Ikeja Electric (IKEDC)'],
  ['eko-electric', 'Eko Electric (EKEDC)'],
  ['abuja-electric', 'Abuja Electric (AEDC)'],
  ['ibadan-electric', 'Ibadan Electric (IBEDC)'],
  ['portharcourt-electric', 'Port Harcourt Electric (PHED)'],
  ['enugu-electric', 'Enugu Electric (EEDC)'],
  ['kano-electric', 'Kano Electric (KEDCO)'],
] as const

export const mockProvider: BillsProvider = {
  name: 'mock',
  async catalog(category) {
    if (category === 'airtime') return NETWORKS.map(([id, n]) => ({ id, category, name: `${n} airtime`, provider: n, amountNgn: null, customer: 'phone' as const }))
    if (category === 'data')
      return NETWORKS.flatMap(([id, n]) =>
        [
          ['1gb', '1GB, 1 day', 350],
          ['5gb', '5GB, 30 days', 2_000],
          ['15gb', '15GB, 30 days', 5_000],
        ].map(([v, label, amt]) => ({ id: `${id}-data:${v}`, category, name: `${n} ${label}`, provider: n, amountNgn: amt as number, customer: 'phone' as const })),
      )
    if (category === 'electricity') return DISCOS.map(([id, n]) => ({ id: `${id}:prepaid`, category, name: `${n} prepaid`, provider: n, amountNgn: null, customer: 'meter' as const }))
    return [
      { id: 'dstv:compact', category, name: 'DStv Compact', provider: 'DStv', amountNgn: 19_000, customer: 'smartcard' as const },
      { id: 'gotv:max', category, name: 'GOtv Max', provider: 'GOtv', amountNgn: 8_500, customer: 'smartcard' as const },
    ]
  },
  async verify(_p, customerId) {
    return customerId.startsWith('000') ? null : 'ADA OBI (TEST)'
  },
  async purchase(p, o) {
    if (o.customerId.endsWith('999')) return { ok: false, error: 'The provider could not deliver (test number ending 999).' }
    const token = p.category === 'electricity' ? Array.from(randomBytes(10), (b) => String(b % 100).padStart(2, '0')).join('').replace(/(\d{4})(?=\d)/g, '$1-') : undefined
    return { ok: true, ref: `MOCK-${o.orderId}`, token }
  },
}

/* ---------------------------------------------------------------- VTpass */

/** VTpass (vtpass.com). Written from VTpass's API documentation; not yet run against their live API. */
export function vtpassProvider(ctx: Ctx): BillsProvider {
  const base = ctx.cfg.VTPASS_BASE_URL.replace(/\/$/, '')
  const get = async (path: string) => {
    const r = await ctx.fetch(`${base}${path}`, { headers: { 'api-key': ctx.cfg.VTPASS_API_KEY!, 'public-key': ctx.cfg.VTPASS_PUBLIC_KEY! }, signal: AbortSignal.timeout(20_000) })
    if (!r.ok) throw unavailable('The bills provider is not answering.', 'bills_unavailable')
    return r.json() as Promise<Record<string, any>>
  }
  const post = async (path: string, b: Record<string, unknown>) => {
    const r = await ctx.fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'api-key': ctx.cfg.VTPASS_API_KEY!, 'secret-key': ctx.cfg.VTPASS_SECRET_KEY! }, body: JSON.stringify(b), signal: AbortSignal.timeout(45_000) })
    return r.json() as Promise<Record<string, any>>
  }
  const split = (id: string) => {
    const [serviceID, variation] = id.split(':')
    return { serviceID, variation }
  }
  return {
    name: 'vtpass',
    async catalog(category) {
      if (category === 'airtime' || category === 'electricity') return mockProvider.catalog(category)
      const services = category === 'data' ? NETWORKS.map(([id, n]) => [`${id}-data`, n] as const) : ([['dstv', 'DStv'], ['gotv', 'GOtv'], ['startimes', 'StarTimes']] as const)
      const out: Product[] = []
      for (const [serviceID, provider] of services) {
        const j = await get(`/api/service-variations?serviceID=${serviceID}`)
        for (const v of (j.content?.varations ?? j.content?.variations ?? []) as { variation_code: string; name: string; variation_amount: string }[])
          out.push({ id: `${serviceID}:${v.variation_code}`, category, name: v.name, provider, amountNgn: Math.round(Number(v.variation_amount)), customer: category === 'data' ? 'phone' : 'smartcard' })
      }
      return out
    },
    async verify(p, customerId) {
      if (p.customer === 'phone') return /^0[789][01]\d{8}$/.test(customerId) ? customerId : null
      const { serviceID, variation } = split(p.id)
      const j = await post('/api/merchant-verify', { billersCode: customerId, serviceID, ...(p.category === 'electricity' ? { type: variation } : {}) })
      return j.content?.Customer_Name ?? null
    },
    async purchase(p, o) {
      const { serviceID, variation } = split(p.id)
      // VTpass request ids start with the Lagos time as YYYYMMDDHHmm.
      const lagos = new Date(Date.now() + 3600_000).toISOString().replace(/\D/g, '').slice(0, 12)
      const j = await post('/api/pay', {
        request_id: `${lagos}${o.orderId.replace(/[^A-Za-z0-9]/g, '')}`,
        serviceID,
        billersCode: o.customerId,
        ...(p.category === 'electricity' ? { variation_code: variation } : variation ? { variation_code: variation } : {}),
        amount: o.amountNgn,
        phone: o.phone,
      })
      const status = j.content?.transactions?.status
      if (j.code === '000' && (status === 'delivered' || status === 'successful'))
        return { ok: true, ref: String(j.content.transactions.transactionId ?? j.requestId), token: j.purchased_code ?? j.mainToken ?? j.token ?? undefined }
      return { ok: false, error: j.response_description ?? `Provider status ${status ?? j.code}` }
    },
  }
}

/* ---------------------------------------------------------------- Linq */

const LINQ_NETWORKS = [
  ['mtn', 'MTN'],
  ['airtel', 'Airtel'],
  ['glo', 'Glo'],
  ['9mobile', '9mobile'],
] as const

/**
 * Linq B2B bills (POST /b2b/bills/pay), paid in Stellar USDC. Airtime only for now: Linq has not
 * yet documented the fields for data, electricity and TV, nor lists of plans and discos.
 * Klyro holds the user's USDC (paid to the paymaster), opens the Linq order with the paymaster as
 * refund address, sends the USDC to Linq's deposit wallet, then polls until Linq says completed.
 */
export function linqBillsProvider(ctx: Ctx): BillsProvider {
  const linqCall = async <T>(path: string, init?: { method?: string; body?: unknown; auth?: boolean }) => (await import('./cashout')).linq<T>(ctx, path, init)
  return {
    name: 'linq',
    needsCustomer: true,
    async catalog(category) {
      if (category !== 'airtime') return []
      return LINQ_NETWORKS.map(([id, n]) => ({ id: `linq-airtime:${n}`, category, name: `${n} airtime`, provider: n, amountNgn: null, customer: 'phone' as const }))
    },
    async verify(_p, customerId) {
      return /^0[789][01]\d{8}$/.test(customerId) ? customerId : null
    },
    async rate() {
      const r = await linqCall<{ rate?: number }>('/b2b/rate', { auth: false })
      if (typeof r.rate !== 'number' || r.rate < 100 || r.rate > 100_000) throw unavailable('The naira rate is not available right now.', 'bills_unavailable')
      return r.rate
    },
    async purchase(p, o) {
      const n = stellarNet(ctx)
      if (!n || !o.customerRef) return { ok: false, error: 'Verify your identity for naira payments first.' }
      const usdc = Number(o.amountUsdc)
      // Linq pays amountReceived × rate: this rate makes that exactly the naira the user bought.
      const rate = Math.floor((o.amountNgn / usdc) * 10_000) / 10_000
      let order: { id?: string; wallet?: string }
      try {
        order = await linqCall('/b2b/bills/pay', {
          method: 'POST',
          body: { customerRef: o.customerRef, billCategory: p.category, provider: p.provider, customerId: o.customerId, amountNgn: o.amountNgn, amountStableCoin: usdc, rate, refundAddress: n.paymaster.publicKey() },
        })
      } catch (e) {
        return { ok: false, error: (e as Error).message.slice(0, 200) }
      }
      if (!order.id || !order.wallet || !/^G[A-Z2-7]{55}$/.test(order.wallet)) return { ok: false, error: 'The bills provider did not return a deposit address.' }
      try {
        await paymasterTransfer(n, n.usdcSac, order.wallet, toUnits(o.amountUsdc), await track(ctx, `bill-fund:${o.orderId}`))
      } catch (e) {
        // It may have reached Linq: refunding now could pay twice. Treat the bill as placed, and let the status check
        // end it (delivered, or failed and refunded once Linq says so).
        if (!(await neverPaid(ctx, `bill-fund:${o.orderId}`).catch(() => false))) return { ok: true, ref: order.id, pending: true }
        // Nothing reached Linq: its order times out on its own.
        return { ok: false, error: `Could not fund the bill: ${(e as Error).message.slice(0, 150)}` }
      }
      return { ok: true, ref: order.id, pending: true }
    },
    async status(ref, customerRef) {
      const s = await linqCall<{ status?: string; description?: string }>(`/b2b/bills/status?customerRef=${encodeURIComponent(customerRef)}&orderId=${encodeURIComponent(ref)}`)
      // Linq's states are raw strings. 'completed' is success; a completed bill then moves on to
      // 'Settled in treasury' once Linq sweeps the deposit, so that is success too (bills checked
      // after the sweep would otherwise wait forever).
      if (s.status === 'completed' || s.status === 'Settled in treasury') return { state: 'delivered' }
      if (s.status === 'failed' || s.status === 'refunded' || s.status === 'timeout: no deposit received') return { state: 'failed', error: s.description || `The provider could not deliver (${s.status}).` }
      return { state: 'pending' }
    },
  }
}

export function billsProvider(ctx: Ctx): BillsProvider | null {
  if (ctx.cfg.BILLS_PROVIDER === 'linq') return linqBillsProvider(ctx)
  if (ctx.cfg.BILLS_PROVIDER === 'vtpass') return vtpassProvider(ctx)
  if (ctx.cfg.BILLS_PROVIDER === 'mock') return mockProvider
  return null
}

export async function findProduct(p: BillsProvider, id: string) {
  for (const c of ['airtime', 'data', 'electricity', 'tv'] as Category[]) {
    const hit = (await p.catalog(c)).find((x) => x.id === id)
    if (hit) return hit
  }
  return null
}

/** What a bill costs, after checking the product, the amount and the customer's number. Shared by the app and Connect. */
export async function priceBill(ctx: Ctx, i: { productId: string; customerId: string; amountNgn?: number }) {
  const provider = billsProvider(ctx)
  if (!provider || !stellarNet(ctx)) throw unavailable('Bills are not enabled on this deployment.', 'not_configured')
  const product = await findProduct(provider, i.productId)
  if (!product) throw notFound('No such product.')
  const amountNgn = product.amountNgn ?? i.amountNgn
  if (!amountNgn) throw bad('Enter an amount.')
  if (provider.name === 'linq' && (amountNgn < 100 || amountNgn > 50_000)) throw bad('Airtime is ₦100 to ₦50,000.')
  return { provider, product, amountNgn, ...(await billUsdc(ctx, provider, amountNgn)) }
}

/** Refuses a customer number the provider does not know. */
export async function checkCustomer(p: BillsProvider, product: Product, customerId: string) {
  const name = await p.verify(product, customerId)
  if (!name) throw new ApiError(422, 'invalid_customer', product.customer === 'meter' ? 'That meter number was not found.' : product.customer === 'smartcard' ? 'That smartcard number was not found.' : 'That phone number is not valid.')
  return name
}

/** Naira to USDC at the provider's rate, rounded up to the cent. */
async function billUsdc(ctx: Ctx, p: BillsProvider, amountNgn: number) {
  const rate = p.rate ? await p.rate() : ctx.cfg.NGN_PER_USD
  return { rate, amountUsdc: (Math.ceil((amountNgn / rate) * 100) / 100).toFixed(2) }
}

/** NGN -> USDC at NGN_PER_USD, rounded up to the cent. */
export const ngnToUsdc = (ctx: Ctx, ngn: number) => (Math.ceil((ngn / ctx.cfg.NGN_PER_USD) * 100) / 100).toFixed(2)

/* ---------------------------------------------------------------- fulfilment */

/** Called when a payment request is paid. Buys the bill, or refunds the USDC. */
/** An electricity token, texted to the wallet's linked number so it can be typed into the meter without opening Klyro. */
async function textToken(ctx: Ctx, o: Record<string, any>, token: string) {
  // Paid by an app's own deposit: the app shows its user the token.
  if (o.deposit_tx) return
  return textLinkedPhone(ctx, o.paid_by ?? o.address, `Klyro: your ${o.product_name} token for meter ${o.customer_id} (N${Number(o.amount_ngn).toLocaleString()}) is ${token}`)
}

export async function fulfilBill(ctx: Ctx, requestId: string, payer: string) {
  const { rows } = await ctx.db.query(`update bill_orders set status = 'paid', paid_by = $2, updated_at = now() where request_id = $1 and status = 'awaiting_payment' returning *`, [requestId, payer])
  const o = rows[0]
  if (!o) return null
  const r = await buyBill(ctx, o)
  if (o.app_id) await import('../connect/bills').then((m) => m.tellBills(ctx, o.id))
  return r
}

/** The Linq customer a bill is bought for: the wallet's own, or the app's customer. */
async function linqCustomer(ctx: Ctx, o: Record<string, any>): Promise<string | undefined> {
  const { rows } = o.app_id
    ? await ctx.db.query('select coalesce(shared_ref, linq_ref) as ref from connect_naira_customers where app_id = $1 and customer_ref = $2 and verified_at is not null', [o.app_id, o.app_customer_ref])
    : await ctx.db.query('select customer_ref as ref from linq_customers where address = $1 and verified_at is not null', [o.address])
  return rows[0]?.ref
}

/** What was paid for a bill, and goes back if it fails. A deposit from an app brought Klyro's fee as well. */
export const billPaid = (o: Record<string, any>) => toUnits(o.amount_usdc) + (o.deposit_tx && o.fee_usdc ? toUnits(o.fee_usdc) : 0n)

/** Buys a bill that was just claimed as paid, or refunds it. Call once per bill. */
export async function buyBill(ctx: Ctx, o: Record<string, any>) {
  const p = billsProvider(ctx)
  const product = p ? await findProduct(p, o.product_id) : null
  const customerRef = p?.needsCustomer ? await linqCustomer(ctx, o) : undefined
  let result: Awaited<ReturnType<BillsProvider['purchase']>>
  try {
    result =
      p && product
        ? await p.purchase(product, { orderId: o.id, customerId: o.customer_id, amountNgn: o.amount_ngn, amountUsdc: o.amount_usdc, customerRef, phone: o.category === 'airtime' || o.category === 'data' ? o.customer_id : '08000000000' })
        : { ok: false, error: 'Bills are not available right now.' }
  } catch (e) {
    result = { ok: false, error: (e as Error).message.slice(0, 200) }
  }
  if (result.ok && result.pending) {
    // Paid to the provider; the bills worker finishes it.
    await ctx.db.query(`update bill_orders set provider_ref = $2, updated_at = now() where id = $1`, [o.id, result.ref])
    return { status: 'processing' as const }
  }
  if (result.ok) {
    await ctx.db.query(`update bill_orders set status = 'delivered', token = $2, provider_ref = $3, updated_at = now() where id = $1`, [o.id, result.token ?? null, result.ref])
    if (result.token) await textToken(ctx, o, result.token)
    return { status: 'delivered' as const, token: result.token ?? null }
  }
  return refundBill(ctx, o, result.error)
}

/** The bill failed: send the USDC back to whoever paid (the settlement account holds it). */
async function refundBill(ctx: Ctx, o: Record<string, any>, error: string) {
  const claim = await tx(ctx.db, async (c) => {
    const { rowCount } = await c.query(`update bill_orders set status = 'failed', error = $2, updated_at = now() where id = $1 and status = 'paid'`, [o.id, error])
    return rowCount ? track(ctx, `bill-refund:${o.id}`, c) : null
  })
  if (!claim) return { status: 'failed' as const, error } // someone else already handled it
  const n = stellarNet(ctx)!
  try {
    const r = await refundToWallet(ctx, n, n.usdcSac, o.paid_by ?? o.address, billPaid(o), claim)
    await ctx.db.query(`update bill_orders set status = 'refunded', refund_tx = $2, updated_at = now() where id = $1`, [o.id, r.hash])
    await ctx.db.query(`update payment_requests set status = 'refunded' where id = $1`, [o.request_id])
    return { status: 'refunded' as const, error }
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'bill refund failed; healTick retries it')
    return { status: 'failed' as const, error }
  }
}

/**
 * Closes bills that were never paid. A day's grace after the request lapsed, and never while a payment
 * is on its way or has arrived.
 */
async function expireUnpaid(ctx: Ctx) {
  await ctx.db.query(
    `update bill_orders b set status = 'expired', error = 'Never paid, so nothing was charged.', updated_at = now()
       from payment_requests r
      where r.id = b.request_id and b.status = 'awaiting_payment' and r.status not in ('paid', 'pending') and r.expires_at < now() - (case when b.app_id is null then interval '1 day' else interval '10 minutes' end)`,
  )
}

/** Finishes bills the provider completes later (Linq): delivered, or refunded when it fails. */
export async function billsTick(ctx: Ctx) {
  await expireUnpaid(ctx)
  // A paid bill nobody can finish by itself (the provider never answered, or its reference was never saved): tell staff.
  await ctx.db.query(
    `update bill_orders set error = 'This bill has been waiting for over a day. Klyro support is checking it by hand; your money is safe.', updated_at = now()
      where status = 'paid' and error is null and created_at < now() - interval '1 day'`,
  )
  await import('../connect/bills').then((m) => m.tellBills(ctx))
  const p = billsProvider(ctx)
  if (!p?.status) return
  const { rows } = await ctx.db.query(
    `select b.*, case when b.app_id is null then c.customer_ref else coalesce(k.shared_ref, k.linq_ref) end as customer_ref from bill_orders b
       left join linq_customers c on c.address = b.address
       left join connect_naira_customers k on k.app_id = b.app_id and k.customer_ref = b.app_customer_ref
     where b.status = 'paid' and b.provider_ref is not null order by b.updated_at limit 20`,
  )
  for (const o of rows) {
    // Whose timeline shows it. An app's own deposit is nobody's: the app hears by webhook.
    const who = o.app_id ? (o.deposit_tx ? null : o.paid_by) : o.address
    try {
      const s = await p.status(o.provider_ref, o.customer_ref ?? '')
      if (s.state === 'delivered') {
        const { rowCount } = await ctx.db.query(`update bill_orders set status = 'delivered', token = $2, error = null, updated_at = now() where id = $1 and status = 'paid'`, [o.id, s.token ?? null])
        if (rowCount && who) await ctx.db.query(`insert into stellar_events (address, kind, title, detail, status) values ($1, 'bill', $2, $3, 'confirmed')`, [who, `${o.product_name} delivered: ₦${Number(o.amount_ngn).toLocaleString()}`, JSON.stringify({ orderId: o.id })])
        if (rowCount && s.token) await textToken(ctx, o, s.token)
      } else if (s.state === 'failed') {
        const r = await refundBill(ctx, o, s.error)
        if (who) await ctx.db.query(`insert into stellar_events (address, kind, title, detail, status) values ($1, 'bill', $2, $3, 'failed')`, [who, r.status === 'refunded' ? `${o.product_name} failed; ${fromUnits(billPaid(o))} USDC refunded` : `${o.product_name} failed: ${s.error}`, JSON.stringify({ orderId: o.id, error: s.error })])
      } else {
        await ctx.db.query(`update bill_orders set updated_at = now() where id = $1`, [o.id])
      }
    } catch (e) {
      ctx.log.warn({ order: o.id, err: (e as Error).message }, 'bill status check failed')
    }
  }
  if (rows.some((o) => o.app_id)) await import('../connect/bills').then((m) => m.tellBills(ctx))
}

/* ---------------------------------------------------------------- routes */

export const category = z.enum(['airtime', 'data', 'electricity', 'tv'])

