/**
 * NAIRA_MOCK=1: a stand-in for Linq with the same routes, request shapes and
 * { error, code } replies. Nothing here moves money. Rates are fixed test values.
 */
import type { Hono, Context } from 'hono'

const RATE_IN = 1500 // NGN per USDC when buying (test value)
const RATE_OUT = 1480 // NGN per USDC when cashing out (test value)
const ONRAMP_FEE = 150
const OFFRAMP_FEE = 100

type Order = { orderId: string; kind: 'onramp' | 'offramp' | 'bill'; createdAt: number; amountNgn: number; amountUsdc: number; status: string }
const orders = new Map<string, Order>()
const customers = new Map<string, { verified: boolean }>()

const id = (p: string) => `${p}_${crypto.randomUUID().slice(0, 12)}`
const digits = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('')
const fail = (c: Context, status: number, code: string, error: string) => c.json({ error, code }, status as 400)

/** Onramp orders move through pending → paid → completed over about a minute. */
function statusOf(o: Order) {
  const age = (Date.now() - o.createdAt) / 1000
  if (o.kind === 'bill') return 'completed'
  return age < 20 ? 'pending' : age < 40 ? 'paid' : 'completed'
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

export function mountMockNaira(app: Hono) {
  app.get('/ngn/onramp/rate', (c) => c.json({ rate: RATE_IN, fee: ONRAMP_FEE, min: 1000, max: 2_000_000, mock: true }))

  app.post('/ngn/customers', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!b.customerRef || !b.firstName || !b.lastName || !b.email || !b.phone) return fail(c, 400, 'invalid_request', 'customerRef, firstName, lastName, email and phone are required.')
    const had = customers.has(b.customerRef)
    if (!had) customers.set(b.customerRef, { verified: false })
    return c.json({ customerRef: b.customerRef, verified: customers.get(b.customerRef)!.verified, created: !had })
  })

  app.post('/ngn/customers/verify', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!/^\d{11}$/.test(String(b.nin ?? ''))) return fail(c, 400, 'invalid_nin_format', 'A NIN is 11 digits.')
    const cu = customers.get(b.customerRef)
    if (!cu) return fail(c, 404, 'customer_not_found', 'Create the customer first.')
    cu.verified = true
    return c.json({ verified: true })
  })

  app.post('/ngn/onramp/orders', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!customers.get(b.customerRef)?.verified) return fail(c, 400, 'customer_not_verified', 'Verify the customer’s NIN before buying.')
    const amountNgn = Number(b.amountNgn)
    if (!(amountNgn >= 1000)) return fail(c, 400, 'invalid_request', 'The minimum is ₦1,000.')
    const o: Order = { orderId: id('on'), kind: 'onramp', createdAt: Date.now(), amountNgn, amountUsdc: Math.max(0, (amountNgn - ONRAMP_FEE) / RATE_IN), status: 'pending' }
    orders.set(o.orderId, o)
    return c.json({
      orderId: o.orderId,
      bankName: 'Test Bank (mock)',
      accountNumber: digits(10),
      accountName: 'KLYRO TEST COLLECTIONS',
      amountNgn,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      mock: true,
    })
  })

  app.get('/ngn/onramp/orders/:id', (c) => {
    const o = orders.get(c.req.param('id'))
    if (!o) return fail(c, 404, 'order_not_found', 'No such order.')
    return c.json({ orderId: o.orderId, status: statusOf(o), amountNgn: o.amountNgn, amountUsdc: Number(o.amountUsdc.toFixed(2)), mock: true })
  })

  app.get('/offramp/quote', (c) => {
    const amount = Number(c.req.query('amount'))
    if (!(amount > 0)) return fail(c, 400, 'invalid_request', 'amount must be above zero.')
    return c.json({ rate: RATE_OUT, fee: OFFRAMP_FEE, receiveNgn: Math.max(0, Math.round(amount * RATE_OUT - OFFRAMP_FEE)), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(), mock: true })
  })

  app.post('/offramp/banks/verify', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!/^\d{10}$/.test(String(b.accountNumber ?? ''))) return fail(c, 400, 'invalid_request', 'Account numbers are 10 digits.')
    return c.json({ accountName: 'ADA OKAFOR (TEST)' })
  })

  app.post('/offramp/orders', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!(Number(b.amount) > 0) || !b.bankCode || !/^\d{10}$/.test(String(b.accountNumber ?? ''))) return fail(c, 400, 'invalid_request', 'amount, bankCode and a 10-digit accountNumber are required.')
    const o: Order = { orderId: id('off'), kind: 'offramp', createdAt: Date.now(), amountNgn: Math.round(Number(b.amount) * RATE_OUT - OFFRAMP_FEE), amountUsdc: Number(b.amount), status: 'awaiting_deposit' }
    orders.set(o.orderId, o)
    // A system-program address: obviously not a real deposit destination.
    return c.json({ orderId: o.orderId, depositAddress: '11111111111111111111111111111111', memo: o.orderId, mock: true })
  })

  app.get('/ngn/bills/catalog', (c) => {
    const cat = c.req.query('category') ?? ''
    if (!(cat in catalog)) return fail(c, 400, 'invalid_request', 'Unknown category.')
    return c.json(catalog[cat])
  })

  app.post('/ngn/bills/orders', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const all = Object.values(catalog).flat()
    const p = all.find((x) => x.id === b.productId)
    if (!p) return fail(c, 400, 'invalid_request', 'Unknown product.')
    if (!b.customerId) return fail(c, 400, 'invalid_request', 'customerId is required.')
    const amountNgn = p.amountNgn ?? Number(b.amountNgn)
    if (!(amountNgn >= 50)) return fail(c, 400, 'invalid_request', 'The minimum is ₦50.')
    const o: Order = { orderId: id('bill'), kind: 'bill', createdAt: Date.now(), amountNgn, amountUsdc: amountNgn / RATE_IN, status: 'completed' }
    orders.set(o.orderId, o)
    const token = p.id.startsWith('elec') ? digits(20).replace(/(\d{4})(?=\d)/g, '$1-') : undefined
    return c.json({ orderId: o.orderId, status: 'completed', token, mock: true })
  })
}

/* ---------------------------------------------------------------- other mainnet-only flows */

const b58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const fakeSig = () => Array.from({ length: 88 }, () => b58[Math.floor(Math.random() * 58)]).join('')
const fakeKey = () => Array.from({ length: 44 }, () => b58[Math.floor(Math.random() * 58)]).join('')

type Verify = (approval: unknown, opts: { origins: string[]; rpId: string }) => Promise<{ ok: boolean; checks: unknown[] }>

/** Relay, email codes and the email guardian, simulated. */
export function mountMockFlows(app: Hono, opts: { origins: string[]; verifyApproval: Verify }) {
  const codes = new Map<string, { code: string; until: number; tries: number }>()
  const relayed = new Map<string, unknown>()

  app.post('/relay', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!b.approval || !b.account) return fail(c, 400, 'invalid_request', 'account and approval are required.')
    if (b.idempotencyKey && relayed.has(b.idempotencyKey)) return c.json(relayed.get(b.idempotencyKey))
    const rpId = new URL(opts.origins[0] ?? 'http://localhost').hostname
    const v = await opts.verifyApproval(b.approval, { origins: opts.origins, rpId })
    if (!v.ok) return c.json({ error: 'The approval did not verify.', code: 'signature_mismatch', checks: v.checks }, 400)
    const out = { status: 'simulated', signature: fakeSig(), mock: true }
    if (b.idempotencyKey) relayed.set(b.idempotencyKey, out)
    return c.json(out)
  })

  app.post('/auth/email/start', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.email ?? ''))) return fail(c, 400, 'invalid_request', 'That email address doesn’t look right.')
    const code = String(Math.floor(100000 + Math.random() * 900000))
    codes.set(`${b.account}:${b.email}`, { code, until: Date.now() + 10 * 60_000, tries: 0 })
    console.log(`[mock email] code for ${b.email}: ${code}`)
    return c.json({ sent: true, mock: true, devCode: code })
  })

  app.post('/auth/email/verify', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const k = `${b.account}:${b.email}`
    const rec = codes.get(k)
    if (!rec || rec.until < Date.now()) return fail(c, 400, 'code_expired', 'That code has expired. Send a new one.')
    if (++rec.tries > 5) return fail(c, 429, 'veil_rate_limited', 'Too many attempts. Send a new code.')
    if (rec.code !== String(b.code)) return fail(c, 400, 'invalid_code', 'That code isn’t right.')
    codes.delete(k)
    return c.json({ verified: true, mock: true })
  })

  app.post('/guardians/email', (c) => c.json({ guardian: fakeKey(), mock: true }))
}
