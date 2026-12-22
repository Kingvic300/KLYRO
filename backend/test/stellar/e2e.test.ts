/**
 * The Stellar API end to end against Stellar testnet: account creation, passkey sign-in,
 * risk-checked prepare, passkey submit, receipts, payment requests with a signed
 * webhook, the emergency lock, devices and a recurring payment run by a session key.
 *
 *   STELLAR_E2E=1 TEST_DATABASE_URL=... npx vitest run -c vitest.stellar.config.ts
 */
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import { Asset, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { loadConfig } from '../../src/configuration/config'
import { buildCtx } from '../../src/configuration/bootstrap'
import { createApp } from '../../src/app'
import { migrate, resetTestDb } from '../../src/data/migrate'
import type { Ctx } from '../../src/configuration/context'
import { VirtualPasskey } from '../virtual-passkey'
import { b64 } from '../../src/utils/encoding'
import { decodeB64 } from '../../src/utils/encoding'
import { balance, paymasterAccount, paymasterTransfer, server } from '../../src/service/stellar/core'
import { toUnits } from '../../src/service/stellar/actions'
import { messageChallenge, meter } from '../../src/service/connect/connect'
import { stellarNet } from '../../src/service/stellar/net'
import { webhookTick, signWebhook } from '../../src/service/stellar/webhooks'
import { recurringTick } from '../../src/service/stellar/recurring'
import { bridgeTick } from '../../src/service/stellar/bridge'
import { cashoutTick } from '../../src/service/stellar/cashout'
import { onrampTick } from '../../src/service/stellar/onramp'
import { billsTick } from '../../src/service/stellar/bills'
import { depositTick } from '../../src/service/stellar/deposits'
import { createStaffSession } from '../../src/service/admin/admin'

const run = process.env.STELLAR_E2E === '1'
const FACTORY = process.env.STELLAR_FACTORY_ID ?? 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ'

/** A new classic account funded by the paymaster (friendbot is often unreachable). */
async function createClassic(n: NonNullable<ReturnType<typeof stellarNet>>, id: string) {
  const s = server(n)
  const tx = new TransactionBuilder(await paymasterAccount(n, s), { fee: '1000', networkPassphrase: n.passphrase })
    .addOperation(Operation.createAccount({ destination: id, startingBalance: '5' }))
    .setTimeout(60)
    .build()
  tx.sign(n.paymaster)
  const sent = await s.sendTransaction(tx)
  if (sent.status === 'ERROR') throw new Error('createAccount failed')
  const done = await s.pollTransaction(sent.hash, { attempts: 30 })
  if (done.status !== 'SUCCESS') throw new Error(`createAccount ${done.status}`)
}

const depositKp = Keypair.random()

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

  // Texts "sent" through the fake Termii.
  const sms: { to: string; sms: string; api_key: string; channel: string }[] = []
  // A stand-in for Linq (it has no sandbox). Deposits go to a real testnet account with a USDC trustline.
  const linq = { deposit: Keypair.random(), orders: [] as any[], status: {} as Record<string, string>, keys: [] as string[], onramps: [] as any[], onrampStatus: {} as Record<string, string>, customers: [] as any[], verified: new Set<string>(), bills: [] as any[], billStatus: {} as Record<string, string> }
  const fakeLinq = async (url: string, init?: RequestInit) => {
    const u = new URL(url)
    const j = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } })
    linq.keys.push(String((init?.headers as Record<string, string> | undefined)?.['x-api-key'] ?? ''))
    if (u.pathname === '/nigerian-banks.json') return j({ data: [{ name: 'United Bank for Africa', bank_code: '033' }, { name: 'OPay', bank_code: '100004' }] })
    if (u.pathname === '/b2b/rate') return j({ rate: 1500, currency: 'NGN', coin: 'USD', appliesTo: ['USDC'] })
    if (u.pathname === '/b2b/verifybank') {
      const b = JSON.parse(String(init?.body))
      return b.accountNumber === '0000000000' ? j({ message: 'account not found' }, 400) : j({ accountName: 'ADA OBI', bankName: 'United Bank for Africa', accountNumber: b.accountNumber, bankCode: b.bankCode })
    }
    if (u.pathname === '/b2b/offramp') {
      const b = JSON.parse(String(init?.body))
      const id = `linq-${linq.orders.length + 1}`
      linq.orders.push(b)
      linq.status[id] = 'initiated'
      return j({ id, walletAddress: linq.deposit.publicKey(), coinType: `USDC:${stellarNet(ctx)!.usdcIssuer}`, coin: 'usdc', chain: 'stellar', amountStableCoin: Math.ceil((b.amountNGN / 1500) * 100) / 100, amountNGN: b.amountNGN, rate: 1500, currency: 'NGN', status: 'initiated', depositDigest: '' }, 201)
    }
    if (u.pathname === '/onramprate') return j(1500)
    if (u.pathname === '/b2b/customers') {
      const b = JSON.parse(String(init?.body))
      linq.customers.push(b)
      return j({ customerRef: b.customerRef, verified: linq.verified.has(b.customerRef), created: true })
    }
    if (u.pathname === '/b2b/customers/kyc') {
      const b = JSON.parse(String(init?.body))
      if (b.nin === '33333333333') return j({ message: 'This NIN has already been used for verification' }, 400) // another customer's
      // Verified at Linq, but the answer is lost: Klyro only sees "already used" on the retry.
      if (b.nin === '44444444444') return (linq.verified.add(b.customerRef), j({ message: 'This NIN has already been used for verification' }, 400))
      if (b.nin !== '00000000000') linq.verified.add(b.customerRef)
      return j({ customerRef: b.customerRef, verified: b.nin !== '00000000000', status: b.nin !== '00000000000' ? 'verified' : 'failed' })
    }
    if (u.pathname === '/b2b/onramp') {
      const b = JSON.parse(String(init?.body))
      const id = `onr-linq-${linq.onramps.length + 1}`
      linq.onramps.push(b)
      linq.onrampStatus[id] = 'awaiting payment'
      return j({ orderId: id, customerRef: b.customerRef, accountNumber: '9876543210', bankName: 'Wema Bank', amountNgn: b.amountStableCoin * b.rate + 50, amountStableCoin: b.amountStableCoin, fee: 50, expiresAt: new Date(Date.now() + 1800_000).toISOString(), status: 'awaiting payment', accountName: 'Linq Onramp Payment' })
    }
    if (u.pathname === '/b2b/bills/pay') {
      const b = JSON.parse(String(init?.body))
      const id = `bill-linq-${linq.bills.length + 1}`
      linq.bills.push(b)
      linq.billStatus[id] = 'awaiting crypto'
      return j({ id, customerRef: b.customerRef, wallet: linq.deposit.publicKey(), status: 'initiated' })
    }
    if (u.pathname === '/b2b/bills/status') return j({ orderId: u.searchParams.get('orderId'), status: linq.billStatus[u.searchParams.get('orderId')!], description: linq.billStatus[u.searchParams.get('orderId')!] === 'failed' ? 'Biller rejected the payment' : 'ok' })
    if (u.pathname === '/b2b/onramp/status') return j({ orderId: u.searchParams.get('orderId'), status: linq.onrampStatus[u.searchParams.get('orderId')!] })
    if (u.pathname === '/b2b/status') {
      const id = u.searchParams.get('id')!
      return j({ id, status: linq.status[id], amountStableCoin: 1, amountNGN: 1500, currency: 'NGN' })
    }
    return j({ message: 'not found' }, 404)
  }

  // A stand-in for NEAR Intents 1Click (it has no testnet). Deposits go to a real testnet account.
  const BASE_USDC = 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near'
  const oneClick = { deposit: '', memo: 262454420, quotes: [] as any[], submitted: [] as any[], status: {} as Record<string, any> }
  const fakeOneClick = async (url: string, init?: RequestInit) => {
    const u = new URL(url)
    const j = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } })
    if (u.pathname === '/v0/tokens')
      return j([
        { assetId: 'nep245:stellar-xlm', blockchain: 'stellar', symbol: 'XLM', decimals: 7 },
        { assetId: 'nep245:stellar-usdc', blockchain: 'stellar', symbol: 'USDC', decimals: 7 },
        { assetId: BASE_USDC, blockchain: 'base', symbol: 'USDC', decimals: 6 },
      ])
    if (u.pathname === '/v0/quote') {
      const b = JSON.parse(String(init?.body))
      oneClick.quotes.push(b)
      const memo = String(oneClick.memo++)
      return j({ quote: { amountIn: b.amount, amountOut: '390000', minAmountOut: '386100', depositAddress: oneClick.deposit, depositMemo: memo, deadline: new Date(Date.now() + 3600_000).toISOString(), timeEstimate: 30 } })
    }
    if (u.pathname === '/v0/deposit/submit') return (oneClick.submitted.push(JSON.parse(String(init?.body))), j({ status: 'KNOWN_DEPOSIT_TX' }))
    if (u.pathname === '/v0/status') return j(oneClick.status[u.searchParams.get('depositMemo')!] ?? { status: 'PENDING_DEPOSIT', swapDetails: {} })
    return j({ message: 'not found' }, 404)
  }

  beforeAll(async () => {
    await new Promise<void>((r) => hookServer.listen(0, '127.0.0.1', r))
    const port = (hookServer.address() as { port: number }).port
    const secret = process.env.STELLAR_PAYMASTER_SECRET ?? execFileSync('stellar', ['keys', 'show', 'klyro-testnet'], { encoding: 'utf8' }).trim()
    const cfg = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: process.env.E2E_LOG ?? 'silent',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test',
      ID_PRICE_4_USDC: '0.5', // testnet USDC is scarce
      TERMII_API_KEY: 'termii-test-key',
      TERMII_BASE_URL: 'http://termii.test',
      REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6391/14',
      CORS_ALLOWED_ORIGINS: 'http://localhost:5180',
      WEBAUTHN_RP_ID: 'localhost',
      WORKERS: '0',
      PAYMASTER_SIGNER: 'none',
      GUARDIAN_SIGNER: 'none',
      STELLAR_FACTORY_ID: FACTORY,
      // One test account sends many transactions: keep them all within the free daily budget.
      STELLAR_SPONSORED_PER_DAY: '50',
      // The cash-out amounts below were worked out at 0.2% (production: 0.5%, at most $5).
      STELLAR_CASHOUT_FEE_BPS: '20',
      STELLAR_PAYMASTER_SECRET: secret,
      STELLAR_CREATE_PER_IP_PER_DAY: '100',
      BILLS_PROVIDER: 'mock',
      STAFF_EMAILS: 'ops@klyro.test',
      STELLAR_BRIDGE_ENABLED: '1',
      ONECLICK_URL: 'http://oneclick.test',
      LINQ_ENABLED: '1',
      LINQ_API_KEY: 'biz_test_key',
      LINQ_API_URL: 'http://linq.test',
      LINQ_BANKS_URL: 'http://linq.test/nigerian-banks.json',
      LINQ_WEBHOOK_SECRET: 'whsec-test-secret',
      STELLAR_DEPOSIT_SECRET: depositKp.secret(),
    } as NodeJS.ProcessEnv)
    // XLM priced at $0.40; everything else goes to the network (testnet RPC, the local webhook server).
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) =>
      String(url).startsWith('http://termii.test') ? (sms.push(JSON.parse(String(init?.body))), new Response(JSON.stringify({ message_id: 'm1', message: 'Successfully Sent' }))) : String(url).includes('coingecko') ? new Response(JSON.stringify({ stellar: { usd: 0.4 } })) : String(url).startsWith('http://oneclick.test') ? fakeOneClick(String(url), init) : String(url).startsWith('http://linq.test') ? fakeLinq(String(url), init) : fetch(url, init)) as typeof fetch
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
    // Lazy creation: an address only, no contract and no cost to Klyro until the first transaction.
    expect(c.json).toMatchObject({ tx: null, deployed: false })
    const n = stellarNet(ctx)!
    // A payee of our own (not the paymaster, which Klyro never flags as a new recipient).
    const kp = Keypair.random()
    await createClassic(n, kp.publicKey())
    payee = kp.publicKey()
    await paymasterTransfer(n, n.xlmSac, address, 200_000_000n) // 20 XLM

    const ch = await call('POST', '/v1/stellar/auth/challenge', { address })
    const v = await call('POST', '/v1/stellar/auth/verify', { id: ch.json.id, publicKey: pub, assertion: pk.assert(decodeB64(ch.json.challenge)) })
    expect(v.status).toBe(200)
    token = v.json.token
    let lookup = await call('GET', `/v1/stellar/accounts/lookup?publicKey=${encodeURIComponent(pub)}`)
    expect(lookup.json).toEqual({ address, exists: true, deployed: false })
    const before = await call('GET', `/v1/stellar/accounts/${address}/state`)
    expect(before.json).toMatchObject({ exists: false, balances: { XLM: '20' }, feesOwed: '0' })
    expect(before.json.passkeys).toHaveLength(1)
    // The first transaction deploys it (the 20 XLM received before is there), then reviews as usual.
    const first = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'set_allowlist', on: false } })
    expect(first.json.blocked).toBe(false)
    lookup = await call('GET', `/v1/stellar/accounts/lookup?publicKey=${encodeURIComponent(pub)}`)
    expect(lookup.json).toEqual({ address, exists: true, deployed: true })
    const st = await call('GET', `/v1/stellar/accounts/${address}/state`)
    expect(st.json.balances.XLM).toBe('20')
    const cfg = await call('GET', '/v1/stellar/config')
    expect(st.json.wasmHash).toMatch(/^[0-9a-f]{64}$/)
    expect(st.json.wasmHash).toBe(cfg.json.latestWasm) // a new account runs the latest version
  })

  it('never deploys an account that holds nothing', async () => {
    const other = new VirtualPasskey()
    const otherPub = b64(other.publicKey)
    const c = await call('POST', '/v1/stellar/accounts', { publicKey: otherPub, credentialId: other.credentialId, label: 'Empty' })
    expect(c.json.deployed).toBe(false)
    const ch = await call('POST', '/v1/stellar/auth/challenge', { address: c.json.address })
    const v = await call('POST', '/v1/stellar/auth/verify', { id: ch.json.id, publicKey: otherPub, assertion: other.assert(decodeB64(ch.json.challenge)) })
    expect(v.status).toBe(200) // signs in before it exists: the address is derived from the passkey
    const saved = token
    token = v.json.token
    try {
      const p = await call('POST', '/v1/stellar/prepare', { account: c.json.address, action: { type: 'lock' } })
      expect(p.json.blocked).toBe(true)
      expect(p.json.preview.risks.map((r: { code: string }) => r.code)).toEqual(['fund_first'])
      expect((await call('GET', `/v1/stellar/accounts/lookup?publicKey=${encodeURIComponent(otherPub)}`)).json.deployed).toBe(false)
    } finally {
      token = saved
    }
  })

  it('signs a computer in from the phone: QR request, passkey-approved on the phone, picked up once', async () => {
    const ua = 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0'
    const req = await app.request('/v1/stellar/handoff', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': ua, 'x-test-ip': '10.0.0.9' }, body: '{}' })
    const h = (await req.json()) as { id: string; expiresIn: number }
    expect(h.expiresIn).toBe(600)
    expect((await call('GET', `/v1/stellar/handoff/${h.id}`, undefined, false)).json).toEqual({ status: 'pending' })
    expect((await call('GET', `/v1/stellar/handoff/${h.id}/info`, undefined, false)).json).toMatchObject({ status: 'pending', device: 'Firefox on Linux' })
    // Only a signed-in phone can approve, and only with one of the account's own passkeys.
    expect((await call('POST', `/v1/stellar/accounts/${address}/handoff/${h.id}/approve`, { publicKey: pub }, false)).status).toBe(401)
    expect((await call('POST', `/v1/stellar/accounts/${address}/handoff/${h.id}/approve`, { publicKey: b64(new VirtualPasskey().publicKey) })).status).toBe(400)
    const ok = await call('POST', `/v1/stellar/accounts/${address}/handoff/${h.id}/approve`, { publicKey: pub })
    expect(ok.json).toEqual({ approved: true, device: 'Firefox on Linux' })
    expect((await call('POST', `/v1/stellar/accounts/${address}/handoff/${h.id}/approve`, { publicKey: pub })).status).toBe(409)
    // The computer picks the session up once; it works for private routes.
    const got = await call('GET', `/v1/stellar/handoff/${h.id}`, undefined, false)
    expect(got.json).toMatchObject({ status: 'approved', address, publicKey: pub, credentialId: pk.credentialId, label: 'Test laptop' })
    expect((await call('GET', `/v1/stellar/handoff/${h.id}`, undefined, false)).json).toEqual({ status: 'expired' })
    const tl = await app.request(`/v1/stellar/accounts/${address}/timeline`, { headers: { authorization: `Bearer ${got.json.token}`, 'x-test-ip': '10.0.0.1' } })
    expect(tl.status).toBe(200)
    const items = ((await tl.json()) as { items: { title: string }[] }).items
    expect(items.some((e) => e.title === 'Signed in on Firefox on Linux from your phone')).toBe(true)
  })

  it('signs in on a new device with a synced passkey, finding the account from the passkey alone', async () => {
    const d = await call('POST', '/v1/stellar/auth/discover', {}, false)
    const v = await call('POST', '/v1/stellar/auth/discover/verify', { id: d.json.id, assertion: pk.assert(decodeB64(d.json.challenge)) }, false)
    expect(v.status).toBe(200)
    expect(v.json).toMatchObject({ address, publicKey: pub, credentialId: pk.credentialId, label: 'Test laptop' })
    expect(v.json.token).toMatch(/.{20,}/)
    // A challenge is good once; a passkey Klyro has never seen is refused; a wrong signature is refused.
    expect((await call('POST', '/v1/stellar/auth/discover/verify', { id: d.json.id, assertion: pk.assert(decodeB64(d.json.challenge)) }, false)).status).toBe(401)
    const d2 = await call('POST', '/v1/stellar/auth/discover', {}, false)
    expect((await call('POST', '/v1/stellar/auth/discover/verify', { id: d2.json.id, assertion: new VirtualPasskey().assert(decodeB64(d2.json.challenge)) }, false)).status).toBe(401)
    const d3 = await call('POST', '/v1/stellar/auth/discover', {}, false)
    expect((await call('POST', '/v1/stellar/auth/discover/verify', { id: d3.json.id, assertion: pk.assert(decodeB64(d3.json.challenge), { tamper: true }) }, false)).status).toBe(401)
  })

  it('previews, signs and sends a payment, with a public receipt', async () => {
    const r = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '1' })
    // No identity check is needed to send: there are no tier limits.
    expect(r.blocked).toBe(false)
    expect(r.preview.summary).toMatch(/sending 1 XLM/)
    expect(r.preview.effects).toEqual([{ asset: 'XLM', delta: '-1', counterparty: payee }])
    expect(r.preview.risks.map((x: { code: string }) => x.code)).toEqual(expect.arrayContaining(['new_recipient']))
    expect(r.status).toBe(200)
    const receipt = await call('GET', `/v1/stellar/receipts/${r.result!.hash}`, undefined, false)
    expect(receipt.json).toMatchObject({ from: address, status: 'confirmed', payments: [{ asset: 'XLM', delta: '-1' }] })
    // Second payment: no longer a new recipient.
    const again = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '1' } })
    expect(again.json.preview.risks.map((x: { code: string }) => x.code)).not.toContain('new_recipient')
  })

  it('bridges out through 1Click: the user pays Klyro, Klyro pays the muxed deposit address, tracks it, and pays back a refund', async () => {
    const n = stellarNet(ctx)!
    oneClick.deposit = payee // any funded G account stands in for 1Click's deposit account

    const opts = await call('GET', '/v1/stellar/bridge/options', undefined, false)
    expect(opts.json.available).toBe(true)
    expect(opts.json.destinations).toEqual([{ assetId: BASE_USDC, chain: 'base', chainName: 'Base', symbol: 'USDC', decimals: 6 }])
    const wrong = await call('POST', `/v1/stellar/accounts/${address}/bridge`, { asset: 'XLM', amount: '1', destAsset: BASE_USDC, recipient: 'not-an-address' })
    expect(wrong.status).toBe(400)

    const evm = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
    const order = async () => {
      const q = await call('POST', `/v1/stellar/accounts/${address}/bridge`, { asset: 'XLM', amount: '1', destAsset: BASE_USDC, recipient: evm })
      expect(q.status).toBe(201)
      // Paid to Klyro (amount + fee); the bridge's deposit address is never shown.
      expect(q.json.action).toMatchObject({ type: 'transfer', asset: 'XLM', to: n.paymaster.publicKey(), amount: '1.003' })
      expect(JSON.stringify(q.json)).not.toMatch(/"M[A-Z2-7]{68}"/)
      expect(q.json.klyroFee).toEqual({ asset: 'XLM', amount: '0.003', bps: 30 })
      expect(q.json.order).toMatchObject({ asset: 'XLM', amount: '1', status: 'awaiting_deposit', expectedOut: '0.39', minOut: '0.3861', to: { chain: 'base', recipient: evm } })
      const sent = await signAndSend(q.json.action, pk, q.json.requestId)
      expect(sent.blocked ? sent.preview.risks.filter((r: { level: string }) => r.level === 'block') : []).toEqual([])
      expect(sent.preview.risks.map((r: { code: string }) => r.code)).toContain('bridge_fee')
      expect(sent.status).toBe(200)
      const o = (await call('GET', `/v1/stellar/accounts/${address}/bridge/${q.json.order.id}`)).json.order
      expect(o.status).toBe('deposited')
      return { id: q.json.order.id as string, memo: String(oneClick.memo - 1), hash: o.depositTx as string }
    }
    const a = await order()
    // Refunds go to a G account Klyro controls (1Click refuses contract addresses).
    expect(oneClick.quotes[0]).toMatchObject({ depositMode: 'MEMO', refundTo: n.paymaster.publicKey(), recipient: evm, amount: '10000000' })
    // The network delivered it to the deposit account with the memo as the muxed ID.
    let ops: any = null
    for (let i = 0; i < 15 && !ops?._embedded?.records?.length; i++) {
      await new Promise((r) => setTimeout(r, 1500))
      ops = await fetch(`https://horizon-testnet.stellar.org/transactions/${a.hash}/operations`, { signal: AbortSignal.timeout(10_000) })
        .then((r) => r.json())
        .catch(() => null)
    }
    // Klyro paid the bridge exactly the order's 1 XLM, from the paymaster; its 0.3% fee stayed.
    expect(ops._embedded.records[0].asset_balance_changes[0]).toMatchObject({ from: n.paymaster.publicKey(), to: payee, amount: '1.0000000', destination_muxed_id: a.memo })
    const dep = await call('POST', `/v1/stellar/accounts/${address}/bridge/${a.id}/deposit`, { txHash: 'ab'.repeat(32) })
    expect(dep.json.order).toMatchObject({ status: 'deposited', depositTx: a.hash, klyroFee: '0.003' })
    expect(oneClick.submitted).toEqual([{ txHash: a.hash, depositAddress: payee, memo: a.memo }])
    oneClick.status[a.memo] = { status: 'SUCCESS', swapDetails: { destinationChainTxHashes: [{ hash: '0xbeef', explorerUrl: '' }] } }
    const done = await call('GET', `/v1/stellar/accounts/${address}/bridge/${a.id}`)
    expect(done.json.order).toMatchObject({ status: 'success', destTx: '0xbeef' })

    // A bridge that fails: 1Click refunds Klyro, and the worker pays the user back once.
    const b = await order()
    oneClick.status[b.memo] = { status: 'REFUNDED', swapDetails: { refundedAmount: '9900000', refundReason: 'price moved' } }
    const before = await balance(n, n.xlmSac, address)
    await bridgeTick(ctx)
    await bridgeTick(ctx)
    // The bridge's refund plus Klyro's fee.
    expect((await balance(n, n.xlmSac, address)) - before).toBe(9_930_000n)
    const list = await call('GET', `/v1/stellar/accounts/${address}/bridge`)
    expect(list.json.items.map((o: { status: string }) => o.status)).toEqual(['refunded', 'success'])
    expect(list.json.items[0]).toMatchObject({ refund: { amount: '0.993', tx: expect.stringMatching(/^[0-9a-f]{64}$/) }, error: 'price moved' })
  })

  it('quotes the fee in USDC when asked, and blocks it without USDC', async () => {
    const p = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '1' }, feeMode: 'usdc' })
    expect(p.json.preview.feePaidBy).toBe('you')
    expect(p.json.preview.fee).toMatchObject({ asset: 'USDC' })
    expect(Number(p.json.preview.fee.amount)).toBeGreaterThanOrEqual(0.001)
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

  it('pays for a settings change itself and adds nothing to the next payment; earlier unpaid fees still settle', async () => {
    const n = stellarNet(ctx)!
    const owed = async () => (await ctx.db.query<{ usdc: string }>('select usdc::text from stellar_fees_owed where address = $1', [address])).rows[0]?.usdc ?? '0'
    await ctx.db.query('delete from stellar_fees_owed where address = $1', [address])
    const s = await signAndSend({ type: 'set_allowlist', on: false }, pk, undefined, 'usdc')
    expect(s.status).toBe(200)
    expect(s.preview).toMatchObject({ feePaidBy: 'Klyro', fee: null })
    expect(Number(await owed())).toBe(0)
    // A fee owed from before the change rides along with the next payment and is settled.
    await ctx.db.query(`insert into stellar_fees_owed (address, usdc) values ($1, 0.01) on conflict (address) do update set usdc = 0.01`, [address])
    const before = await balance(n, n.usdcSac, address)
    const r = await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '0.1' })
    expect(r.status).toBe(200)
    expect(r.preview).toMatchObject({ feePaidBy: 'Klyro', fee: { owed: '0.01', amount: '0.01' } })
    expect(r.preview.risks.map((x: { code: string }) => x.code)).toContain('fees_owed')
    expect(await balance(n, n.usdcSac, address)).toBe(before - toUnits('0.01'))
    expect(Number(await owed())).toBe(0)
  })

  it('refuses settings changes past the daily budget, but never the lock', async () => {
    const was = ctx.cfg.STELLAR_SETTINGS_PER_DAY
    ;(ctx.cfg as { STELLAR_SETTINGS_PER_DAY: number }).STELLAR_SETTINGS_PER_DAY = 0
    try {
      const blocked = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'set_allowlist', on: false } })
      expect(blocked.json.blocked).toBe(true)
      expect(blocked.json.preview.risks.map((r: { code: string }) => r.code)).toContain('settings_budget')
      const lock = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'lock' } })
      expect(lock.json.blocked).toBe(false)
      expect(lock.json.preview.fee).toBeNull()
    } finally {
      ;(ctx.cfg as { STELLAR_SETTINGS_PER_DAY: number }).STELLAR_SETTINGS_PER_DAY = was
    }
  })

  it('swaps XLM for USDC through Soroswap, signed by the passkey', async () => {
    const n = stellarNet(ctx)!
    const q = await call('GET', '/v1/stellar/swap/quote?from=XLM&to=USDC&amount=2', undefined, false)
    expect(q.status).toBe(200)
    expect(Number(q.json.minOut)).toBeGreaterThan(0)
    expect(Number(q.json.minOut)).toBeLessThan(Number(q.json.amountOut))
    expect(q.json).toMatchObject({ fee: '0.004', feeBps: 20 }) // 0.2% of 2 XLM
    const [xlm0, usdc0] = await Promise.all([balance(n, n.xlmSac, address), balance(n, n.usdcSac, address)])
    const r = await signAndSend({ type: 'swap', from: 'XLM', to: 'USDC', amount: '2', minOut: q.json.minOut, deadline: q.json.deadline })
    expect(r.blocked ? r.preview.risks.filter((x: { level: string }) => x.level === 'block') : []).toEqual([])
    expect(r.preview.effects).toEqual([
      { asset: 'XLM', delta: '-2', counterparty: n.swapRouter },
      { asset: 'USDC', delta: `+${q.json.minOut}`, counterparty: n.swapRouter },
    ])
    expect(r.preview.swapFee).toEqual({ asset: 'XLM', amount: '0.004', bps: 20 })
    expect(r.preview.risks.map((x: { code: string }) => x.code)).toContain('swap_fee')
    expect(r.status).toBe(200)
    const [xlm1, usdc1] = await Promise.all([balance(n, n.xlmSac, address), balance(n, n.usdcSac, address)])
    expect(xlm0 - xlm1).toBe(toUnits('2')) // 0.004 XLM to Klyro and 1.996 XLM swapped, in one transaction
    expect(usdc1 - usdc0).toBeGreaterThanOrEqual(toUnits(q.json.minOut))
    // A minimum the pool can't meet is refused before anything is signed.
    const greedy = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'swap', from: 'XLM', to: 'USDC', amount: '1', minOut: '1000', deadline: q.json.deadline } })
    expect(greedy.json.blocked).toBe(true)
    expect(greedy.json.preview.risks.map((x: { code: string }) => x.code)).toContain('simulation')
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

  it('cashes out USDC to a bank through Linq, with the Klyro fee, and pays back a failed payout', async () => {
    const n = stellarNet(ctx)!
    const s = server(n)
    // Linq's deposit account: a real testnet account holding a USDC trustline.
    await createClassic(n, linq.deposit.publicKey())
    const dep = await s.getAccount(linq.deposit.publicKey())
    const trust = new TransactionBuilder(dep, { fee: '1000', networkPassphrase: n.passphrase }).addOperation(Operation.changeTrust({ asset: new Asset('USDC', n.usdcIssuer) })).setTimeout(60).build()
    trust.sign(linq.deposit)
    const tsent = await s.sendTransaction(trust)
    expect((await s.pollTransaction(tsent.hash, { attempts: 30 })).status).toBe('SUCCESS')

    const opts = await call('GET', '/v1/stellar/cashout/options', undefined, false)
    expect(opts.json).toMatchObject({ enabled: true, rate: 1500, feeBps: 20, banks: [{ name: 'OPay', code: '100004' }, { name: 'United Bank for Africa', code: '033' }] })
    const vb = await call('POST', `/v1/stellar/accounts/${address}/cashout/verify-bank`, { bankCode: '033', accountNumber: '1234567890' })
    expect(vb.json).toMatchObject({ accountName: 'ADA OBI' })
    expect((await call('POST', `/v1/stellar/accounts/${address}/cashout/verify-bank`, { bankCode: '033', accountNumber: '0000000000' })).status).toBe(422)

    const order = async () => {
      const q = await call('POST', `/v1/stellar/accounts/${address}/cashout`, { bankCode: '033', accountNumber: '1234567890', amountNgn: 1500 })
      expect(q.status).toBe(201)
      expect(q.json.order).toMatchObject({ amountNgn: '1500', amountUsdc: '1', rate: '1500', status: 'awaiting_deposit', bank: { name: 'United Bank for Africa', accountLast4: '7890', accountName: 'ADA OBI' } })
      expect(q.json.klyroFee).toEqual({ asset: 'USDC', amount: '0.002', bps: 20 })
      // The user pays Klyro the amount plus the fee; Linq's deposit address is never shown.
      expect(q.json.action).toEqual({ type: 'transfer', asset: 'USDC', to: n.paymaster.publicKey(), amount: '1.002' })
      expect(JSON.stringify(q.json)).not.toContain(linq.deposit.publicKey())
      // Paying Klyro any other amount is refused before signing.
      expect((await call('POST', '/v1/stellar/prepare', { account: address, action: { ...q.json.action, amount: '1' }, requestId: q.json.requestId })).status).toBeGreaterThanOrEqual(400)
      const sent = await signAndSend(q.json.action, pk, q.json.requestId)
      expect(sent.blocked ? sent.preview.risks.filter((r: { level: string }) => r.level === 'block') : []).toEqual([])
      expect(sent.preview.risks.map((r: { code: string }) => r.code)).toContain('cashout_fee')
      expect(sent.status).toBe(200)
      const d = await call('POST', `/v1/stellar/accounts/${address}/cashout/${q.json.order.id}/deposit`, { txHash: sent.result!.hash })
      expect(d.json.order.status).toBe('deposited')
      return { id: q.json.order.id as string, hash: sent.result!.hash as string }
    }
    // What Klyro asked Linq for: exact naira, Stellar USDC, payout follows the deposit, refunds to the paymaster.
    const a = await order()
    expect(linq.orders[0]).toMatchObject({ amountNGN: 1500, chain: 'stellar', coin: 'usdc', manualDeposit: true, bankAccount: '1234567890', bankCode: '033', bankName: 'United Bank for Africa', accountName: 'ADA OBI', currency: 'NGN', refundAddress: n.paymaster.publicKey(), customerRef: address, idempotencyKey: a.id })
    expect(linq.keys.filter((k) => k).every((k) => k === 'biz_test_key')).toBe(true)
    // Klyro sent Linq exactly the order's 1 USDC and kept its 0.5% fee.
    expect(await balance(n, n.usdcSac, linq.deposit.publicKey())).toBe(10_000_000n)
    expect((await ctx.db.query('select deposit_tx, fee_usdc from cashout_orders where id = $1', [a.id])).rows[0]).toMatchObject({ fee_usdc: '0.002' })

    linq.status['linq-1'] = 'processing: in bank queue'
    await cashoutTick(ctx)
    expect((await call('GET', `/v1/stellar/accounts/${address}/cashout/${a.id}`)).json.order.status).toBe('processing')
    linq.status['linq-1'] = 'disbursed'
    // Linq's signed webhook moves it on; a forged one is refused.
    const raw = JSON.stringify({ event: 'order.completed', orderId: 'linq-1', amountNGN: 1500 })
    const bad = await app.request('/v1/webhooks/linq', { method: 'POST', headers: { 'content-type': 'application/json', 'x-linq-signature': 'sha256=' + '0'.repeat(64) }, body: raw })
    expect(bad.status).toBe(401)
    const good = await app.request('/v1/webhooks/linq', { method: 'POST', headers: { 'content-type': 'application/json', 'x-linq-signature': 'sha256=' + createHmac('sha256', 'whsec-test-secret').update(raw).digest('hex') }, body: raw })
    expect(good.status).toBe(200)
    const done = await call('GET', `/v1/stellar/accounts/${address}/cashout`)
    expect(done.json.items[0]).toMatchObject({ id: a.id, status: 'success', paidNgn: '1500', klyroFeeUsdc: '0.002' })
    expect(done.json.items[0].depositTx).toMatch(/^[0-9a-f]{64}$/) // Klyro's transfer to Linq

    // A payout that fails: Linq returns the USDC to the paymaster, and Klyro pays the user back once.
    const b = await order()
    const before = await balance(n, n.usdcSac, address)
    linq.status['linq-2'] = 'failed'
    await cashoutTick(ctx)
    expect((await call('GET', `/v1/stellar/accounts/${address}/cashout/${b.id}`)).json.order.status).toBe('refund_due')
    const back = new TransactionBuilder(await s.getAccount(linq.deposit.publicKey()), { fee: '1000', networkPassphrase: n.passphrase })
      .addOperation(Operation.payment({ destination: n.paymaster.publicKey(), asset: new Asset('USDC', n.usdcIssuer), amount: '1' }))
      .setTimeout(60)
      .build()
    back.sign(linq.deposit)
    const bsent = await s.sendTransaction(back)
    expect((await s.pollTransaction(bsent.hash, { attempts: 30 })).status).toBe('SUCCESS')
    let refunded: any = null
    for (let i = 0; i < 10 && refunded?.status !== 'refunded'; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      await cashoutTick(ctx)
      refunded = (await call('GET', `/v1/stellar/accounts/${address}/cashout/${b.id}`)).json.order
    }
    // Linq's 1 USDC plus Klyro's fee: a failed cash-out costs the user nothing.
    expect(refunded).toMatchObject({ status: 'refunded', refund: { amount: '1.002' } })
    expect(refunded.refund.tx).toMatch(/^[0-9a-f]{64}$/)
    expect(await balance(n, n.usdcSac, address)).toBe(before + 10_050_000n)
    await cashoutTick(ctx) // never twice
    expect(await balance(n, n.usdcSac, address)).toBe(before + 10_050_000n)
  })

  it('buys USDC with naira through Linq: NIN once, bank transfer, delivered via the paymaster only once it arrives', async () => {
    const n = stellarNet(ctx)!
    const s = server(n)
    const opts = await call('GET', '/v1/stellar/onramp/options', undefined, false)
    expect(opts.json).toMatchObject({ enabled: true, rate: 1500, feeBps: 20, minNgn: 1000 })
    expect((await call('GET', `/v1/stellar/accounts/${address}/onramp/customer`)).json.customer).toBeNull()
    expect((await call('POST', `/v1/stellar/accounts/${address}/onramp`, { amountNgn: 1500 })).json.code).toBe('customer_not_verified')
    const who = { firstName: 'Ada', lastName: 'Obi', email: 'ada@example.com', phone: '08012345678' }
    expect((await call('POST', `/v1/stellar/accounts/${address}/onramp/customer`, { ...who, nin: '00000000000' })).json.code).toBe('nin_not_verified')
    // A NIN already verified on someone else's wallet: said plainly, not as a provider error.
    const taken = await call('POST', `/v1/stellar/accounts/${address}/onramp/customer`, { ...who, nin: '33333333333' })
    expect([taken.status, taken.json.code]).toEqual([409, 'nin_in_use'])
    // Verified at Linq but the answer was lost: "already used" on the retry counts as verified.
    const ok = await call('POST', `/v1/stellar/accounts/${address}/onramp/customer`, { ...who, nin: '44444444444' })
    expect(ok.json).toEqual({ verified: true })
    // Verifying again later skips the NIN step: Linq already knows this customer.
    expect((await call('POST', `/v1/stellar/accounts/${address}/onramp/customer`, { ...who, nin: '55555555555' })).json).toEqual({ verified: true })
    expect((await call('GET', `/v1/stellar/accounts/${address}/onramp/customer`)).json.customer).toMatchObject({ ...who, verified: true })
    expect(JSON.stringify((await ctx.db.query('select * from linq_customers')).rows)).not.toContain('44444444444') // the NIN is never stored

    const o = await call('POST', `/v1/stellar/accounts/${address}/onramp`, { amountNgn: 1500 })
    expect(o.status).toBe(201)
    expect(o.json.order).toMatchObject({ amountUsdc: '1', feeUsdc: '0.002', deliverUsdc: '0.998', amountNgn: '1550', linqFeeNgn: '50', rate: '1500', status: 'awaiting_payment', payTo: { bank: 'Wema Bank', accountNumber: '9876543210' } })
    // Linq delivers to the paymaster (a G account); the customer reference hides the address.
    expect(linq.onramps[0]).toMatchObject({ amountStableCoin: 1, currency: 'NGN', walletAddress: n.paymaster.publicKey(), rate: 1500, coin: { stellar: true } })
    expect(linq.onramps[0].customerRef).toMatch(/^kly_[0-9a-f]{24}$/)
    const id = o.json.order.id
    linq.onrampStatus['onr-linq-1'] = 'fiat received'
    await onrampTick(ctx)
    expect((await call('GET', `/v1/stellar/accounts/${address}/onramp/${id}`)).json.order.status).toBe('processing')
    // Linq says completed, but nothing has reached the paymaster yet: nothing is delivered.
    const before = await balance(n, n.usdcSac, address)
    linq.onrampStatus['onr-linq-1'] = 'completed'
    await onrampTick(ctx)
    expect((await call('GET', `/v1/stellar/accounts/${address}/onramp/${id}`)).json.order).toMatchObject({ status: 'received', deliveredTx: null })
    expect(await balance(n, n.usdcSac, address)).toBe(before)

    // Linq's treasury (a stand-in G account holding USDC) pays the paymaster 1 USDC.
    const treasury = Keypair.random()
    await createClassic(n, treasury.publicKey())
    const t1 = new TransactionBuilder(await s.getAccount(treasury.publicKey()), { fee: '1000', networkPassphrase: n.passphrase }).addOperation(Operation.changeTrust({ asset: new Asset('USDC', n.usdcIssuer) })).setTimeout(60).build()
    t1.sign(treasury)
    expect((await s.pollTransaction((await s.sendTransaction(t1)).hash, { attempts: 30 })).status).toBe('SUCCESS')
    await paymasterTransfer(n, n.usdcSac, treasury.publicKey(), 10_000_000n)
    const pay = new TransactionBuilder(await s.getAccount(treasury.publicKey()), { fee: '1000', networkPassphrase: n.passphrase })
      .addOperation(Operation.payment({ destination: n.paymaster.publicKey(), asset: new Asset('USDC', n.usdcIssuer), amount: '1' }))
      .setTimeout(60)
      .build()
    pay.sign(treasury)
    expect((await s.pollTransaction((await s.sendTransaction(pay)).hash, { attempts: 30 })).status).toBe('SUCCESS')
    let got: any = null
    for (let i = 0; i < 10 && got?.status !== 'delivered'; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      await onrampTick(ctx)
      got = (await call('GET', `/v1/stellar/accounts/${address}/onramp/${id}`)).json.order
    }
    expect(got).toMatchObject({ status: 'delivered', deliverUsdc: '0.998' })
    expect(got.deliveredTx).toMatch(/^[0-9a-f]{64}$/)
    expect(await balance(n, n.usdcSac, address)).toBe(before + 9_950_000n)
    await onrampTick(ctx) // never twice
    expect(await balance(n, n.usdcSac, address)).toBe(before + 9_950_000n)
    // A second order for the same amount cannot claim the payment the first one used.
    const o2 = await call('POST', `/v1/stellar/accounts/${address}/onramp`, { amountNgn: 1500 })
    linq.onrampStatus['onr-linq-2'] = 'completed'
    await onrampTick(ctx)
    expect((await call('GET', `/v1/stellar/accounts/${address}/onramp/${o2.json.order.id}`)).json.order).toMatchObject({ status: 'received', deliveredTx: null })
  })

  it('approves a computer payment on the phone, and pays small amounts with a wallet PIN session key', async () => {
    const pcHeaders = { 'content-type': 'application/json', 'x-test-ip': '10.0.0.1', authorization: `Bearer ${token}`, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0' }
    const fileApproval = async (prepId: string) => (await (await app.request(`/v1/stellar/accounts/${address}/approvals`, { method: 'POST', headers: pcHeaders, body: JSON.stringify({ prepId }) })).json()) as { id: string }
    // The computer prepares a payment and files it for the phone.
    const p = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '0.1' }, feeMode: 'sponsored' })
    const ap = await fileApproval(p.json.id)
    const list = await call('GET', `/v1/stellar/accounts/${address}/approvals`)
    expect(list.json.items[0]).toMatchObject({ id: ap.id, device: 'Firefox on Linux', preview: { kind: 'transfer' } })
    // The phone gets the exact payload the server prepared, signs it with the passkey and submits.
    const g = await call('GET', `/v1/stellar/accounts/${address}/approvals/${ap.id}`)
    expect(g.json).toMatchObject({ status: 'pending', prepId: p.json.id, payload: p.json.payload })
    const s1 = await call('POST', '/v1/stellar/submit', { id: g.json.prepId, publicKey: pub, assertion: pk.assert(decodeB64(g.json.payload)) })
    expect(s1.status).toBe(200)
    const done = await call('GET', `/v1/stellar/accounts/${address}/approvals/${ap.id}`)
    expect(done.json).toMatchObject({ status: 'approved', result: { hash: s1.json.hash } })
    expect((await call('GET', `/v1/stellar/accounts/${address}/approvals`)).json.items.map((x: { id: string }) => x.id)).not.toContain(ap.id)
    // Declined on the phone: the prepared payment can no longer be signed.
    const p2 = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount: '0.1' }, feeMode: 'sponsored' })
    const ap2 = await fileApproval(p2.json.id)
    expect((await call('POST', `/v1/stellar/accounts/${address}/approvals/${ap2.id}/decline`, {})).json).toEqual({ status: 'declined' })
    expect((await call('POST', '/v1/stellar/submit', { id: p2.json.id, publicKey: pub, assertion: pk.assert(decodeB64(p2.json.payload)) })).json.code).toBe('expired')

    // Wallet PIN: a session key with a 1 XLM allowance, approved once by the passkey.
    const pin = Keypair.random()
    const made = await signAndSend({ type: 'create_session', sessionKey: pin.publicKey(), asset: 'XLM', limit: '1', expiresAt: Math.floor(Date.now() / 1000) + 86_400, label: 'Wallet PIN' })
    expect(made.status).toBe(200)
    const sessionPay = async (amount: string, signer = pin) => {
      const q = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to: payee, amount }, feeMode: 'sponsored' })
      return call('POST', '/v1/stellar/submit-session', { id: q.json.id, sessionKey: pin.publicKey(), signature: b64(signer.sign(Buffer.from(decodeB64(q.json.payload)))) })
    }
    const before = await balance(stellarNet(ctx)!, stellarNet(ctx)!.xlmSac, payee)
    const ok = await sessionPay('0.3')
    expect(ok.status).toBe(200)
    expect(await balance(stellarNet(ctx)!, stellarNet(ctx)!.xlmSac, payee)).toBe(before + 3_000_000n)
    expect((await sessionPay('0.8')).json.code).toBe('session_limit') // 0.7 left
    expect((await sessionPay('0.1', Keypair.random())).status).toBe(401) // not the session's key
  })

  it('pays out a claim link once: the first claimer takes the allowance, later claims and cancelled links fail', async () => {
    // The link's key: any recipient, exactly 0.4 XLM, approved once by the passkey.
    const link = Keypair.random()
    expect((await signAndSend({ type: 'create_session', sessionKey: link.publicKey(), asset: 'XLM', limit: '0.4', expiresAt: Math.floor(Date.now() / 1000) + 86_400, recipient: null, label: 'Claim link' })).status).toBe(200)
    const st = await call('GET', `/v1/stellar/accounts/${address}/sessions/${link.publicKey()}`)
    expect(st.json).toMatchObject({ limit: '0.4', spent: '0', asset: 'XLM', recipient: null })
    // The claimer is a stranger: no sign-in, just the key from the link.
    const claimTo = async (to: string, amount: string) => {
      const q = await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'XLM', to, amount }, feeMode: 'sponsored' })
      return call('POST', '/v1/stellar/submit-session', { id: q.json.id, sessionKey: link.publicKey(), signature: b64(link.sign(Buffer.from(decodeB64(q.json.payload)))) })
    }
    const before = await balance(stellarNet(ctx)!, stellarNet(ctx)!.xlmSac, payee)
    expect((await claimTo(payee, '0.4')).status).toBe(200)
    expect(await balance(stellarNet(ctx)!, stellarNet(ctx)!.xlmSac, payee)).toBe(before + 4_000_000n)
    expect((await call('GET', `/v1/stellar/accounts/${address}/sessions/${link.publicKey()}`)).json.spent).toBe('0.4')
    // A second person opening the same link finds nothing left.
    expect((await claimTo(payee, '0.4')).json.code).toBe('session_limit')

    // A cancelled link is gone from the contract, so it cannot be claimed.
    const other = Keypair.random()
    expect((await signAndSend({ type: 'create_session', sessionKey: other.publicKey(), asset: 'XLM', limit: '0.2', expiresAt: Math.floor(Date.now() / 1000) + 86_400, recipient: null, label: 'Claim link' })).status).toBe(200)
    expect((await signAndSend({ type: 'revoke_session', sessionKey: other.publicKey() })).status).toBe(200)
    expect((await call('GET', `/v1/stellar/accounts/${address}/sessions/${other.publicKey()}`)).status).toBe(404)
  })

  it('rents premium IDs by the year: quote, pay Klyro, granted on payment; renew adds the years; a new name holds the old', async () => {
    const n = stellarNet(ctx)!
    await paymasterTransfer(n, n.usdcSac, address, 40_000_000n) // 4 USDC: 0.5 + 1 + 0.5
    // Four characters: premium.
    const four = () => `t${Math.random().toString(36).slice(2, 5).padEnd(3, 'x')}`
    const [name, next] = [four(), four()]
    const buy = async (nm: string, months = 12) => {
      const o = await call('POST', `/v1/stellar/accounts/${address}/username/order`, { name: nm, months })
      expect(o.status).toBe(201)
      expect(o.json.action).toEqual({ type: 'transfer', asset: 'USDC', to: n.paymaster.publicKey(), amount: String((0.5 * months) / 12) })
      const paid = await signAndSend(o.json.action, pk, o.json.requestId)
      expect(paid.status).toBe(200)
      return o.json
    }
    expect((await call('GET', `/v1/stellar/accounts/${address}/username/quote?name=@${name.toUpperCase()}`)).json).toMatchObject({ name, available: true, renew: false, tier: 'premium', priceUsdc: '0.5', per: 'year', months: [12, 24, 36] })
    expect((await call('POST', `/v1/stellar/accounts/${address}/username/order`, { name, months: 2 })).json.code).toBe('invalid_months')
    expect((await call('GET', `/v1/stellar/accounts/${address}/username/quote?name=klyro_help`)).json).toMatchObject({ available: false })
    // Not granted until it is paid.
    expect((await call('POST', `/v1/stellar/accounts/${address}/username/order`, { name })).status).toBe(201)
    expect((await call('GET', `/v1/stellar/usernames/${name}`)).status).toBe(404)
    expect((await buy(name)).kind).toBe('buy')
    expect((await call('GET', `/v1/stellar/usernames/@${name}`)).json).toEqual({ name, address })
    const first = new Date((await call('GET', `/v1/stellar/usernames?address=${address}`)).json.expiresAt).getTime()
    expect(first).toBeGreaterThan(Date.now() + 360 * 86_400_000)
    expect(first).toBeLessThan(Date.now() + 370 * 86_400_000)
    // Renewing the same name adds the years paid for.
    expect((await buy(name, 24)).kind).toBe('renew')
    const second = new Date((await call('GET', `/v1/stellar/usernames?address=${address}`)).json.expiresAt).getTime()
    expect(second - first).toBeGreaterThan(725 * 86_400_000)
    // Buying another name replaces the first, which still finds this wallet for a while.
    await buy(next)
    expect((await call('GET', `/v1/stellar/usernames?address=${address}`)).json.name).toBe(next)
    expect((await call('GET', `/v1/stellar/usernames/${name}`)).json).toEqual({ name: next, address, was: name })
    // Past its grace period a name stops paying; within it, it still belongs to its wallet.
    await ctx.db.query(`update stellar_usernames set expires_at = now() - interval '5 days' where address = $1`, [address])
    expect((await call('GET', `/v1/stellar/usernames/${next}`)).json.address).toBe(address)
    await ctx.db.query(`update stellar_usernames set expires_at = now() - interval '8 days' where address = $1`, [address])
    expect((await call('GET', `/v1/stellar/usernames/${next}`)).status).toBe(404)
  })

  it('links a phone number by SMS code, then finds the wallet by that number', async () => {
    const phone = '0803 555 0' + String(Date.now()).slice(-3)
    const start = await call('POST', `/v1/stellar/accounts/${address}/phone/start`, { phone })
    expect(start.json).toMatchObject({ sentTo: expect.stringMatching(/^0803•••/) })
    const text = sms.at(-1)!
    expect(text).toMatchObject({ to: expect.stringMatching(/^2348035550\d{3}$/), api_key: 'termii-test-key', channel: 'dnd' })
    const code = /(\d{6})/.exec(text.sms)![1]
    // Not linked until the code is right; a wrong code counts against the tries.
    const wrong = code === '000000' ? '111111' : '000000'
    expect((await call('POST', `/v1/stellar/accounts/${address}/phone/verify`, { phone, code: wrong })).json.code).toBe('code_wrong')
    expect((await call('GET', `/v1/stellar/accounts/${address}/phone-lookup?phone=${encodeURIComponent(phone)}`)).status).toBe(404)
    expect((await call('POST', `/v1/stellar/accounts/${address}/phone/verify`, { phone, code })).status).toBe(200)
    // Any way of writing the number finds the wallet.
    const intl = '+234' + phone.replace(/\s/g, '').slice(1)
    expect((await call('GET', `/v1/stellar/accounts/${address}/phone-lookup?phone=${encodeURIComponent(intl)}`)).json).toMatchObject({ address })
    // A code works once.
    expect((await call('POST', `/v1/stellar/accounts/${address}/phone/verify`, { phone, code })).json.code).toBe('code_expired')
    // Looking numbers up needs a signed-in wallet.
    expect((await call('GET', `/v1/stellar/accounts/${address}/phone-lookup?phone=${encodeURIComponent(phone)}`, undefined, false)).status).toBe(401)
    expect((await call('DELETE', `/v1/stellar/accounts/${address}/phone`)).status).toBe(200)
    expect((await call('GET', `/v1/stellar/accounts/${address}/phone-lookup?phone=${encodeURIComponent(phone)}`)).status).toBe(404)
  })

  it('asks a wallet in its app: pay or decline; sums the month by kind; texts an electricity token', async () => {
    const n = stellarNet(ctx)!
    const requester = n.paymaster.publicKey() // a real account with a USDC trustline, standing in for another wallet
    // Asking: signed-in only, not yourself, at most three open asks to one wallet.
    const stranger = Keypair.random().publicKey()
    expect((await call('POST', `/v1/stellar/accounts/${address}/asks`, { payer: stranger, asset: 'USDC', amount: '1' }, false)).status).toBe(401)
    expect((await call('POST', `/v1/stellar/accounts/${address}/asks`, { payer: address, asset: 'USDC', amount: '1' })).status).toBe(400)
    for (let i = 0; i < 3; i++) expect((await call('POST', `/v1/stellar/accounts/${address}/asks`, { payer: stranger, asset: 'USDC', amount: '1', memo: `ask ${i}` })).status).toBe(201)
    expect((await call('POST', `/v1/stellar/accounts/${address}/asks`, { payer: stranger, asset: 'USDC', amount: '1' })).json.code).toBe('too_many_asks')
    expect((await call('GET', `/v1/stellar/pay/requests?to=${address}`)).json.items[0]).toMatchObject({ payer: stranger, status: 'open' })

    // Asked of this wallet: it shows up, can be paid with the request, or declined (then it can't be paid).
    const ask = async (amount: string) => {
      const id = `ask${Date.now()}${Math.floor(Math.random() * 1000)}`
      await ctx.db.query(`insert into payment_requests (id, network, to_address, payer_address, asset, amount, memo, expires_at) values ($1, $2, $3, $4, 'USDC', $5, 'Lunch', now() + interval '1 day')`, [id, n.name, requester, address, amount])
      return id
    }
    const payMe = await ask('0.25')
    const noThanks = await ask('0.5')
    const incoming = await call('GET', `/v1/stellar/accounts/${address}/asks/incoming`)
    expect(incoming.json.items.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([payMe, noThanks]))
    expect(incoming.json.items.find((x: { id: string }) => x.id === payMe)).toMatchObject({ from: requester, amount: '0.25', memo: 'Lunch' })
    const paid = await signAndSend({ type: 'transfer', asset: 'USDC', to: requester, amount: '0.25' }, pk, payMe)
    expect(paid.status).toBe(200)
    expect((await call('GET', `/v1/stellar/pay/requests/${payMe}`)).json.status).toBe('paid')
    expect((await call('POST', `/v1/stellar/accounts/${address}/asks/${noThanks}/decline`, {})).status).toBe(200)
    expect((await call('POST', `/v1/stellar/accounts/${address}/asks/${noThanks}/decline`, {})).status).toBe(404)
    expect((await call('GET', `/v1/stellar/pay/requests/${noThanks}`)).json.status).toBe('declined')
    expect((await call('POST', '/v1/stellar/prepare', { account: address, action: { type: 'transfer', asset: 'USDC', to: requester, amount: '0.5' }, requestId: noThanks })).json.code).toBe('request_closed')
    expect((await call('GET', `/v1/stellar/accounts/${address}/asks/incoming`)).json.items.map((x: { id: string }) => x.id)).not.toContain(noThanks)

    // Electricity: the token is texted to the wallet's linked number.
    const phone = '0806 555 0' + String(Date.now()).slice(-3)
    await call('POST', `/v1/stellar/accounts/${address}/phone/start`, { phone })
    const code = /(\d{6})/.exec(sms.at(-1)!.sms)![1]
    expect((await call('POST', `/v1/stellar/accounts/${address}/phone/verify`, { phone, code })).status).toBe(200)
    const o = await call('POST', `/v1/stellar/accounts/${address}/bills`, { productId: 'ikeja-electric:prepaid', customerId: '45012345678', amountNgn: 1000 })
    expect(o.status).toBe(201)
    expect((await signAndSend({ type: 'transfer', asset: 'USDC', to: o.json.to, amount: o.json.amountUsdc }, pk, o.json.requestId)).status).toBe(200)
    const bill = (await call('GET', `/v1/stellar/accounts/${address}/bills`)).json.items[0]
    expect(bill.token).toMatch(/\d{4}-/)
    expect(sms.at(-1)).toMatchObject({ to: expect.stringMatching(/^2348065550/), sms: expect.stringContaining(bill.token) })
    await call('DELETE', `/v1/stellar/accounts/${address}/phone`)

    // The month: the request payment counts as people, the electricity as bills.
    const m = await call('GET', `/v1/stellar/accounts/${address}/month`)
    expect(m.status).toBe(200)
    expect(m.json.month).toBe(new Date().toISOString().slice(0, 7))
    expect(m.json.out.people.usd).toBeGreaterThanOrEqual(0.25)
    expect(m.json.out.bills).toMatchObject({ count: expect.any(Number) })
    expect(m.json.out.bills.usd).toBeGreaterThanOrEqual(Number(o.json.amountUsdc))
    expect(m.json.outUsd).toBeCloseTo(Object.values(m.json.out as Record<string, { usd: number }>).reduce((x, v) => x + v.usd, 0))
    expect((await call('GET', `/v1/stellar/accounts/${address}/month?month=2020-01`)).json).toMatchObject({ outUsd: 0, inUsd: 0 })
    expect((await call('GET', `/v1/stellar/accounts/${address}/month`, undefined, false)).status).toBe(401)
  })

  it('takes deposits at a G address with a memo and forwards them to the wallet, once', async () => {
    const n = stellarNet(ctx)!
    const s = server(n)
    // The shared deposit account: a real testnet account with a USDC trustline.
    await createClassic(n, depositKp.publicKey())
    const t = new TransactionBuilder(await s.getAccount(depositKp.publicKey()), { fee: '1000', networkPassphrase: n.passphrase }).addOperation(Operation.changeTrust({ asset: new Asset('USDC', n.usdcIssuer) })).setTimeout(60).build()
    t.sign(depositKp)
    expect((await s.pollTransaction((await s.sendTransaction(t)).hash, { attempts: 30 })).status).toBe('SUCCESS')

    const d = await call('GET', `/v1/stellar/accounts/${address}/deposit`)
    expect(d.json.address).toBe(depositKp.publicKey())
    expect(d.json.memo).toMatch(/^1\d{7,}$/)
    expect(d.json.muxed).toMatch(/^M[A-Z2-7]{68}$/)
    expect((await call('GET', `/v1/stellar/accounts/${address}/deposit`)).json.memo).toBe(d.json.memo) // stable

    // From an exchange or wallet: a plain payment to the G address with the memo.
    const sender = Keypair.random()
    await createClassic(n, sender.publicKey())
    const pay = async (amount: string, memo: string) => {
      const tx = new TransactionBuilder(await s.getAccount(sender.publicKey()), { fee: '1000', networkPassphrase: n.passphrase })
        .addOperation(Operation.payment({ destination: depositKp.publicKey(), asset: Asset.native(), amount }))
        .addMemo(Memo.id(memo))
        .setTimeout(60)
        .build()
      tx.sign(sender)
      expect((await s.pollTransaction((await s.sendTransaction(tx)).hash, { attempts: 30 })).status).toBe('SUCCESS')
    }
    const before = await balance(n, n.xlmSac, address)
    await pay('1', d.json.memo)
    await pay('0.1', '999') // a memo no wallet has
    // From a smart wallet: a contract transfer to the M address (the memo travels as the muxed ID).
    const viaM = await signAndSend({ type: 'transfer', asset: 'XLM', to: d.json.muxed, amount: '0.5' })
    expect(viaM.status).toBe(200)
    const afterSend = await balance(n, n.xlmSac, address)
    let rows: any[] = []
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 2500))
      await depositTick(ctx)
      rows = (await ctx.db.query('select status, memo, amount, address from stellar_deposits order by created_at')).rows
      if (rows.filter((x) => x.status === 'forwarded').length >= 2 && rows.length >= 3) break
    }
    expect(rows.filter((x) => x.status === 'forwarded').map((x) => [x.memo, Number(x.amount)])).toEqual(expect.arrayContaining([[d.json.memo, 1], [d.json.memo, 0.5]]))
    expect(rows.find((x) => x.memo === '999')).toMatchObject({ status: 'unmatched', address: null })
    expect(await balance(n, n.xlmSac, address)).toBe(afterSend + 15_000_000n) // 1 + 0.5 forwarded
    expect(afterSend).toBe(before - 5_000_000n)
    await depositTick(ctx) // never twice
    expect(await balance(n, n.xlmSac, address)).toBe(afterSend + 15_000_000n)
    const tl = await call('GET', `/v1/stellar/accounts/${address}/timeline`)
    expect(tl.json.items.some((e: { title: string }) => e.title === 'Received 1 XLM')).toBe(true)
  })

  it('gives developer access by invitation: apply, staff approve, invite code unlocks the console once', async () => {
    const adminH = { 'content-type': 'application/json', authorization: `Bearer ${await createStaffSession(ctx, 'ops@klyro.test')}`, 'x-test-ip': '10.0.0.4' }
    // Without access, a wallet can't create apps.
    const no = await call('POST', `/v1/stellar/accounts/${address}/apps`, { name: 'Too early' })
    expect([no.status, no.json.code]).toEqual([403, 'developer_access_required'])
    expect((await call('GET', `/v1/stellar/accounts/${address}/developer`)).json).toMatchObject({ approved: false })
    const ap = await call('POST', '/v1/connect/access-requests', { name: 'Ada Obi', company: 'StakeSync', email: 'dev@stakesync.example', website: 'https://stakesync.example', useCase: 'Users buy staking credits with naira inside our app.', volume: '500 orders a month' }, false)
    expect(ap.json).toMatchObject({ status: 'pending' })
    // Staff only.
    expect((await app.request('/v1/connect/admin/access-requests')).status).toBe(401)
    const list = await (await app.request('/v1/connect/admin/access-requests?status=pending', { headers: adminH })).json() as { items: { id: string; company: string }[] }
    expect(list.items.find((x) => x.id === ap.json.id)).toMatchObject({ company: 'StakeSync' })
    const ok = await (await app.request(`/v1/connect/admin/access-requests/${ap.json.id}/approve`, { method: 'POST', headers: adminH, body: '{}' })).json() as { code: string; request: { status: string } }
    expect(ok.code).toMatch(/^KLY-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    expect(ok.request.status).toBe('approved')
    expect((await call('POST', `/v1/stellar/accounts/${address}/developer`, { code: 'KLY-AAAA-BBBB' })).json.code).toBe('bad_code')
    expect((await call('POST', `/v1/stellar/accounts/${address}/developer`, { code: ok.code.toLowerCase() })).json).toEqual({ approved: true, company: 'StakeSync' })
    expect((await call('GET', `/v1/stellar/accounts/${address}/developer`)).json).toMatchObject({ approved: true, company: 'StakeSync' })
    // The code worked once: it can't unlock another wallet, and the request is marked used.
    const after = await (await app.request('/v1/connect/admin/access-requests?status=redeemed', { headers: adminH })).json() as { items: { id: string }[] }
    expect(after.items.map((x) => x.id)).toContain(ap.json.id)
    expect((await call('POST', `/v1/stellar/accounts/${address}/apps`, { name: 'Now allowed' })).status).toBe(201)
  })

  it('buys airtime through Linq: USDC to Linq at the locked rate, delivered when Linq completes, refunded when it fails', async () => {
    const n = stellarNet(ctx)!
    const cfg = ctx.cfg as { BILLS_PROVIDER?: string }
    cfg.BILLS_PROVIDER = 'linq'
    try {
      const cat = await call('GET', '/v1/stellar/bills/catalog?category=airtime')
      expect(cat.json).toMatchObject({ provider: 'linq', ngnPerUsd: 1500, needsCustomer: true })
      expect(cat.json.items.map((x: { id: string }) => x.id)).toEqual(['linq-airtime:MTN', 'linq-airtime:Airtel', 'linq-airtime:Glo', 'linq-airtime:9mobile'])
      expect((await call('GET', '/v1/stellar/bills/catalog?category=data')).json.items).toEqual([]) // not yet documented by Linq
      expect((await call('POST', `/v1/stellar/accounts/${address}/bills`, { productId: 'linq-airtime:MTN', customerId: '08031234567', amountNgn: 50 })).status).toBe(400)

      const linqBefore = await balance(n, n.usdcSac, linq.deposit.publicKey())
      const o = await call('POST', `/v1/stellar/accounts/${address}/bills`, { productId: 'linq-airtime:MTN', customerId: '08031234567', amountNgn: 500 })
      expect(o.status).toBe(201)
      expect(o.json.amountUsdc).toBe('0.34') // ₦500 at ₦1,500 per dollar, rounded up to the cent
      const paid = await signAndSend({ type: 'transfer', asset: 'USDC', to: o.json.to, amount: '0.34' }, pk, o.json.requestId)
      expect(paid.status).toBe(200)
      // Klyro opened the Linq order with its customer, the paymaster as refund address, and a rate that pays exactly ₦500.
      expect(linq.bills.at(-1)).toMatchObject({ billCategory: 'airtime', provider: 'MTN', customerId: '08031234567', amountNgn: 500, amountStableCoin: 0.34, refundAddress: n.paymaster.publicKey() })
      expect(linq.bills.at(-1).customerRef).toMatch(/\S/)
      expect(linq.bills.at(-1).rate * 0.34).toBeGreaterThanOrEqual(499.99)
      expect(linq.bills.at(-1).rate * 0.34).toBeLessThanOrEqual(500)
      expect(await balance(n, n.usdcSac, linq.deposit.publicKey())).toBe(linqBefore + toUnits('0.34'))
      let list = await call('GET', `/v1/stellar/accounts/${address}/bills`)
      expect(list.json.items[0]).toMatchObject({ id: o.json.orderId, status: 'paid' })
      await billsTick(ctx) // Linq still working: nothing changes
      expect((await call('GET', `/v1/stellar/accounts/${address}/bills`)).json.items[0].status).toBe('paid')
      linq.billStatus[`bill-linq-${linq.bills.length}`] = 'completed'
      await billsTick(ctx)
      list = await call('GET', `/v1/stellar/accounts/${address}/bills`)
      expect(list.json.items[0]).toMatchObject({ id: o.json.orderId, status: 'delivered' })

      // Linq fails the next one: the user gets the USDC back from Klyro.
      const before = await balance(n, n.usdcSac, address)
      const f = await call('POST', `/v1/stellar/accounts/${address}/bills`, { productId: 'linq-airtime:Glo', customerId: '08051234567', amountNgn: 300 })
      expect((await signAndSend({ type: 'transfer', asset: 'USDC', to: f.json.to, amount: f.json.amountUsdc }, pk, f.json.requestId)).status).toBe(200)
      linq.billStatus[`bill-linq-${linq.bills.length}`] = 'failed'
      await billsTick(ctx)
      list = await call('GET', `/v1/stellar/accounts/${address}/bills`)
      expect(list.json.items[0]).toMatchObject({ id: f.json.orderId, status: 'refunded', error: 'Biller rejected the payment' })
      expect(await balance(n, n.usdcSac, address)).toBe(before)
      await billsTick(ctx) // never refunded twice
      expect(await balance(n, n.usdcSac, address)).toBe(before)
    } finally {
      cfg.BILLS_PROVIDER = 'mock'
    }
  })

  it('lets a Connect app collect naira from its users: verify once, order, USDC to the app, signed webhook', async () => {
    const n = stellarNet(ctx)!
    const s = server(n)
    const port = (globalThis as { hookPort?: number }).hookPort
    const made = await call('POST', `/v1/stellar/accounts/${address}/apps`, { name: 'StakeSync', webhookUrl: `http://localhost:${port}/naira` })
    expect(made.status).toBe(201)
    const { apiKey, webhookSecret } = made.json
    const k = async (method: string, path: string, b?: unknown) => {
      const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-klyro-key': apiKey, 'x-test-ip': '10.0.0.3' }, body: b === undefined ? undefined : JSON.stringify(b) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    expect((await k('GET', '/v1/connect/naira/rate')).json).toMatchObject({ rate: 1500, per: 'USDC', feeBps: 20, minNgn: 1000 })
    expect((await app.request('/v1/connect/naira/rate')).status).toBe(401) // the API key is required
    // An order for a user the app has not verified is refused.
    const early = await k('POST', '/v1/connect/naira/orders', { customerRef: 'user_42', amountNgn: 3000, idempotencyKey: 'credits-0001' })
    expect([early.status, early.json.code]).toEqual([400, 'customer_not_verified'])
    const v = await k('POST', '/v1/connect/naira/customers', { customerRef: 'user_42', firstName: 'Tobi', lastName: 'Ade', email: 'tobi@example.com', phone: '08098765432', nin: '66666666666' })
    expect(v.json).toEqual({ customerRef: 'user_42', verified: true })
    expect((await k('GET', '/v1/connect/naira/customers/user_42')).json).toEqual({ customerRef: 'user_42', verified: true })

    const o = await k('POST', '/v1/connect/naira/orders', { customerRef: 'user_42', amountNgn: 3000, idempotencyKey: 'credits-0001', metadata: { credits: 300 } })
    expect(o.status).toBe(201)
    expect(o.json.order).toMatchObject({ customerRef: 'user_42', amountUsdc: '2', feeUsdc: '0.01', deliverUsdc: '1.99', status: 'awaiting_payment', settleTo: address, metadata: { credits: 300 }, payTo: { bank: 'Wema Bank' } })
    const again = await k('POST', '/v1/connect/naira/orders', { customerRef: 'user_42', amountNgn: 3000, idempotencyKey: 'credits-0001' })
    expect(again.json).toMatchObject({ replayed: true, order: { id: o.json.order.id } }) // same key, same order
    // The app's order never shows up as the developer's own purchase.
    expect((await call('GET', `/v1/stellar/accounts/${address}/onramp`)).json.items.map((x: { id: string }) => x.id)).not.toContain(o.json.order.id)

    // The user pays; Linq completes and sends 2 USDC to the paymaster; Klyro forwards 1.99 to the app.
    const linqId = `onr-linq-${linq.onramps.length}`
    linq.onrampStatus[linqId] = 'completed'
    const treasury = Keypair.random()
    await createClassic(n, treasury.publicKey())
    const t1 = new TransactionBuilder(await s.getAccount(treasury.publicKey()), { fee: '1000', networkPassphrase: n.passphrase }).addOperation(Operation.changeTrust({ asset: new Asset('USDC', n.usdcIssuer) })).setTimeout(60).build()
    t1.sign(treasury)
    expect((await s.pollTransaction((await s.sendTransaction(t1)).hash, { attempts: 30 })).status).toBe('SUCCESS')
    await paymasterTransfer(n, n.usdcSac, treasury.publicKey(), 20_000_000n)
    const before = await balance(n, n.usdcSac, address)
    const pay = new TransactionBuilder(await s.getAccount(treasury.publicKey()), { fee: '1000', networkPassphrase: n.passphrase })
      .addOperation(Operation.payment({ destination: n.paymaster.publicKey(), asset: new Asset('USDC', n.usdcIssuer), amount: '2' }))
      .setTimeout(60)
      .build()
    pay.sign(treasury)
    expect((await s.pollTransaction((await s.sendTransaction(pay)).hash, { attempts: 30 })).status).toBe('SUCCESS')
    let got: any = null
    for (let i = 0; i < 10 && got?.status !== 'delivered'; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      await onrampTick(ctx)
      got = (await k('GET', `/v1/connect/naira/orders/${o.json.order.id}`)).json.order
    }
    expect(got).toMatchObject({ status: 'delivered', deliverUsdc: '1.99' })
    expect(await balance(n, n.usdcSac, address)).toBe(before + 19_900_000n)
    // The app hears about it, signed with its webhook secret, with its own metadata to credit the user.
    hooks.length = 0
    await webhookTick(ctx)
    const h = hooks.find((x) => JSON.parse(x.body).event === 'naira.order.delivered')!
    expect(h).toBeTruthy()
    const [ts, v1] = String(h.headers['x-klyro-signature']).split(',').map((x) => x.split('=')[1])
    expect(v1).toBe(signWebhook(webhookSecret, Number(ts), h.body))
    expect(JSON.parse(h.body).data).toMatchObject({ id: o.json.order.id, customerRef: 'user_42', status: 'delivered', metadata: { credits: 300 } })
    expect((await k('GET', '/v1/connect/naira/orders?customerRef=user_42')).json.items).toHaveLength(1)
  })

  it('lets a Connect app pay naira into bank accounts: the app pays Klyro with a memo, Klyro funds Linq and keeps its fee, refunds come back to it', async () => {
    const n = stellarNet(ctx)!
    const s = server(n)
    const port = (globalThis as { hookPort?: number }).hookPort
    const made = await call('POST', `/v1/stellar/accounts/${address}/apps`, { name: 'StakeSync payouts', webhookUrl: `http://localhost:${port}/payouts` })
    const { apiKey, webhookSecret } = made.json
    const k = async (method: string, path: string, b?: unknown) => {
      const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-klyro-key': apiKey, 'x-test-ip': '10.0.0.5' }, body: b === undefined ? undefined : JSON.stringify(b) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    expect((await k('GET', '/v1/connect/naira/banks')).json.items).toContainEqual({ name: 'OPay', code: '100004' })
    expect((await k('POST', '/v1/connect/naira/verify-bank', { bankCode: '033', accountNumber: '1234567890' })).json).toEqual({ accountName: 'ADA OBI' })
    const p1 = await k('POST', '/v1/connect/naira/payouts', { bankCode: '033', accountNumber: '1234567890', amountNgn: 1500, idempotencyKey: 'payout-0001', customerRef: 'user_42', metadata: { withdrawal: 'w_9' } })
    expect(p1.status).toBe(201)
    // The app pays Klyro's deposit account (amount + 0.5%) with this payout's memo; never Linq directly.
    expect(p1.json.deposit).toMatchObject({ address: depositKp.publicKey(), asset: 'USDC', amount: '1.002', payoutUsdc: '1', klyroFeeUsdc: '0.002', memo: expect.stringMatching(/^\d{16,}$/) })
    expect(p1.json.deposit.muxed).toMatch(/^M/)
    expect(JSON.stringify(p1.json)).not.toContain(linq.deposit.publicKey())
    expect(p1.json.payout).toMatchObject({ amountNgn: '1500', status: 'awaiting_deposit', customerRef: 'user_42', refundTo: address, metadata: { withdrawal: 'w_9' }, bank: { accountName: 'ADA OBI', accountLast4: '7890' } })
    expect((await k('POST', '/v1/connect/naira/payouts', { bankCode: '033', accountNumber: '1234567890', amountNgn: 1500, idempotencyKey: 'payout-0001' })).json).toMatchObject({ replayed: true, payout: { id: p1.json.payout.id } })
    // Linq asked to refund failures to the paymaster (a G account), never to the app's contract.
    expect(linq.orders[linq.orders.length - 1]).toMatchObject({ refundAddress: n.paymaster.publicKey(), manualDeposit: true, customerRef: expect.stringMatching(/^app_[\w-]+:user_42$/) })
    // The app pays from its own Stellar account (here: the paymaster stands in), with the memo.
    const appPays = async (memo: string, amount: string) => {
      const t = new TransactionBuilder(await s.getAccount(n.paymaster.publicKey()), { fee: '1000', networkPassphrase: n.passphrase })
        .addOperation(Operation.payment({ destination: depositKp.publicKey(), asset: new Asset('USDC', n.usdcIssuer), amount }))
        .addMemo(Memo.id(memo))
        .setTimeout(60)
        .build()
      t.sign(n.paymaster)
      expect((await s.pollTransaction((await s.sendTransaction(t)).hash, { attempts: 30 })).status).toBe('SUCCESS')
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 1500))
        await depositTick(ctx)
        if ((await ctx.db.query(`select 1 from stellar_deposits where memo = $1 and status <> 'forwarding'`, [memo])).rowCount) return
      }
    }
    const linqBefore = await balance(n, n.usdcSac, linq.deposit.publicKey())
    const depBefore = await balance(n, n.usdcSac, depositKp.publicKey())
    await appPays(p1.json.deposit.memo, '1.002')
    expect((await k('GET', `/v1/connect/naira/payouts/${p1.json.payout.id}`)).json.payout.status).toBe('deposited')
    // Linq got exactly the payout; Klyro kept its 0.5%.
    expect(await balance(n, n.usdcSac, linq.deposit.publicKey())).toBe(linqBefore + 10_000_000n)
    expect(await balance(n, n.usdcSac, depositKp.publicKey())).toBe(depBefore + 50_000n)
    const l1 = `linq-${linq.orders.length}`
    linq.status[l1] = 'processing: in bank queue'
    await cashoutTick(ctx)
    linq.status[l1] = 'disbursed'
    await cashoutTick(ctx)
    expect((await k('GET', `/v1/connect/naira/payouts/${p1.json.payout.id}`)).json.payout.status).toBe('success')

    // Paying too little is sent straight back to the app, and the payout stops.
    const short = await k('POST', '/v1/connect/naira/payouts', { bankCode: '033', accountNumber: '1234567890', amountNgn: 1500, idempotencyKey: 'payout-short' })
    const appBefore = await balance(n, n.usdcSac, address)
    await appPays(short.json.deposit.memo, '1')
    expect((await k('GET', `/v1/connect/naira/payouts/${short.json.payout.id}`)).json.payout).toMatchObject({ status: 'failed', error: expect.stringMatching(/1.002 was due/) })
    expect(await balance(n, n.usdcSac, address)).toBe(appBefore + 10_000_000n)

    // A payout that fails after Klyro funded it: Linq refunds to the paymaster, Klyro returns it and its fee to the app.
    const p2 = await k('POST', '/v1/connect/naira/payouts', { bankCode: '033', accountNumber: '1234567890', amountNgn: 1500, idempotencyKey: 'payout-0002' })
    await appPays(p2.json.deposit.memo, '1.002')
    const l2 = `linq-${linq.orders.length}`
    linq.status[l2] = 'failed'
    await cashoutTick(ctx)
    expect((await k('GET', `/v1/connect/naira/payouts/${p2.json.payout.id}`)).json.payout.status).toBe('refund_due')
    const before = await balance(n, n.usdcSac, address)
    const back = new TransactionBuilder(await s.getAccount(linq.deposit.publicKey()), { fee: '1000', networkPassphrase: n.passphrase })
      .addOperation(Operation.payment({ destination: n.paymaster.publicKey(), asset: new Asset('USDC', n.usdcIssuer), amount: '1' }))
      .setTimeout(60)
      .build()
    back.sign(linq.deposit)
    expect((await s.pollTransaction((await s.sendTransaction(back)).hash, { attempts: 30 })).status).toBe('SUCCESS')
    let got: any = null
    for (let i = 0; i < 10 && got?.status !== 'refunded'; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      await cashoutTick(ctx)
      got = (await k('GET', `/v1/connect/naira/payouts/${p2.json.payout.id}`)).json.payout
    }
    expect(got).toMatchObject({ status: 'refunded', refund: { amount: '1.002' } })
    expect(await balance(n, n.usdcSac, address)).toBe(before + 10_050_000n)
    // Signed webhooks for each step, with the app's own metadata.
    hooks.length = 0
    await webhookTick(ctx)
    const events = hooks.map((h) => JSON.parse(h.body)).filter((b) => b.event.startsWith('naira.payout.'))
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(['naira.payout.success', 'naira.payout.refunded']))
    const h = hooks.find((x) => JSON.parse(x.body).event === 'naira.payout.success')!
    const [ts, v1] = String(h.headers['x-klyro-signature']).split(',').map((x) => x.split('=')[1])
    expect(v1).toBe(signWebhook(webhookSecret, Number(ts), h.body))
    expect(JSON.parse(h.body).data).toMatchObject({ id: p1.json.payout.id, metadata: { withdrawal: 'w_9' } })
    // App payouts never show up as the developer's own cash-outs.
    expect((await call('GET', `/v1/stellar/accounts/${address}/cashout`)).json.items.map((x: { id: string }) => x.id)).not.toContain(p1.json.payout.id)
  })

  it('charges developers from a prepaid USDC balance: top up by memo, calls are free, each transaction costs $0.01, new requests stop below zero', async () => {
    const n = stellarNet(ctx)!
    const s = server(n)
    const bill = await call('GET', `/v1/stellar/accounts/${address}/developer/billing`)
    expect(bill.json).toMatchObject({ balanceUsd: 0, topUp: { address: depositKp.publicKey(), asset: 'USDC', memo: expect.stringMatching(/^\d{16,}$/) }, pricing: { usdPerTransaction: 0.01, paymentFeeBps: 50 } })
    expect(bill.json.topUp.muxed).toMatch(/^M/)
    const made = await call('POST', `/v1/stellar/accounts/${address}/apps`, { name: 'Billing test' })
    const key = made.json.apiKey
    const appId = made.json.id
    const rate = async () => {
      const r = await app.request('/v1/connect/naira/rate', { headers: { 'x-klyro-key': key, 'x-test-ip': '10.0.0.8' } })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    const request = async () => {
      const r = await app.request('/v1/connect/payment-requests', { method: 'POST', headers: { 'x-klyro-key': key, 'x-test-ip': '10.0.0.8', 'content-type': 'application/json' }, body: JSON.stringify({ to: address, asset: 'USDC', amount: '1' }) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    // Calls are free, however many: never billed, never stopped.
    await ctx.db.query(`update dev_usage set count = 100000 where app_id = $1 and metric = 'call'`, [appId])
    expect((await rate()).status).toBe(200)

    // Top up 0.01 USDC to the deposit account with the developer's memo.
    const t = new TransactionBuilder(await s.getAccount(n.paymaster.publicKey()), { fee: '1000', networkPassphrase: n.passphrase })
      .addOperation(Operation.payment({ destination: depositKp.publicKey(), asset: new Asset('USDC', n.usdcIssuer), amount: '0.01' }))
      .addMemo(Memo.id(bill.json.topUp.memo))
      .setTimeout(60)
      .build()
    t.sign(n.paymaster)
    expect((await s.pollTransaction((await s.sendTransaction(t)).hash, { attempts: 30 })).status).toBe('SUCCESS')
    let after: any = null
    for (let i = 0; i < 10 && !(after?.balanceUsd > 0); i++) {
      await new Promise((r) => setTimeout(r, 1500))
      await depositTick(ctx)
      after = (await call('GET', `/v1/stellar/accounts/${address}/developer/billing`)).json
    }
    expect(after.balanceUsd).toBeCloseTo(0.01, 7)
    expect(after.topups[0]).toMatchObject({ usd: 0.01 })
    await depositTick(ctx) // credited once
    expect((await call('GET', `/v1/stellar/accounts/${address}/developer/billing`)).json.balanceUsd).toBeCloseTo(0.01, 7)

    expect((await rate()).status).toBe(200)
    expect((await call('GET', `/v1/stellar/accounts/${address}/developer/billing`)).json.balanceUsd).toBeCloseTo(0.01, 7)
    // A Klyro user's $10 payment to the app: $0.01 for the transaction plus 0.5% ($0.05). Below zero,
    // the app can still read but starts nothing new.
    await meter(ctx, appId, 'payment', 10)
    expect((await call('GET', `/v1/stellar/accounts/${address}/developer/billing`)).json.balanceUsd).toBeCloseTo(-0.05, 7)
    expect((await rate()).status).toBe(200)
    const stop = await request()
    expect([stop.status, stop.json.code]).toEqual([402, 'balance_required'])
    // Normally the 0.5% comes out of the payment itself: only the $0.01 transaction fee is billed.
    await meter(ctx, appId, 'payment', 10, { feeTaken: true })
    expect((await call('GET', `/v1/stellar/accounts/${address}/developer/billing`)).json.balanceUsd).toBeCloseTo(-0.06, 7)
  })

  it('refuses to delete an account that still holds money, and says what to move', async () => {
    const h = { authorization: `Bearer ${token}`, 'x-test-ip': '10.0.0.7' }
    const check = await app.request(`/v1/stellar/accounts/${address}/close`, { headers: h })
    const j = (await check.json()) as { ok: boolean; why: string[]; left: Record<string, string> }
    expect(j.ok).toBe(false)
    expect(Number(j.left.XLM ?? 0) + Number(j.left.USDC ?? 0)).toBeGreaterThan(0)
    expect(j.why[0]).toMatch(/still holds/)
    const del = await app.request(`/v1/stellar/accounts/${address}`, { method: 'DELETE', headers: h })
    expect(del.status).toBe(409)
    expect((await app.request(`/v1/stellar/accounts/${address}`, { method: 'DELETE' })).status).toBe(401)
  })

  it('runs Klyro Admin: staff sign in by email, see what needs attention, forward a lost deposit', async () => {
    const n = stellarNet(ctx)!
    const opsH = { 'content-type': 'application/json', authorization: `Bearer ${await createStaffSession(ctx, 'ops@klyro.test')}`, 'x-test-ip': '10.0.0.6' }
    const userH = { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-test-ip': '10.0.0.6' }
    const req = async (h: Record<string, string>, method: string, path: string, b?: unknown) => {
      const r = await app.request(path, { method, headers: h, body: b === undefined ? undefined : JSON.stringify(b) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    // A wallet session is never staff; only a staff email's session is.
    expect((await req(userH, 'GET', '/v1/admin/me')).status).toBe(401)
    expect((await req(userH, 'POST', '/v1/admin/staff', { email: 'eve@example.com' })).status).toBe(401)
    expect((await req(opsH, 'GET', '/v1/admin/me')).json).toMatchObject({ staff: true, email: 'ops@klyro.test' })
    // Staff add a teammate by email; their session works until they are removed.
    expect((await req(opsH, 'POST', '/v1/admin/staff', { email: 'Ada@Klyro.test' })).json).toEqual({ ok: true })
    const adaH = { ...opsH, authorization: `Bearer ${await createStaffSession(ctx, 'ada@klyro.test')}` }
    expect((await req(adaH, 'GET', '/v1/connect/admin/access-requests')).status).toBe(200)
    expect((await req(adaH, 'DELETE', '/v1/admin/staff/ops@klyro.test')).status).toBe(400) // fixed on the server
    expect((await req(opsH, 'DELETE', '/v1/admin/staff/ada@klyro.test')).json).toEqual({ ok: true })
    expect((await req(adaH, 'GET', '/v1/admin/me')).status).toBe(401)
    // The browser and user page read every table; staff actions are audited.
    expect((await req(opsH, 'GET', '/v1/admin/catalog')).json.resources.length).toBeGreaterThan(20)
    expect((await req(opsH, 'GET', `/v1/admin/browse/events?address=${address}`)).json.total).toBeGreaterThan(0)
    expect((await req(opsH, 'GET', `/v1/admin/users/${address}`)).json.account).toMatchObject({ address })
    expect((await req(opsH, 'GET', '/v1/admin/browse/audit?q=ada@klyro.test')).json.total).toBeGreaterThanOrEqual(2)

    const ov = await req(opsH, 'GET', '/v1/admin/overview')
    expect(ov.json.counts.wallets).toBeGreaterThanOrEqual(1)
    expect(ov.json.attention.depUnmatched).toBeGreaterThanOrEqual(1) // the deposit with an unknown memo
    expect(ov.json.accounts.paymaster).toMatchObject({ address: n.paymaster.publicKey(), exists: true })

    // Forward the deposit that arrived with an unknown memo to the wallet it was meant for.
    const lost = (await req(opsH, 'GET', '/v1/admin/deposits?status=unmatched')).json.items.find((d: { memo: string }) => d.memo === '999')
    expect(lost).toMatchObject({ asset: 'XLM', status: 'unmatched' })
    const before = await balance(n, n.xlmSac, address)
    const f = await req(opsH, 'POST', `/v1/admin/deposits/${encodeURIComponent(lost.opId)}/forward`, { wallet: address, note: 'Customer sent the wrong memo' })
    expect(f.json.ok).toBe(true)
    expect(await balance(n, n.xlmSac, address)).toBe(before + 1_000_000n)
    expect((await req(opsH, 'POST', `/v1/admin/deposits/${encodeURIComponent(lost.opId)}/forward`, { wallet: address })).status).toBe(404) // never twice
    expect((await req(opsH, 'POST', `/v1/admin/deposits/${encodeURIComponent(lost.opId)}/resolve`, { note: 'done' })).status).toBe(404) // already forwarded

    // Naira orders and apps.
    expect((await req(opsH, 'GET', '/v1/admin/orders?type=cashout&filter=all')).json.items.length).toBeGreaterThan(0)
    const apps = (await req(opsH, 'GET', '/v1/admin/apps')).json.items
    const one = apps.find((a: { revoked: boolean }) => !a.revoked)
    expect(one).toMatchObject({ company: 'StakeSync' })
    expect((await req(opsH, 'POST', `/v1/admin/apps/${one.id}/revoke`, {})).json).toEqual({ ok: true })
    expect((await req(opsH, 'GET', '/v1/admin/apps')).json.items.find((a: { id: string }) => a.id === one.id).revoked).toBe(true)
  })

  it('shows a verified merchant by name once Klyro verifies it', async () => {
    const reg = await call('POST', `/v1/stellar/accounts/${address}/merchant`, { name: 'Mama Put Kitchen', address: payee, category: 'food' })
    expect(reg.status).toBe(201)
    expect((await call('GET', `/v1/stellar/merchants/lookup?address=${payee}`)).json.merchant).toBeNull() // pending: never shown
    const mine = await call('GET', `/v1/stellar/accounts/${address}/merchant`)
    const res = await app.request(`/v1/stellar/admin/merchants/${mine.json.items[0].id}/review`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await createStaffSession(ctx, 'ops@klyro.test')}` }, body: JSON.stringify({ approve: true }) })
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
    expect((await withKey('GET', `/v1/connect/payment-requests/${pr.json.id}`)).json).toMatchObject({ status: 'paid', paidBy: address, to: payee, asset: 'XLM', amount: '0.2', memo: 'Tournament entry', paidTx: paid.result!.hash, paidAmount: '0.2', klyroFee: '0.001', receivedAmount: '0.199', paidAt: expect.any(String) })
    // From the transaction back to the request (the browser lost the id).
    expect((await withKey('GET', `/v1/connect/payment-requests?paidTx=${paid.result!.hash}`)).json.items).toMatchObject([{ id: pr.json.id, memo: 'Tournament entry' }])
    expect((await withKey('GET', `/v1/connect/payment-requests?paidTx=${'0'.repeat(64)}`)).json.items).toEqual([])
    // Any amount: what was paid is recorded. A memoId makes the request pay a muxed M address, whose ID goes on-chain.
    const open = await withKey('POST', '/v1/connect/payment-requests', { to: payee, memoId: '42', asset: 'XLM', memo: 'Tip' })
    expect(open.json.to).toMatch(/^M/)
    expect((await signAndSend({ type: 'transfer', asset: 'XLM', to: open.json.to, amount: '0.15' }, pk, open.json.id)).status).toBe(200)
    expect((await withKey('GET', `/v1/connect/payment-requests/${open.json.id}`)).json).toMatchObject({ status: 'paid', amount: null, paidAmount: '0.15', klyroFee: '0.00075', receivedAmount: '0.14925' })
    expect((await withKey('POST', '/v1/connect/payment-requests', { to: open.json.to, memoId: '1', asset: 'XLM' })).json.code).toBe('bad_memo_id')
    // feePaidBy 'payer': the fee is added on top and the app receives the full amount. Retries with the same key replay.
    const body = { to: payee, asset: 'XLM', amount: '0.2', feePaidBy: 'payer', idempotencyKey: 'order-payer-1', metadata: { orderId: 7 } }
    const pp = await withKey('POST', '/v1/connect/payment-requests', body)
    expect(pp.json).toMatchObject({ feePaidBy: 'payer', requestedAmount: '0.2', metadata: { orderId: 7 }, replayed: false })
    expect((await withKey('POST', '/v1/connect/payment-requests', body)).json).toMatchObject({ id: pp.json.id, replayed: true })
    expect((await signAndSend({ type: 'transfer', asset: 'XLM', to: payee, amount: '0.2' }, pk, pp.json.id)).status).toBe(200)
    expect((await withKey('GET', `/v1/connect/payment-requests/${pp.json.id}`)).json).toMatchObject({ status: 'paid', requestedAmount: '0.2', paidAmount: '0.201', fee: '0.001', receivedAmount: '0.2', metadata: { orderId: 7 } })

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
    const session = Keypair.random()
    const s = await signAndSend({ type: 'create_session', sessionKey: session.publicKey(), asset: 'XLM', limit: '3', expiresAt: Math.floor(Date.now() / 1000) + 3 * 86_400, recipient: payee, label: 'Rent' })
    expect(s.status).toBe(200)
    const r = await call('POST', `/v1/stellar/accounts/${address}/recurring`, { to: payee, asset: 'XLM', amount: '1', everySecs: 86_400, firstAt: Math.floor(Date.now() / 1000) - 1, label: 'Rent', sessionSecret: session.secret() })
    expect(r.status).toBe(201)
    await recurringTick(ctx)
    const list = await call('GET', `/v1/stellar/accounts/${address}/recurring`)
    expect(list.json.items[0]).toMatchObject({ runs: 1, lastError: null, active: true })
    const timeline = await call('GET', `/v1/stellar/accounts/${address}/timeline?limit=200`)
    const titles = timeline.json.items.map((e: { title: string }) => e.title)
    expect(titles).toEqual(expect.arrayContaining(['Account created', 'Signed in', 'Emergency lock', 'Unlock the account', 'Add device "Test phone"']))
    expect(titles.some((t: string) => /recurring: Rent/.test(t))).toBe(true)
  })
})
