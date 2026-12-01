import { Hono } from 'hono'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { body, requireSession } from '../lib/http'
import { createOrder, customerStatus, ensureCustomer, guard, handleWebhook, liveAdapter, quote, rate, requery, verifyNin } from './ngn'

/** /v1/ngn/*, /v1/offramp/*, /v1/webhooks/linq. Every route passes guard() first: mainnet only, then explicitly enabled with a verified adapter. */
export function ngnRoutes(ctx: Ctx) {
  const r = new Hono<Env>()
  const adapter = liveAdapter(ctx)
  const g = (c: { get: (k: 'network') => string }) => guard(ctx, c.get('network'), adapter)
  const vault = (c: { get: (k: 'session') => import('../context').SessionInfo }) => c.get('session')

  r.post('/ngn/customers', async (c) => {
    g(c)
    await requireSession(ctx)(c, async () => {})
    const b = await body(c, z.object({ firstName: z.string().max(60), lastName: z.string().max(60), email: z.string().email().max(254), phone: z.string().max(20) }))
    return c.json(await ensureCustomer(ctx, adapter!, vault(c).accountId, b))
  })
  r.get('/ngn/customers/me', async (c) => {
    g(c)
    await requireSession(ctx)(c, async () => {})
    return c.json(await customerStatus(ctx, vault(c).accountId))
  })
  r.post('/ngn/customers/verify', async (c) => {
    g(c)
    await requireSession(ctx)(c, async () => {})
    const b = await body(c, z.object({ nin: z.string().max(11) }))
    return c.json(await verifyNin(ctx, adapter!, vault(c).accountId, b.nin))
  })
  for (const [path, kind] of [['/ngn/onramp/rate', 'onramp'], ['/offramp/quote', 'offramp']] as const) {
    r.get(path, async (c) => {
      g(c)
      await requireSession(ctx)(c, async () => {})
      // Without an amount: indicative rate, fee and limits, nothing locked.
      const amount = z.string().regex(/^\d{1,15}$/).optional().parse(c.req.query('amountUsdc'))
      if (amount === undefined) return c.json(await rate(adapter!, kind))
      return c.json(await quote(ctx, adapter!, vault(c).accountId, kind, BigInt(amount)))
    })
  }
  for (const [path, kind] of [['/ngn/onramp/orders', 'onramp'], ['/offramp/orders', 'offramp']] as const) {
    r.post(path, async (c) => {
      g(c)
      await requireSession(ctx)(c, async () => {})
      const b = await body(c, z.object({ quoteId: z.string().uuid(), idempotencyKey: z.string().min(8).max(128), bankCode: z.string().max(10).optional(), accountNumber: z.string().regex(/^\d{10}$/).optional() }))
      const s = vault(c)
      const out = await createOrder(ctx, adapter!, { accountId: s.accountId, vault: s.vault, usdcMint: ctx.chains[s.network]!.net.usdcMint!, kind, quoteId: b.quoteId, idempotencyKey: b.idempotencyKey, bank: b.bankCode && b.accountNumber ? { bankCode: b.bankCode, accountNumber: b.accountNumber } : undefined })
      return c.json({ orderRef: out.order.our_ref, status: out.order.status, settlementAddress: out.order.settlement_address, payIn: 'payIn' in out ? out.payIn : undefined }, out.replay ? 200 : 201)
    })
  }
  r.post('/offramp/banks/verify', async (c) => {
    g(c)
    await requireSession(ctx)(c, async () => {})
    const b = await body(c, z.object({ bankCode: z.string().max(10), accountNumber: z.string().regex(/^\d{10}$/) }))
    return c.json(await adapter!.verifyBank(b.bankCode, b.accountNumber))
  })
  r.get('/ngn/orders/:ref', async (c) => {
    g(c)
    await requireSession(ctx)(c, async () => {})
    const o = await requery(ctx, adapter!, c.req.param('ref'))
    if (Number(o.account_id) !== vault(c).accountId) return c.json({ error: 'No such order.', code: 'order_not_found' }, 404)
    return c.json({ orderRef: o.our_ref, status: o.status, amountUsdc: o.amount_usdc, amountNgnKobo: o.amount_ngn })
  })
  r.get('/ngn/bills/catalog', (c) => {
    g(c)
    return c.json([])
  })
  r.post('/ngn/bills/orders', (c) => {
    g(c)
    return c.json({ error: 'Bills need a verified provider contract.', code: 'not_configured' }, 503)
  })
  r.post('/webhooks/linq', async (c) => {
    if (!ctx.cfg.LINQ_ENABLED || !adapter) return c.json({ error: 'Naira rails are disabled.', code: 'not_configured' }, 503)
    const raw = await c.req.text()
    return c.json(await handleWebhook(ctx, adapter, raw, { signature: c.req.header('x-linq-signature'), timestamp: c.req.header('x-linq-timestamp') }))
  })
  return r
}
