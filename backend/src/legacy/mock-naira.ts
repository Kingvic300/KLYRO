/**
 * NAIRA_MOCK=1: a stand-in for Linq mounted at /v1 in place of the real naira routes, with the
 * same paths, request shapes, response shapes and { error, code } replies as backend/src/ngn.
 * Nothing here moves money. Rates are fixed test values. Works on any network, unlike the real rails.
 */
import { Router } from '../http/router'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { body, requireSession } from '../lib/http'
import { ApiError, bad } from '../lib/errors'

const RATE_IN = '1500.00' // NGN per USDC when buying (test value)
const RATE_OUT = '1480.00' // NGN per USDC when cashing out (test value)
const QUOTE_SECS = 300
const FEE_KOBO = { onramp: 15_000n, offramp: 10_000n } // ₦150 / ₦100 (test values)
const MIN_KOBO = 100_000n // ₦1,000
const MAX_KOBO = 200_000_000n // ₦2,000,000

type Kind = 'onramp' | 'offramp'
type Quote = { accountId: number; kind: Kind; amountUsdc: bigint; amountNgnKobo: bigint; expiresAt: number; used: boolean }
type Order = { accountId: number; ourRef: string; kind: Kind; createdAt: number; amountUsdc: bigint; amountNgnKobo: bigint; idempotencyKey: string; quoteId: string }
const quotes = new Map<string, Quote>()
const orders = new Map<string, Order>()
const customers = new Map<number, { verified: boolean }>()

const digits = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('')

/** Orders move awaiting → processing → completed over about a minute. */
function statusOf(o: Order) {
  const age = (Date.now() - o.createdAt) / 1000
  return age < 20 ? (o.kind === 'onramp' ? 'awaiting_payment' : 'awaiting_deposit') : age < 40 ? 'processing' : 'completed'
}

const catalog: Record<string, { id: string; provider: string; name: string; amountNgn?: number }[]> = {
  airtime: [
    { id: 'air-mtn', provider: 'MTN', name: 'Airtime, any amount' },
    { id: 'air-airtel', provider: 'Airtel', name: 'Airtime, any amount' },
    { id: 'air-glo', provider: 'Glo', name: 'Airtime, any amount' },
    { id: 'air-9mobile', provider: '9mobile', name: 'Airtime, any amount' },
  ],
  data: [
    { id: 'data-mtn-1g', provider: 'MTN', name: '1 GB, 30 days', amountNgn: 1000 },
    { id: 'data-mtn-5g', provider: 'MTN', name: '5 GB, 30 days', amountNgn: 3500 },
    { id: 'data-airtel-2g', provider: 'Airtel', name: '2 GB, 30 days', amountNgn: 1500 },
  ],
  electricity: [
    { id: 'elec-ikeja', provider: 'Ikeja Electric', name: 'Prepaid token' },
    { id: 'elec-eko', provider: 'Eko Electric', name: 'Prepaid token' },
  ],
  cable: [
    { id: 'tv-dstv-compact', provider: 'DStv', name: 'Compact, 1 month', amountNgn: 15700 },
    { id: 'tv-gotv-max', provider: 'GOtv', name: 'Max, 1 month', amountNgn: 7200 },
  ],
  betting: [],
}

export function mockNgnRoutes(ctx: Ctx) {
  const r = new Router<Env>()
  r.use('/ngn/*', requireSession(ctx))
  r.use('/offramp/*', requireSession(ctx))
  const me = (c: { get: (k: 'session') => { accountId: number } }) => c.get('session').accountId

  r.post('/ngn/customers', async (c) => {
    await body(c, z.object({ firstName: z.string().max(60), lastName: z.string().max(60), email: z.string().email().max(254), phone: z.string().max(20) }))
    const id = me(c)
    const had = customers.has(id)
    if (!had) customers.set(id, { verified: false })
    return c.json({ customerRef: `mock_k${id}`, verified: customers.get(id)!.verified, created: !had })
  })

  r.get('/ngn/customers/me', (c) => {
    const cu = customers.get(me(c))
    return c.json({ exists: !!cu, verified: !!cu?.verified })
  })

  r.post('/ngn/customers/verify', async (c) => {
    const b = await body(c, z.object({ nin: z.string().max(11) }))
    if (!/^\d{11}$/.test(b.nin)) throw new ApiError(400, 'invalid_nin_format', 'A NIN is 11 digits.')
    const cu = customers.get(me(c))
    if (!cu) throw new ApiError(404, 'customer_not_found', 'Create the customer first.')
    cu.verified = true
    return c.json({ verified: true })
  })

  for (const [path, kind, rate] of [['/ngn/onramp/rate', 'onramp', RATE_IN], ['/offramp/quote', 'offramp', RATE_OUT]] as const) {
    r.get(path, (c) => {
      const fee = FEE_KOBO[kind]
      const limits = { feeNgnKobo: fee.toString(), minNgnKobo: MIN_KOBO.toString(), maxNgnKobo: MAX_KOBO.toString() }
      const raw = z.string().regex(/^\d{1,15}$/).optional().parse(c.req.query('amountUsdc'))
      if (raw === undefined) return c.json({ rate, ...limits })
      const amountUsdc = BigInt(raw)
      if (amountUsdc <= 0n) throw bad('Amount must be above zero.')
      const [i, f = ''] = rate.split('.')
      const rateMicro = BigInt(i) * 1_000_000n + BigInt(f.padEnd(6, '0'))
      const value = (amountUsdc * rateMicro * 100n) / 1_000_000_000_000n
      if (value < MIN_KOBO || value > MAX_KOBO) throw bad('Amounts must be between ₦1,000 and ₦2,000,000.', 'amount_out_of_range', { minNgnKobo: limits.minNgnKobo, maxNgnKobo: limits.maxNgnKobo })
      const amountNgnKobo = kind === 'onramp' ? value + fee : value - fee
      const quoteId = crypto.randomUUID()
      quotes.set(quoteId, { accountId: me(c), kind, amountUsdc, amountNgnKobo, expiresAt: Date.now() + QUOTE_SECS * 1000, used: false })
      return c.json({ quoteId, rate, amountUsdc: amountUsdc.toString(), amountNgnKobo: amountNgnKobo.toString(), ...limits, expiresInSec: QUOTE_SECS })
    })
  }

  for (const [path, kind] of [['/ngn/onramp/orders', 'onramp'], ['/offramp/orders', 'offramp']] as const) {
    r.post(path, async (c) => {
      const b = await body(c, z.object({ quoteId: z.string().uuid(), idempotencyKey: z.string().min(8).max(128), bankCode: z.string().max(10).optional(), accountNumber: z.string().regex(/^\d{10}$/).optional() }))
      const id = me(c)
      const prior = [...orders.values()].find((o) => o.accountId === id && o.idempotencyKey === b.idempotencyKey)
      if (prior) {
        if (prior.quoteId !== b.quoteId) throw new ApiError(409, 'idempotency_conflict', 'This idempotencyKey was used for a different order.')
        return c.json(reply(prior), 200)
      }
      if (!customers.get(id)?.verified) throw new ApiError(400, 'customer_not_verified', 'Verify the NIN before ordering.')
      if (kind === 'offramp' && !(b.bankCode && b.accountNumber)) throw bad('Bank details are required for a cash-out.')
      const q = quotes.get(b.quoteId)
      if (!q || q.accountId !== id || q.kind !== kind || q.used || q.expiresAt < Date.now()) throw new ApiError(400, 'rate_out_of_date', 'The quote expired or was already used. Get a new one.')
      q.used = true
      const ourRef = `MOCK-${crypto.randomUUID().slice(0, 8).toUpperCase()}`
      const o: Order = { accountId: id, ourRef, kind, createdAt: Date.now(), amountUsdc: q.amountUsdc, amountNgnKobo: q.amountNgnKobo, idempotencyKey: b.idempotencyKey, quoteId: b.quoteId }
      orders.set(ourRef, o)
      return c.json(reply(o), 201)
    })
  }

  r.post('/offramp/banks/verify', async (c) => {
    await body(c, z.object({ bankCode: z.string().max(10), accountNumber: z.string().regex(/^\d{10}$/) }))
    return c.json({ accountName: 'ADA OKAFOR (TEST)' })
  })

  r.get('/ngn/orders/:ref', (c) => {
    const o = orders.get(c.req.param('ref'))
    if (!o || o.accountId !== me(c)) throw new ApiError(404, 'order_not_found', 'No such order.')
    return c.json({ orderRef: o.ourRef, status: statusOf(o), amountUsdc: o.amountUsdc.toString(), amountNgnKobo: o.amountNgnKobo.toString() })
  })

  r.get('/ngn/bills/catalog', (c) => {
    const cat = c.req.query('category') ?? ''
    if (!(cat in catalog)) throw bad('Unknown category.')
    return c.json(catalog[cat])
  })

  r.post('/ngn/bills/orders', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const p = Object.values(catalog).flat().find((x) => x.id === b.productId)
    if (!p) throw bad('Unknown product.')
    if (!b.customerId) throw bad('customerId is required.')
    const amountNgn = p.amountNgn ?? Number(b.amountNgn)
    if (!(amountNgn >= 50)) throw bad('The minimum is ₦50.')
    const token = p.id.startsWith('elec') ? digits(20).replace(/(\d{4})(?=\d)/g, '$1-') : undefined
    return c.json({ orderId: `bill_${crypto.randomUUID().slice(0, 12)}`, status: 'completed', token })
  })

  return r
}

/** The provider's pay-in instructions, shaped like a real adapter's payIn. */
function reply(o: Order) {
  const payIn =
    o.kind === 'onramp'
      ? { bankName: 'Test Bank (mock)', accountNumber: digits(10), accountName: 'KLYRO TEST COLLECTIONS', reference: o.ourRef }
      : // A system-program address: obviously not a real deposit destination.
        { depositAddress: '11111111111111111111111111111111', memo: o.ourRef }
  return { orderRef: o.ourRef, status: statusOf(o), settlementAddress: null, payIn }
}
