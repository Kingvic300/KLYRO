/** Guardian recovery, email codes, email guardian and notifications, end to end through the API with real Solana execution. */
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest'
import { Keypair } from '@solana/web3.js'
import { ed25519 } from '@noble/curves/ed25519.js'
import { encodeInitRecoveryMessage } from '@klyro/sdk/protocol'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { recoveryTick } from '../src/service/recovery/recovery'
import { notifyTick } from '../src/service/notify/notify'
import { MemoryProvider } from '../src/gateway/email'
import { b64url, sha256 } from '../src/utils/encoding'
import { Api, closeCtx, fundSol, newAccount, signIn, signedRelay, testCtx, VirtualPasskey, waitFor } from './helpers'

let ctx: Ctx
let app: ReturnType<typeof createApp>
let mail: MemoryProvider
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)?.[1] ?? ''

beforeAll(async () => {
  mail = new MemoryProvider()
  ctx = await testCtx({}, { email: mail })
  await ctx.redis.flushdb()
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))

async function verifyEmail(api: Api, address: string) {
  expect((await api.post('/v1/auth/email/start', { email: address })).status).toBe(200)
  const r = await api.post('/v1/auth/email/verify', { email: address, code: codeIn(mail.last(address)!.text) })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
}

async function setRecovery(api: Api, pk: VirtualPasskey, guardians: string[], threshold: number, timelockSecs: number) {
  const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'set_recovery', guardians, threshold, timelockSecs }, { json: { type: 'set_recovery', guardians, threshold, timelockSecs } }))
  expect(r.status, JSON.stringify(r.body)).toBe(202)
  expect((await waitFor(ctx, api, r.body.id)).status).toBe('confirmed')
}

async function openRecovery(api: Api, account: string, newPk: VirtualPasskey, o: { signWith?: VirtualPasskey; tamper?: (b: any) => void } = {}) {
  const st = (await api.get(`/v1/recovery/state?account=${account}`)).body
  const expiresAt = Math.floor(Date.now() / 1000) + 300
  const msg = encodeInitRecoveryMessage({ chainId: st.chainId, programId: st.programId, smartAccount: account, newPublicKey: newPk.publicKey, kind: newPk.kind, epoch: st.epoch, expiresAt: BigInt(expiresAt) })
  const body: any = { account, newSigner: { publicKey: b64url(newPk.publicKey), kind: newPk.kind, credentialId: newPk.credentialId }, expiresAt, assertion: (o.signWith ?? newPk).assert(sha256(msg)) }
  if (o.signWith) body.assertion.credentialId = newPk.credentialId
  o.tamper?.(body)
  return api.post('/v1/recovery', body)
}

const guardianSign = (g: Keypair, view: any) => b64url(ed25519.sign(Buffer.from(view.approvalMessage.base64, 'base64'), g.secretKey.slice(0, 32)))

describe('guardian recovery through the API', () => {
  const g0 = Keypair.generate()
  const g1 = Keypair.generate()
  let owner: Awaited<ReturnType<typeof newAccount>>
  let ownerApi: Api
  let emailGuardian: string
  const address = 'owner@example.test'

  beforeAll(async () => {
    ownerApi = new Api(app)
    owner = await newAccount(ownerApi)
    await fundSol(owner.vault, 50_000_000)
    await verifyEmail(ownerApi, address)
    const eg = await ownerApi.post('/v1/guardians/email')
    expect(eg.status, JSON.stringify(eg.body)).toBe(201)
    emailGuardian = eg.body.guardian
    await setRecovery(ownerApi, owner.pk, [g0.publicKey.toBase58(), g1.publicKey.toBase58(), emailGuardian], 2, 6)
  })

  it('locks the email address while an email guardian exists', async () => {
    const r = await ownerApi.post('/v1/auth/email/start', { email: 'attacker@example.test' })
    expect([r.status, r.body.code]).toEqual([409, 'email_locked'])
    const d = await ownerApi.del('/v1/guardians/email')
    expect([d.status, d.body.code]).toEqual([409, 'guardian_active'])
  })

  it('refuses a recovery request without proof of possession of the new signer, or with altered parameters', async () => {
    const api = new Api(app)
    const fresh = new VirtualPasskey()
    const noPop = await openRecovery(api, owner.address, fresh, { signWith: new VirtualPasskey() })
    expect([noPop.status, noPop.body.code]).toEqual([401, 'signature_mismatch'])
    const swapped = await openRecovery(api, owner.address, fresh, { tamper: (b) => (b.newSigner.publicKey = b64url(new VirtualPasskey().publicKey)) })
    expect(swapped.status).toBe(401)
  })

  it('runs the full recovery: alerts, unauthorized and duplicate approvals, email guardian, timelock, rotation, revocation', async () => {
    const device = new Api(app)
    const fresh = new VirtualPasskey()
    const opened = await openRecovery(device, owner.address, fresh)
    expect(opened.status, JSON.stringify(opened.body)).toBe(201)
    const id = opened.body.id
    expect([opened.body.status, opened.body.approvals, opened.body.threshold]).toEqual(['pending', 0, 2])
    // Concurrent duplicate open is idempotent.
    const again = await openRecovery(device, owner.address, fresh)
    expect([again.status, again.body.id]).toEqual([200, id])

    // The owner is alerted with a cancel link that, on its own, authorizes nothing.
    await notifyTick(ctx)
    const alert = mail.sent.find((m) => m.to === address && m.subject.includes('recovery started'))!
    expect(alert).toBeTruthy()
    const token = /#cancel=([A-Za-z0-9_-]+)/.exec(alert.text)![1]
    const link = await new Api(app).get(`/v1/recovery/cancel-link/${token}`)
    expect([link.status, link.body.id, link.body.status]).toEqual([200, id, 'pending'])

    const stranger = Keypair.generate()
    const bad1 = await device.post(`/v1/recovery/${id}/approve`, { guardian: stranger.publicKey.toBase58(), signature: guardianSign(stranger, opened.body) })
    expect([bad1.status, bad1.body.code]).toEqual([403, 'not_a_guardian'])
    const bad2 = await device.post(`/v1/recovery/${id}/approve`, { guardian: g0.publicKey.toBase58(), signature: guardianSign(g1, opened.body) })
    expect([bad2.status, bad2.body.code]).toEqual([400, 'signature_mismatch'])
    const a1 = await device.post(`/v1/recovery/${id}/approve`, { guardian: g0.publicKey.toBase58(), signature: guardianSign(g0, opened.body) })
    expect([a1.status, a1.body.approvals], JSON.stringify(a1.body)).toEqual([200, 1])
    const dup = await device.post(`/v1/recovery/${id}/approve`, { guardian: g0.publicKey.toBase58(), signature: guardianSign(g0, opened.body) })
    expect([dup.status, dup.body.approvals]).toEqual([200, 1])

    // Email guardian: needs a fresh code bound to THIS request.
    expect((await device.post(`/v1/recovery/${id}/email/start`)).body.sent).toBe(true)
    const code = codeIn(mail.last(address)!.text)
    const wrong = await device.post(`/v1/recovery/${id}/email/approve`, { code: code === '000000' ? '111111' : '000000' })
    expect([wrong.status, wrong.body.code]).toEqual([400, 'invalid_code'])
    const ok = await device.post(`/v1/recovery/${id}/email/approve`, { code })
    expect([ok.status, ok.body.approvals], JSON.stringify(ok.body)).toEqual([200, 2])
    expect(ok.body.executableAt).toBeTruthy()
    expect((await device.post(`/v1/recovery/${id}/email/approve`, { code })).status).toBe(400) // single use

    // Before the timelock the worker cannot execute.
    await recoveryTick(ctx)
    expect((await device.get(`/v1/recovery/${id}`)).body.status).toBe('pending')
    await sleep(7_000)
    await recoveryTick(ctx)
    const done = (await device.get(`/v1/recovery/${id}`)).body
    expect(done.status, JSON.stringify(done)).toBe('executed')
    expect(done.signatures.execute).toBeTruthy()

    // Old sessions are gone, the old passkey cannot sign in or relay; the recovered one can.
    expect((await ownerApi.get('/v1/accounts/me')).status).toBe(401)
    expect((await signIn(new Api(app), owner.pk)).status).toBe(401)
    const s = await signIn(new Api(app), fresh, 'lookup')
    expect([s.status, s.body.account.address]).toEqual([200, owner.address])
    const newApi = new Api(app, s.body.session.accessToken)
    const me = (await newApi.get('/v1/accounts/me')).body
    expect(me.signers.map((x: any) => x.publicKey)).toEqual([b64url(fresh.publicKey)])
    const to = Keypair.generate().publicKey.toBase58()
    await fundSol(to, 1_000_000)
    const oldTry = await signedRelay(newApi, owner.pk, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n })
    const rejected = await newApi.post('/v1/relay', oldTry)
    expect([rejected.status, rejected.body.code]).toEqual([400, 'signature_mismatch'])
    const pay = await newApi.post('/v1/relay', await signedRelay(newApi, fresh, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n }))
    expect((await waitFor(ctx, newApi, pay.body.id)).status).toBe('confirmed')
    await notifyTick(ctx)
    expect(mail.sent.some((m) => m.to === address && m.subject.includes('recovery completed'))).toBe(true)
  })
})

describe('owner cancellation and restricted signers', () => {
  it('lets the owner cancel a hostile recovery with a passkey-signed action', async () => {
    const api = new Api(app)
    const owner = await newAccount(api)
    const g = Keypair.generate()
    await setRecovery(api, owner.pk, [g.publicKey.toBase58()], 1, 5)
    const hostile = new VirtualPasskey()
    const opened = await openRecovery(new Api(app), owner.address, hostile)
    expect(opened.status).toBe(201)
    const a = await new Api(app).post(`/v1/recovery/${opened.body.id}/approve`, { guardian: g.publicKey.toBase58(), signature: guardianSign(g, opened.body) })
    expect(a.body.approvals).toBe(1)
    const action = { type: 'cancel_recovery' as const, newPublicKey: hostile.publicKey, epoch: opened.body.epoch }
    const req = await signedRelay(api, owner.pk, action, { json: { type: 'cancel_recovery', newPublicKey: b64url(hostile.publicKey), epoch: opened.body.epoch } })
    const c = await api.post(`/v1/recovery/${opened.body.id}/cancel`, req)
    expect(c.status, JSON.stringify(c.body)).toBe(202)
    expect((await waitFor(ctx, api, c.body.id)).status).toBe('confirmed')
    await sleep(6_000)
    await recoveryTick(ctx)
    expect((await api.get(`/v1/recovery/${opened.body.id}`)).body.status).toBe('cancelled')
    expect((await api.get('/v1/accounts/me')).body.signers).toHaveLength(1) // still the owner
  })

  it('refuses management actions from a browser-key signer before paying anything', async () => {
    const api = new Api(app)
    const bk = new VirtualPasskey({ kind: 'browser' })
    await newAccount(api, bk)
    const g = Keypair.generate().publicKey.toBase58()
    const r = await api.post('/v1/relay', await signedRelay(api, bk, { type: 'set_recovery', guardians: [g], threshold: 1, timelockSecs: 60 }, { json: { type: 'set_recovery', guardians: [g], threshold: 1, timelockSecs: 60 } }))
    expect([r.status, r.body.code]).toEqual([403, 'restricted_signer'])
  })
})

describe('email codes', () => {
  it('enforces 3 sends an hour, 5 attempts, expiry, purpose binding and single use', async () => {
    const api = new Api(app)
    const { address } = await newAccount(api)
    const to = `codes-${address.slice(0, 6)}@example.test`.toLowerCase()
    for (let i = 0; i < 3; i++) expect((await api.post('/v1/auth/email/start', { email: to })).status).toBe(200)
    const fourth = await api.post('/v1/auth/email/start', { email: to })
    expect([fourth.status, fourth.body.code]).toEqual([429, 'veil_rate_limited'])
    const code = codeIn(mail.last(to)!.text)
    const wrong = code === '123456' ? '654321' : '123456'
    for (let i = 0; i < 4; i++) expect((await api.post('/v1/auth/email/verify', { email: to, code: wrong })).body.code).toBe('invalid_code')
    const fifth = await api.post('/v1/auth/email/verify', { email: to, code: wrong })
    expect(fifth.body.error).toContain('last attempt')
    const locked = await api.post('/v1/auth/email/verify', { email: to, code })
    expect(locked.status).toBe(400) // the right code no longer works after 5 failures
    const { rows } = await ctx.db.query('select code_hash from email_codes order by created_at desc limit 1')
    expect(Buffer.from(rows[0].code_hash).toString()).not.toContain(code) // stored only as a digest
  })

  it('consumes a code exactly once under concurrent use, and rejects an expired code', async () => {
    const api = new Api(app)
    await newAccount(api)
    const to = `race-${Date.now()}@example.test`
    await api.post('/v1/auth/email/start', { email: to })
    const code = codeIn(mail.last(to)!.text)
    const results = await Promise.all(Array.from({ length: 5 }, () => api.post('/v1/auth/email/verify', { email: to, code })))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    await api.post('/v1/auth/email/start', { email: to })
    await ctx.db.query(`update email_codes set expires_at = now() - interval '1 second' where address = $1 and consumed_at is null`, [to])
    expect((await api.post('/v1/auth/email/verify', { email: to, code: codeIn(mail.last(to)!.text) })).body.code).toBe('code_expired')
  })

  it('retries notification delivery after a provider outage', async () => {
    const api = new Api(app)
    const { address } = await newAccount(api)
    const to = `retry-${address.slice(0, 6)}@example.test`.toLowerCase()
    await verifyEmail(api, to)
    const { rows } = await ctx.db.query('select id from accounts where address = $1', [address])
    const { enqueue } = await import('../src/service/notify/notify')
    while ((await notifyTick(ctx)) > 0);
    await enqueue(ctx.db, { accountId: Number(rows[0].id), kind: 'signer_added', dedupeKey: `t:${address}`, data: { kind: 'webauthn' } })
    mail.fail = 1
    await notifyTick(ctx)
    const n1 = (await ctx.db.query(`select status, attempts from notifications where dedupe_key = $1`, [`email:t:${address}`])).rows[0]
    expect(n1).toEqual({ status: 'failed', attempts: 1 })
    await ctx.db.query(`update notifications set next_attempt_at = now() where dedupe_key = $1`, [`email:t:${address}`])
    await notifyTick(ctx)
    expect((await ctx.db.query(`select status from notifications where dedupe_key = $1`, [`email:t:${address}`])).rows[0].status).toBe('sent')
  })
})

describe('program id sanity', () => {
  it('uses the deployed program', () => expect(inject('programId')).toBe('FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b'))
})
