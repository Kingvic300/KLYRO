/**
 * The Stellar API end to end against Stellar testnet: account creation, passkey sign-in, KYC
 * tiers, risk-checked prepare, passkey submit, receipts, payment requests with a signed
 * webhook, the emergency lock, devices and a recurring payment run by a session key.
 *
 *   STELLAR_E2E=1 TEST_DATABASE_URL=... npx vitest run -c vitest.stellar.config.ts
 */
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { loadConfig } from '../../src/config'
import { buildCtx } from '../../src/bootstrap'
import { createApp } from '../../src/app'
import { migrate, resetTestDb } from '../../src/lib/migrate'
import type { Ctx } from '../../src/context'
import { VirtualPasskey } from '../virtual-passkey'
import { b64 } from '../../src/lib/encoding'
import { decodeB64 } from '../../src/lib/encoding'
import { balance, paymasterTransfer } from '../../src/stellar/core'
import { toUnits } from '../../src/stellar/actions'
import { messageChallenge } from '../../src/connect/connect'
import { stellarNet } from '../../src/stellar/net'
import { webhookTick, signWebhook } from '../../src/stellar/webhooks'
import { recurringTick } from '../../src/stellar/recurring'

const run = process.env.STELLAR_E2E === '1'
const FACTORY = process.env.STELLAR_FACTORY_ID ?? 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ'

describe.skipIf(!run)('Stellar API on testnet', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  const pk = new VirtualPasskey()
  const pub = b64(pk.publicKey)
  let address = ''
  let token = ''
  let payee = ''
  const hooks: { headers: Record<string, string | string[] | undefined>; body: string }[] = []
  const hookServer = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      hooks.push({ headers: req.headers, body })
      res.writeHead(200).end('ok')
    })
  })

  const call = async (method: string, path: string, body?: unknown, auth = true) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-test-ip': '10.0.0.1', ...(auth && token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const json = (await res.json()) as Record<string, any>
    return { status: res.status, json }
  }
  /** prepare -> passkey signs the payload -> submit. */
  const signAndSend = async (action: unknown, signer = pk, requestId?: string, feeMode?: string) => {
    const p = await call('POST', '/v1/stellar/prepare', { account: address, action, requestId, feeMode })
    if (p.json.blocked) return { blocked: true as const, preview: p.json.preview }
    const assertion = signer.assert(decodeB64(p.json.payload))
    const s = await call('POST', '/v1/stellar/submit', { id: p.json.id, publicKey: b64(signer.publicKey), assertion })
    return { blocked: false as const, preview: p.json.preview, status: s.status, result: s.json }
  }

  beforeAll(async () => {
    await new Promise<void>((r) => hookServer.listen(0, '127.0.0.1', r))
    const port = (hookServer.address() as { port: number }).port
    const secret = process.env.STELLAR_PAYMASTER_SECRET ?? execFileSync('stellar', ['keys', 'show', 'klyro-testnet'], { encoding: 'utf8' }).trim()
    const cfg = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: process.env.E2E_LOG ?? 'silent',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test',
      REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6391/14',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5180',
      WEBAUTHN_RP_ID: 'localhost',
      WORKERS: '0',
      PAYMASTER_SIGNER: 'none',
      GUARDIAN_SIGNER: 'none',
      STELLAR_FACTORY_ID: FACTORY,
      STELLAR_PAYMASTER_SECRET: secret,
      KYC_PROVIDER: 'mock',
      STELLAR_CREATE_PER_IP_PER_DAY: '100',
      BILLS_PROVIDER: 'mock',
      ADMIN_TOKEN: 'test-admin-token-0123456789abcdef',
    } as NodeJS.ProcessEnv)
    // XLM priced at $0.40; everything else goes to the network (testnet RPC, the local webhook server).
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) =>
      String(url).includes('coingecko') ? new Response(JSON.stringify({ stellar: { usd: 0.4 } })) : fetch(url, init)) as typeof fetch
    ctx = await buildCtx(cfg, { fetch: fetcher, email: null })
    await resetTestDb(ctx.db)
    await migrate(ctx.db)
    await ctx.redis.flushdb()
    app = createApp(ctx)
    ;(globalThis as { hookPort?: number }).hookPort = port
  })
  afterAll(async () => {
    hookServer.close()
    await Promise.allSettled([ctx?.db.end(), ctx?.redis.quit()])
  })

  it('creates a passkey account (paymaster pays) and signs in with the passkey', async () => {
    const c = await call('POST', '/v1/stellar/accounts', { publicKey: pub, credentialId: pk.credentialId, label: 'Test laptop' })
    expect(c.status).toBe(201)
    address = c.json.address
    expect(address).toMatch(/^C/)
    const n = stellarNet(ctx)!
    // A payee of our own (not the paymaster, which Klyro never flags as a new recipient).
    const kp = Keypair.random()
    await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`)
    payee = kp.publicKey()
    await paymasterTransfer(n, n.xlmSac, address, 200_000_000n) // 20 XLM

    const ch = await call('POST', '/v1/stellar/auth/challenge', { address })
    const v = await call('POST', '/v1/stellar/auth/verify', { id: ch.json.id, publicKey: pub, assertion: pk.assert(decodeB64(ch.json.challenge)) })
    expect(v.status).toBe(200)
    token = v.json.token
    const lookup = await call('GET', `/v1/stellar/accounts/lookup?publicKey=${encodeURIComponent(pub)}`)
    expect(lookup.json).toEqual({ address, exists: true })
    const st = await call('GET', `/v1/stellar/accounts/${address}/state`)
    const cfg = await call('GET', '/v1/stellar/config')
    expect(st.json.wasmHash).toMatch(/^[0-9a-f]{64}$/)
    expect(st.json.wasmHash).toBe(cfg.json.latestWasm) // a new account runs the latest version
  })

  it('tier 0 cannot send; a verified NIN unlocks tier 1 and its limits', async () => {
    const blocked = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '1' })
    expect(blocked.blocked).toBe(true)
    expect(blocked.preview.risks.map((r: { code: string }) => r.code)).toContain('tier_0')
    const bad = await call('POST', `/v1/stellar/accounts/${address}/kyc/nin`, { number: '00012345678', firstName: 'Ada', lastName: 'Obi', dob: '1990-01-01' })
    expect(bad.status).toBe(422)
    const ok = await call('POST', `/v1/stellar/accounts/${address}/kyc/nin`, { number: '12345678901', firstName: 'Ada', lastName: 'Obi', dob: '1990-01-01' })
    expect(ok.json).toMatchObject({ tier: 1, nin: { last4: '8901' } })
    // 200 XLM at $0.40 = $80, over tier 1's $50 per transfer.
    const over = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '150' })
    expect(over.preview.risks.map((r: { code: string }) => r.code)).toContain('tier_per_tx')
  })

  it('previews, signs and sends a payment, with a public receipt', async () => {
    const r = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '1' })
    expect(r.blocked).toBe(false)
    expect(r.preview.summary).toMatch(/sending 1 XLM/)
    expect(r.preview.effects).toEqual([{ asset: 'XLM', delta: '-1', counterparty: payee }])
    expect(r.preview.risks.map((x: { code: string }) => x.code)).toEqual(expect.arrayContaining(['new_recipient', 'tier_ok']))
    expect(r.status).toBe(200)
    const receipt = await call('GET', `/v1/stellar/receipts/${r.result!.hash}`, undefined, false)
    expect(receipt.json).toMatchObject({ from: address, status: 'confirmed', payments: [{ asset: 'XLM', delta: '-1' }] })
    // Second payment: no longer a new recipient.
    const again = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '1' } })
    expect(again.json.preview.risks.map((x: { code: string }) => x.code)).not.toContain('new_recipient')
  })

  it('quotes the fee in USDC when asked, and blocks it without USDC', async () => {
    const p = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '1' }, feeMode: 'usdc' })
    expect(p.json.preview.feePaidBy).toBe('you')
    expect(p.json.preview.fee).toMatchObject({ asset: 'USDC' })
    expect(Number(p.json.preview.fee.amount)).toBeGreaterThanOrEqual(0.01)
    expect(p.json.preview.effects).toEqual([{ asset: 'XLM', delta: '-1', counterparty: payee }])
    expect(p.json.preview.risks.map((r: { code: string }) => r.code)).toContain('balance') // the account holds no USDC
    const free = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '1' } })
    expect(free.json.preview).toMatchObject({ feePaidBy: 'Klyro', fee: null, sponsored: { perDay: 50 } })
  })

  it('pays a payment request and delivers a signed webhook', async () => {
    const port = (globalThis as { hookPort?: number }).hookPort
    const req = await call('POST', '/v1/stellar/pay/requests', { to: payee, asset: 'XLM', amount: '0.5', memo: 'Lunch', webhookUrl: `http://localhost:${port}/hook` }, false)
    expect(req.status).toBe(201)
    const wrong = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '0.4' }, requestId: req.json.id })
    expect(wrong.json.code).toBe('request_mismatch')
    const paid = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '0.5' }, pk, req.json.id)
    expect(paid.status).toBe(200)
    const status = await call('GET', `/v1/stellar/pay/requests/${req.json.id}`, undefined, false)
    expect(status.json).toMatchObject({ status: 'paid', paidTx: paid.result!.hash, paidBy: address })
    await webhookTick(ctx)
    expect(hooks).toHaveLength(1)
    const sig = String(hooks[0].headers['x-klyro-signature'])
    const [t, v1] = sig.split(',').map((x) => x.split('=')[1])
    expect(v1).toBe(signWebhook(req.json.webhookSecret, Number(t), hooks[0].body))
    expect(JSON.parse(hooks[0].body)).toMatchObject({ event: 'payment.confirmed', data: { requestId: req.json.id, amount: '0.5', tx: paid.result!.hash } })
  })

  it('pays a fee in USDC for real when asked', async () => {
    const n = stellarNet(ctx)!
    await paymasterTransfer(n, n.usdcSac, address, 50_000_000n) // 5 USDC
    const before = await balance(n, n.usdcSac, address)
    const r = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '0.1' }, pk, undefined, 'usdc')
    expect(r.status).toBe(200)
    const fee = toUnits(r.preview.fee.amount)
    expect(await balance(n, n.usdcSac, address)).toBe(before - fee)
  })

  it('buys airtime with USDC, and refunds a bill the provider cannot deliver', async () => {
    const n = stellarNet(ctx)!
    const cat = await call('GET', '/v1/stellar/bills/catalog?category=airtime')
    expect(cat.json.items.map((x: { id: string }) => x.id)).toContain('mtn')
    const o = await call('POST', `/v1/stellar/accounts/${address}/bills`, { productId: 'mtn', customerId: '08031234567', amountNgn: 500 })
    expect(o.status).toBe(201)
    expect(o.json.amountUsdc).toBe((Math.ceil((500 / 1550) * 100) / 100).toFixed(2))
    const paid = await signAndSend({ type: 'transfer', asset: 'USDC', to: o.json.to, amount: o.json.amountUsdc }, pk, o.json.requestId)
    expect(paid.status).toBe(200)
    let list = await call('GET', `/v1/stellar/accounts/${address}/bills`)
    expect(list.json.items[0]).toMatchObject({ id: o.json.orderId, status: 'delivered' })

    const before = await balance(n, n.usdcSac, address)
    const bad = await call('POST', `/v1/stellar/accounts/${address}/bills`, { productId: 'mtn', customerId: '08031234999', amountNgn: 300 })
    const r = await signAndSend({ type: 'transfer', asset: 'USDC', to: bad.json.to, amount: bad.json.amountUsdc }, pk, bad.json.requestId)
    expect(r.status).toBe(200)
    list = await call('GET', `/v1/stellar/accounts/${address}/bills`)
    expect(list.json.items[0]).toMatchObject({ id: bad.json.orderId, status: 'refunded' })
    expect(list.json.items[0].refundTx).toMatch(/^[0-9a-f]{64}$/)
    expect(await balance(n, n.usdcSac, address)).toBe(before) // paid, then refunded in full
  })

  it('shows a verified merchant by name once Klyro verifies it', async () => {
    const reg = await call('POST', `/v1/stellar/accounts/${address}/merchant`, { name: 'Mama Put Kitchen', address: payee, category: 'food' })
    expect(reg.status).toBe(201)
    expect((await call('GET', `/v1/stellar/merchants/lookup?address=${payee}`)).json.merchant).toBeNull() // pending: never shown
    const mine = await call('GET', `/v1/stellar/accounts/${address}/merchant`)
    const res = await app.request(`/v1/stellar/admin/merchants/${mine.json.items[0].id}/review`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test-admin-token-0123456789abcdef' }, body: JSON.stringify({ approve: true }) })
    expect(res.status).toBe(200)
    expect((await call('GET', `/v1/stellar/merchants/lookup?address=${payee}`)).json.merchant).toMatchObject({ name: 'Mama Put Kitchen' })
    const p = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '0.1' } })
    expect(p.json.preview.risks.map((r: { code: string }) => r.code)).toContain('verified_merchant')
  })

  it('runs a Klyro Connect app: keys, payment requests, verified messages and metering', async () => {
    const app1 = await call('POST', `/v1/stellar/accounts/${address}/apps`, { name: 'Chess Arena', origins: ['https://chess.example'] })
    expect(app1.status).toBe(201)
    const { id, apiKey } = app1.json
    expect(apiKey).toMatch(/^klyro_test_/)
    const withKey = async (method: string, path: string, b?: unknown, key = apiKey) => {
      const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-klyro-key': key, 'x-test-ip': '10.0.0.2' }, body: b === undefined ? undefined : JSON.stringify(b) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    expect((await call('GET', `/v1/connect/apps/${id}`, undefined, false)).json).toEqual({ id, name: 'Chess Arena', origins: ['https://chess.example'] })
    expect((await withKey('POST', '/v1/connect/payment-requests', { to: payee, asset: 'XLM', amount: '0.2' }, 'klyro_test_' + 'x'.repeat(32))).status).toBe(401)

    const pr = await withKey('POST', '/v1/connect/payment-requests', { to: payee, asset: 'XLM', amount: '0.2', memo: 'Tournament entry' })
    expect(pr.status).toBe(201)
    const paid = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '0.2' }, pk, pr.json.id)
    expect(paid.status).toBe(200)
    expect((await withKey('GET', `/v1/connect/payment-requests/${pr.json.id}`)).json).toMatchObject({ status: 'paid', paidBy: address })

    const message = 'Log in to Chess Arena, nonce 42'
    const a = pk.assert(messageChallenge(id, message))
    const ok = await withKey('POST', '/v1/connect/verify-message', { address, message, publicKey: pub, assertion: a })
    expect(ok.json).toEqual({ valid: true })
    const forged = await withKey('POST', '/v1/connect/verify-message', { address, message: 'Send me everything', publicKey: pub, assertion: a })
    expect(forged.json.valid).toBe(false)

    const rotated = await call('POST', `/v1/stellar/accounts/${address}/apps/${id}/rotate`)
    expect((await withKey('GET', `/v1/connect/payment-requests/${pr.json.id}`)).status).toBe(401) // the old key is dead
    expect((await withKey('GET', `/v1/connect/payment-requests/${pr.json.id}`, undefined, rotated.json.apiKey)).status).toBe(200)

    const usage = await call('GET', `/v1/stellar/accounts/${address}/apps/${id}/usage`)
    const m = Object.fromEntries(usage.json.days.map((d: { metric: string; count: number }) => [d.metric, d.count]))
    expect(m).toMatchObject({ payment_request: 1, payment: 1, verify: 2, read: 2 })
    expect(usage.json.month.paymentVolumeUsd).toBeGreaterThan(0)
  })

  it('emergency lock blocks payments until the owner unlocks', async () => {
    expect((await signAndSend({ type: 'lock' })).status).toBe(200)
    const st = await call('GET', `/v1/stellar/accounts/${address}/state`)
    expect(st.json.lock).toMatchObject({ by: address, byGuardian: false })
    const blocked = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '1' })
    expect(blocked.preview.risks.map((r: { code: string }) => r.code)).toContain('locked')
    expect((await signAndSend({ type: 'unlock' })).status).toBe(200)
  })

  it('adds a labelled device that can sign, and lists it', async () => {
    const phone = new VirtualPasskey()
    const add = await signAndSend({ type: 'add_passkey', publicKey: b64(phone.publicKey), credentialId: phone.credentialId, label: 'Test phone' })
    expect(add.preview.risks.map((r: { code: string }) => r.code)).toContain('add_device')
    expect(add.status).toBe(200)
    const st = await call('GET', `/v1/stellar/accounts/${address}/state`)
    expect(st.json.devices.map((d: { label: string }) => d.label).sort()).toEqual(['Test laptop', 'Test phone'])
    const byPhone = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '0.1' }, phone)
    expect(byPhone.status).toBe(200)
  })

  it('runs a recurring payment with a session key fixed to the payee', async () => {
    const bvn = await call('POST', `/v1/stellar/accounts/${address}/kyc/bvn`, { number: '22345678901', firstName: 'Ada', lastName: 'Obi', dob: '1990-01-01' })
    expect(bvn.json.tier).toBe(2)
    const session = Keypair.random()
    const s = await signAndSend({ type: 'create_session', sessionKey: session.publicKey(), asset: 'XLM', limit: '3', expiresAt: Math.floor(Date.now() / 1000) + 3 * 86_400, recipient: payee, label: 'Rent' })
    expect(s.status).toBe(200)
    const r = await call('POST', `/v1/stellar/accounts/${address}/recurring`, { to: payee, asset: 'XLM', amount: '1', everySecs: 86_400, firstAt: Math.floor(Date.now() / 1000) - 1, label: 'Rent', sessionSecret: session.secret() })
    expect(r.status).toBe(201)
    await recurringTick(ctx)
    const list = await call('GET', `/v1/stellar/accounts/${address}/recurring`)
    expect(list.json.items[0]).toMatchObject({ runs: 1, lastError: null, active: true })
    const timeline = await call('GET', `/v1/stellar/accounts/${address}/timeline`)
    const titles = timeline.json.items.map((e: { title: string }) => e.title)
    expect(titles).toEqual(expect.arrayContaining(['Account created', 'Signed in', 'Emergency lock', 'Unlock the account', 'Add device "Test phone"', 'NIN verified: now Tier 1', 'BVN verified: now Tier 2']))
    expect(titles.some((t: string) => /recurring: Rent/.test(t))).toBe(true)
  })
})
