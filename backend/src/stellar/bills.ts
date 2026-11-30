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
import { randomBytes } from 'node:crypto'
import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { Ctx } from '../context'
import { ApiError, bad, notFound, unavailable } from '../lib/errors'
import { body, query } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { randomToken } from '../lib/encoding'
import { paymasterTransfer } from './core'
import { toUnits } from './actions'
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
  purchase(p: Product, o: { orderId: string; customerId: string; amountNgn: number; phone: string }): Promise<{ ok: true; ref: string; token?: string } | { ok: false; error: string }>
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

export function billsProvider(ctx: Ctx): BillsProvider | null {
  if (ctx.cfg.BILLS_PROVIDER === 'vtpass') return vtpassProvider(ctx)
  if (ctx.cfg.BILLS_PROVIDER === 'mock') return mockProvider
  return null
}

async function findProduct(p: BillsProvider, id: string) {
  for (const c of ['airtime', 'data', 'electricity', 'tv'] as Category[]) {
    const hit = (await p.catalog(c)).find((x) => x.id === id)
    if (hit) return hit
  }
  return null
}

/** NGN -> USDC at NGN_PER_USD, rounded up to the cent. */
export const ngnToUsdc = (ctx: Ctx, ngn: number) => (Math.ceil((ngn / ctx.cfg.NGN_PER_USD) * 100) / 100).toFixed(2)

/* ---------------------------------------------------------------- fulfilment */

/** Called when a payment request is paid. Buys the bill, or refunds the USDC. */
export async function fulfilBill(ctx: Ctx, requestId: string, payer: string) {
  const { rows } = await ctx.db.query(`update bill_orders set status = 'paid', paid_by = $2, updated_at = now() where request_id = $1 and status = 'awaiting_payment' returning *`, [requestId, payer])
  const o = rows[0]
  if (!o) return null
  const p = billsProvider(ctx)
  const product = p ? await findProduct(p, o.product_id) : null
  let result: Awaited<ReturnType<BillsProvider['purchase']>>
  try {
    result = p && product ? await p.purchase(product, { orderId: o.id, customerId: o.customer_id, amountNgn: o.amount_ngn, phone: o.category === 'airtime' || o.category === 'data' ? o.customer_id : '08000000000' }) : { ok: false, error: 'Bills are not available right now.' }
  } catch (e) {
    result = { ok: false, error: (e as Error).message.slice(0, 200) }
  }
  if (result.ok) {
    await ctx.db.query(`update bill_orders set status = 'delivered', token = $2, provider_ref = $3, updated_at = now() where id = $1`, [o.id, result.token ?? null, result.ref])
    return { status: 'delivered', token: result.token ?? null }
  }
  // Refund: the USDC is in the settlement account; send it straight back.
  await ctx.db.query(`update bill_orders set status = 'failed', error = $2, updated_at = now() where id = $1`, [o.id, result.error])
  const n = stellarNet(ctx)!
  try {
    const r = await paymasterTransfer(n, n.usdcSac, payer, toUnits(o.amount_usdc))
    await ctx.db.query(`update bill_orders set status = 'refunded', refund_tx = $2, updated_at = now() where id = $1`, [o.id, r.hash])
    await ctx.db.query(`update payment_requests set status = 'refunded' where id = $1`, [requestId])
    return { status: 'refunded', error: result.error }
  } catch (e) {
    ctx.log.error({ order: o.id, err: (e as Error).message }, 'bill refund failed; needs manual refund')
    return { status: 'failed', error: result.error }
  }
}

/* ---------------------------------------------------------------- routes */

const category = z.enum(['airtime', 'data', 'electricity', 'tv'])

export function billsRoutes(ctx: Ctx, requireStellar: MiddlewareHandler, record: (address: string, title: string, detail: unknown) => Promise<void>) {
  const r = new Hono<{ Variables: { stellarAddress: string; ipHash: string } }>()
  const provider = () => {
    const p = billsProvider(ctx)
    if (!p || !stellarNet(ctx)) throw unavailable('Bills are not enabled on this deployment.', 'not_configured')
    return p
  }

  r.get('/bills/catalog', async (c) => {
    const q = query(c, z.object({ category }))
    const p = provider()
    const items = await p.catalog(q.category)
    return c.json({ provider: p.name, ngnPerUsd: ctx.cfg.NGN_PER_USD, items })
  })

  r.post('/bills/verify', async (c) => {
    await rateLimit(ctx.redis, `bills:v:${c.get('ipHash')}`, 30, 60)
    const i = await body(c, z.object({ productId: z.string().max(80), customerId: z.string().regex(/^[0-9-]{6,20}$/) }))
    const p = provider()
    const product = await findProduct(p, i.productId)
    if (!product) throw notFound('No such product.')
    const name = await p.verify(product, i.customerId)
    if (!name) throw new ApiError(422, 'invalid_customer', product.customer === 'meter' ? 'That meter number was not found.' : product.customer === 'smartcard' ? 'That smartcard number was not found.' : 'That phone number is not valid.')
    return c.json({ name })
  })

  r.post('/accounts/:address/bills', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    await rateLimit(ctx.redis, `bills:o:${address}`, 20, 3600)
    const i = await body(c, z.object({ productId: z.string().max(80), customerId: z.string().regex(/^[0-9-]{6,20}$/), amountNgn: z.number().int().min(50).max(500_000).optional() }))
    const p = provider()
    const n = stellarNet(ctx)!
    const product = await findProduct(p, i.productId)
    if (!product) throw notFound('No such product.')
    const amountNgn = product.amountNgn ?? i.amountNgn
    if (!amountNgn) throw bad('Enter an amount.')
    if (product.customer !== 'phone' && !(await p.verify(product, i.customerId))) throw new ApiError(422, 'invalid_customer', 'That customer number was not found.')
    const amountUsdc = ngnToUsdc(ctx, amountNgn)
    const id = `bill_${randomToken(8)}`
    const requestId = randomToken(9)
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ($1,$2,$3,'USDC',$4,$5, now() + interval '30 minutes')`, [
      requestId,
      n.name,
      n.paymaster.publicKey(),
      amountUsdc,
      `Klyro bill ${id}`, // never the phone or meter number: requests to an address are listable
    ])
    await ctx.db.query(`insert into bill_orders (id, address, request_id, category, product_id, product_name, customer_id, amount_ngn, amount_usdc) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
      id,
      address,
      requestId,
      product.category,
      product.id,
      product.name,
      i.customerId,
      amountNgn,
      amountUsdc,
    ])
    await record(address, `Bill started: ${product.name}, ₦${amountNgn.toLocaleString()}`, { orderId: id, amountUsdc })
    return c.json({ orderId: id, requestId, to: n.paymaster.publicKey(), amountUsdc, amountNgn, product }, 201)
  })

  r.get('/accounts/:address/bills', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select * from bill_orders where address = $1 order by created_at desc limit 50', [c.get('stellarAddress')])
    return c.json({
      items: rows.map((o) => ({ id: o.id, category: o.category, product: o.product_name, customerId: o.customer_id, amountNgn: o.amount_ngn, amountUsdc: o.amount_usdc, status: o.status, token: o.token, error: o.error, refundTx: o.refund_tx, requestId: o.request_id, createdAt: o.created_at })),
    })
  })
  return r
}
