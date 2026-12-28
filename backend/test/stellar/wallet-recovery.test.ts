/** Email recovery and the recovery code: what is refused, what is stored, and who can be blocked. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { privateKeyToAccount } from 'viem/accounts'
import { createApp } from '../../src/app'
import { MemoryProvider } from '../../src/gateway/email'
import { addressOwner, isAddressOwner, ownerSync } from '../../src/gateway/evm-wallet'
import { vaultMessage } from '../../src/service/recovery-code.service'
import { findAccounts, recentRecoveries, recoveriesTick, recoveryStarted, sendRecoveryLink } from '../../src/service/admin/recoveries'
import { askForHelp, finishApproval, startApproval, type Staff } from '../../src/service/admin/staff-recovery'
import { createStaffSession } from '../../src/service/admin/admin'
import { allowed } from '../../src/service/admin/roles'
import { findAndSend } from '../../src/service/stellar/email-recovery'
import { sha256 } from '../../src/utils/encoding'
import { createHash } from 'node:crypto'
import { ORIGIN, VirtualPasskey, closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'

const chain = vi.hoisted(() => ({ state: {} as Record<string, any>, sent: [] as any[] }))
vi.mock('../../src/service/stellar/state', async (orig) => ({
  ...(await orig<object>()),
  readAccount: async (_n: unknown, a: string) => chain.state[a] ?? { exists: false, passkeys: [], recoveryConfig: null, recovery: null },
  readKeys: async (_n: unknown, a: string) => chain.state[a] ?? { passkeys: [], recoveryConfig: null },
}))
vi.mock('../../src/service/stellar/core', async (orig) => ({ ...(await orig<object>()), paymasterInvoke: async (...a: unknown[]) => (chain.sent.push(a), { hash: 'x' }) }))

const guardian = Keypair.random()
const ENV = { EMAIL_PROVIDER: 'console', STELLAR_NETWORK: 'testnet', STELLAR_FACTORY_ID: 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE', STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), STELLAR_EMAIL_GUARDIAN_SECRET: guardian.secret(), STELLAR_RPC_URL: 'http://127.0.0.1:9' }
const boss = new VirtualPasskey({ rpId: 'admin.klyro.test', origin: 'https://admin.klyro.test' })
Object.assign(ENV, { ADMIN_ORIGINS: 'https://admin.klyro.test', STAFF_EMAILS: 'boss@test.co,other@test.co', STAFF_RECOVERY_PASSKEYS: `boss@test.co:${boss.credentialId}:${Buffer.from(boss.publicKey).toString('base64url')}` })
const contract = () => StrKey.encodeContract(Keypair.random().rawPublicKey())
const W = contract()
const W2 = contract()
const EMAIL = `r${Date.now()}@example.com`
const owner = new VirtualPasskey()
const phone = new VirtualPasskey()
const b64 = (k: Uint8Array) => Buffer.from(k).toString('base64')
import { uncompressed } from '../../src/service/stellar/core'
const full = (k: VirtualPasskey) => b64(uncompressed(k.publicKey))

let ctx: Ctx
let app: ReturnType<typeof createApp>
const mail = new MemoryProvider()
const req = (method: string, path: string, body?: unknown, ip = '10.9.0.1') =>
  app.request(path, { method, headers: { origin: ORIGIN, 'x-test-ip': ip, 'content-type': 'application/json', authorization: 'Bearer rectok' }, body: body ? JSON.stringify(body) : undefined })
const guarded = (extra = {}) => ({ exists: true, passkeys: [full(owner)], recovery: null, recoveryConfig: { guardians: [guardian.publicKey()], threshold: 1, timelockSecs: 172_800 }, ...extra })
const code = () => /(\d{6})/.exec(mail.sent.at(-1)!.text)![1]!
const wrongOf = (c: string) => (c === '000000' ? '111111' : '000000')
const clean = async () => {
  const k = await ctx.redis.keys('rcm:*')
  if (k.length) await ctx.redis.del(...k)
}

beforeAll(async () => {
  ctx = await testCtx(ENV, { email: mail })
  app = createApp(ctx)
  await ctx.redis.set('st:tok:' + createHash('sha256').update('rectok').digest('hex'), W, 'EX', 600)
})
beforeEach(async () => {
  await clean()
  await ctx.db.query('delete from email_codes where stellar_address = any($1)', [[W, W2]])
  chain.sent.length = 0
  chain.state = { [W]: guarded() }
})
afterAll(async () => {
  if (!ctx) return
  await clean()
  await ctx.db.query('delete from staff_notes where address = $1', [W])
  await ctx.db.query('delete from stellar_accounts where address = $1', [W])
  for (const t of ['email_guardians', 'recovery_vaults', 'account_recoveries']) await ctx.db.query(`delete from ${t} where wallet = any($1)`, [[W, W2]])
  await ctx.db.query('delete from email_codes where stellar_address = any($1)', [[W, W2]])
  await ctx.db.query('delete from stellar_emails where address = $1', [W])
  await app.close()
  await closeCtx(ctx)
})

const ask = { email: EMAIL, publicKey: full(phone), credentialId: phone.credentialId }
const until = async (f: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 100 && !(await f()); i++) await new Promise((r) => setTimeout(r, 20))
}

describe('email recovery', () => {
  it('fixes the email before the guardian is added, and refuses to change it after', async () => {
    await ctx.db.query('insert into stellar_emails (address, email, verified_at) values ($1, $2, now()) on conflict (address) do update set email = excluded.email', [W, EMAIL])
    chain.state[W] = guarded({ recoveryConfig: null })
    expect((await req('POST', `/v1/stellar/accounts/${W}/email-recovery`)).status).toBe(200)
    chain.state[W] = guarded()
    await ctx.db.query(`update stellar_emails set email = 'thief@example.com' where address = $1`, [W])
    const r = await req('POST', `/v1/stellar/accounts/${W}/email-recovery`)
    expect([r.status, ((await r.json()) as any).code]).toEqual([409, 'email_fixed'])
    expect((await ctx.db.query('select email from email_guardians where wallet = $1', [W])).rows[0].email).toBe(EMAIL)
  })

  it('answers the same for an email with no wallet, and sends it nothing', async () => {
    const n = mail.sent.length
    const r = await req('POST', '/v1/email-recovery/start', { ...ask, email: 'nobody@example.com' })
    expect(r.status).toBe(200)
    expect(Object.keys((await r.json()) as object).sort()).toEqual(['expiresIn', 'id'])
    await new Promise((x) => setTimeout(x, 100))
    expect(mail.sent.length).toBe(n)
  })

  it('approves the new device only with the right code', async () => {
    const n = mail.sent.length
    const { id } = (await (await req('POST', '/v1/email-recovery/start', ask)).json()) as { id: string }
    await until(() => mail.sent.length > n)
    expect(mail.sent.at(-1)!.to).toBe(EMAIL)
    const c = code()
    expect((await req('POST', '/v1/email-recovery/verify', { id, code: wrongOf(c) })).status).toBe(400)
    expect(chain.sent.length).toBe(0)
    const ok = await req('POST', '/v1/email-recovery/verify', { id, code: c })
    expect(await ok.json()).toEqual({ wallet: W })
    const [net, to, fn] = chain.sent[0]
    expect([net.paymaster.publicKey(), to, fn]).toEqual([guardian.publicKey(), W, 'approve_recovery'])
  })

  it('does nothing when the owner turned email recovery off, or another device is already counting down', async () => {
    for (const [state, status] of [[guarded({ recoveryConfig: null }), 403], [guarded({ recovery: { newKey: full(owner), approvals: [guardian.publicKey()], executableAt: 1 } }), 409]] as const) {
      await ctx.db.query('delete from email_codes where stellar_address = $1', [W])
      chain.state[W] = guarded()
      await findAndSend(ctx, 'request-id-1', ask)
      chain.state[W] = state
      expect((await req('POST', '/v1/email-recovery/verify', { id: 'request-id-1', code: code() })).status).toBe(status)
      await ctx.redis.del('rcm:ok:request-id-1')
    }
    expect(chain.sent.length).toBe(0)
  })

  it('asks which wallet when an email has several, without starting either', async () => {
    await ctx.db.query('insert into email_guardians (wallet, email) values ($1, $2) on conflict (wallet) do nothing', [W2, EMAIL])
    chain.state[W2] = guarded()
    await findAndSend(ctx, 'two', ask)
    expect(mail.sent.at(-1)!.subject).toMatch(/which wallet/)
    expect(await ctx.redis.get('rcm:req:two')).toBeNull()
    await findAndSend(ctx, 'two', { ...ask, wallet: W2 })
    expect(JSON.parse((await ctx.redis.get('rcm:req:two'))!).wallet).toBe(W2)
    await ctx.db.query('delete from email_guardians where wallet = $1', [W2])
  })

  it('blocks an IP that keeps asking for a day, there only, and not other IPs', async () => {
    const go = (ip: string) => req('POST', '/v1/email-recovery/start', { ...ask, email: 'nobody@example.com' }, ip)
    for (let i = 0; i < 5; i++) expect((await go('10.9.0.7')).status).toBe(200)
    const r = await go('10.9.0.7')
    expect([r.status, ((await r.json()) as any).code]).toEqual([429, 'recovery_blocked'])
    expect((await req('POST', '/v1/email-recovery/verify', { id: 'whatever-id', code: '123456' }, '10.9.0.7')).status).toBe(429)
    const [k] = await ctx.redis.keys('rcm:block:*')
    expect(await ctx.redis.ttl(k!)).toBeGreaterThan(86_000)
    expect((await go('10.9.0.8')).status).toBe(200)
    expect((await req('GET', `/v1/stellar/accounts/${W}/recovery-code`, undefined, '10.9.0.7')).status).toBe(200)
  })

  it('blocks an IP that keeps guessing codes', async () => {
    let last = 0
    for (let i = 0; i < 11; i++) last = (await req('POST', '/v1/email-recovery/verify', { id: `guess-${i}-000000`, code: '123456' }, '10.9.0.9')).status
    expect(last).toBe(429)
  })
})

describe('recovery code', () => {
  const v = { id: 'a'.repeat(64), evmOwner: `0x${'b'.repeat(40)}`, ciphertext: 'c'.repeat(80), btc: true, gno: false }
  const signed = (op: 'save' | 'remove', k = owner, at = Date.now(), body: object = v) => ({ ...(op === 'save' ? body : {}), at, publicKey: full(k), assertion: k.assert(sha256(vaultMessage(op, W, at, op === 'save' ? v : undefined))) })
  const path = `/v1/stellar/accounts/${W}/recovery-code`
  it('is saved and removed only with one of the wallet’s passkeys, over exactly what is stored', async () => {
    expect((await req('PUT', path, signed('save', phone))).status).toBe(403)
    expect((await req('PUT', path, signed('save', owner, Date.now() - 400_000))).status).toBe(400)
    expect((await req('PUT', path, signed('save', owner, Date.now(), { ...v, ciphertext: 'd'.repeat(80) }))).status).toBe(401)
    expect(((await (await req('PUT', path, signed('save'))).json()) as any).code).toMatchObject({ evmOwner: v.evmOwner, btc: true, gno: false })
    const open = (id: string) => req('POST', '/v1/recovery-code/open', { id })
    expect(await (await open(v.id)).json()).toMatchObject({ wallet: W, ciphertext: v.ciphertext })
    expect((await open('e'.repeat(64))).status).toBe(404)
    expect((await req('DELETE', path, signed('save'))).status).toBe(401)
    expect((await req('DELETE', path, signed('remove'))).status).toBe(200)
    expect((await open(v.id)).status).toBe(404)
  })
})

describe('Klyro’s half of a recovery code', () => {
  const v = { id: 'a1'.repeat(32), evmOwner: `0x${'b'.repeat(40)}`, ciphertext: 'c'.repeat(80), btc: true, gno: false, klyroHalf: '5e'.repeat(16), suiOwner: `0x${'d'.repeat(64)}` }
  const by = (op: 'save' | 'half', k: VirtualPasskey, at = Date.now(), over = v) => ({ at, publicKey: full(k), assertion: k.assert(sha256(vaultMessage(op, W, at, op === 'save' ? over : undefined))) })
  const half = (body: object) => req('POST', '/v1/recovery-code/half', { wallet: W, ...body })
  const path = `/v1/stellar/accounts/${W}/recovery-code`
  beforeEach(async () => {
    const k = await ctx.redis.keys('*rcode:*')
    if (k.length) await ctx.redis.del(...k)
    expect((await req('PUT', path, { ...v, ...by('save', owner) })).status).toBe(200)
  })
  afterAll(() => ctx.db.query('delete from sui_code_owners where wallet = $1', [W]))

  it('is covered by the signature that saves it, and never shown when reading the code', async () => {
    expect((await req('PUT', path, { ...v, klyroHalf: '00'.repeat(16), ...by('save', owner) })).status).toBe(401)
    expect((await req('PUT', path, { ...v, suiOwner: `0x${'e'.repeat(64)}`, ...by('save', owner) })).status).toBe(401)
    for (const r of [await req('GET', path), await req('POST', '/v1/recovery-code/open', { id: v.id })]) {
      const t = await r.text()
      expect(t).not.toContain(v.klyroHalf)
    }
    expect((await (await req('GET', path)).json()) as any).toMatchObject({ code: { halves: true, sui: v.suiOwner } })
  })

  it('goes only to a passkey the account accepts now: a new device waits until its recovery is done', async () => {
    chain.state[W] = guarded({ recovery: { newKey: full(phone), approvals: [guardian.publicKey()], executableAt: 1 } })
    expect((await half(by('half', phone))).status).toBe(403)
    chain.state[W] = guarded({ passkeys: [full(phone)] })
    expect(await (await half(by('half', phone))).json()).toEqual({ half: v.klyroHalf })
    // The lost device is out from then on.
    expect((await half(by('half', owner))).status).toBe(403)
  })

  it('needs a fresh signature made for exactly this', async () => {
    expect((await half(by('half', owner, Date.now() - 400_000))).status).toBe(400)
    expect((await half(by('save', owner))).status).toBe(401)
  })

  it('is forgotten when a whole code replaces it', async () => {
    const { klyroHalf: _k, suiOwner: _s, ...whole } = v
    expect((await req('PUT', path, { ...whole, ...by('save', owner, Date.now(), whole as typeof v) })).status).toBe(200)
    expect((await half(by('half', owner))).status).toBe(404)
  })
})

describe('the code’s address among the wallet’s owners', () => {
  const me = `0x${'1'.repeat(40)}` as const
  const pk = (c: string) => `0x${c.repeat(128)}` as `0x${string}`
  const code1 = privateKeyToAccount(`0x${'11'.repeat(32)}`).address
  const code2 = privateKeyToAccount(`0x${'22'.repeat(32)}`).address
  it('survives an ordinary device sync, and is replaced or removed only on request', () => {
    const now = [pk('a'), addressOwner(code1)]
    expect(isAddressOwner(now[1]!)).toBe(true)
    expect(ownerSync(me, now, [pk('a')], pk('a'))).toEqual([])
    expect(ownerSync(me, now, [pk('a')], pk('a'), code1)).toEqual([])
    expect(ownerSync(me, now, [pk('a')], pk('a'), code2).length).toBe(2)
    expect(ownerSync(me, now, [pk('a')], pk('a'), null).length).toBe(1)
  })
})

describe('staff helping someone back in', () => {
  beforeAll(async () => {
    await ctx.db.query('insert into stellar_accounts (address, network, public_key, credential_id) values ($1, $2, $3, $4) on conflict do nothing', [W, 'testnet', Buffer.from(uncompressed(owner.publicKey)), owner.credentialId])
    await ctx.db.query('insert into email_guardians (wallet, email) values ($1, $2) on conflict (wallet) do update set email = excluded.email', [W, EMAIL])
  })
  beforeEach(() => ctx.db.query('delete from account_recoveries where wallet = $1', [W]))
  const row = async () => (await ctx.db.query('select * from account_recoveries where wallet = $1', [W])).rows[0]

  it('finds an account by email or address, and never shows the whole email', async () => {
    for (const q of [EMAIL.toUpperCase(), W]) {
      const { items } = await findAccounts(ctx, q)
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({ wallet: W, guarded: true, waitHours: 48 })
      expect(JSON.stringify(items)).not.toContain(EMAIL)
    }
    expect((await findAccounts(ctx, 'nobody@example.com')).items).toEqual([])
    expect((await findAccounts(ctx, 'no-such-name')).items).toEqual([])
  })

  it('sends the link only to the email on the account, once in ten minutes, and approves nothing', async () => {
    const n = mail.sent.length
    const both = await Promise.allSettled([sendRecoveryLink(ctx, W, 'staff@test'), sendRecoveryLink(ctx, W, 'staff@test')])
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect(mail.sent.length).toBe(n + 1)
    expect(mail.sent.at(-1)!.to).toBe(EMAIL)
    expect(mail.sent.at(-1)!.text).toContain(`/recover-wallet#w=${W}`)
    expect(mail.sent.at(-1)!.text).not.toMatch(/\b\d{6}\b/)
    expect(chain.sent).toHaveLength(0)
    expect((await recentRecoveries(ctx)).items.find((x) => x.wallet === W)).toMatchObject({ linkSentBy: 'staff@test', startedAt: null })
  })

  it('refuses an account Klyro does not guard', async () => {
    chain.state[W] = guarded({ recoveryConfig: null })
    await expect(sendRecoveryLink(ctx, W, 'staff@test')).rejects.toMatchObject({ code: 'not_guarded' })
    expect((await findAccounts(ctx, W)).items[0]).toMatchObject({ guarded: false, email: null })
  })

  it('tells the owner once when the wait is over, then notes how it ended', async () => {
    const past = Math.floor(Date.now() / 1000) - 5
    const pending = (at: number) => guarded({ recovery: { newKey: full(phone), approvals: [guardian.publicKey()], executableAt: at } })
    await recoveryStarted(ctx, W, full(phone), past + 3600)
    const n = mail.sent.length
    chain.state[W] = pending(past + 3600)
    await recoveriesTick(ctx)
    expect(mail.sent.length).toBe(n)
    chain.state[W] = pending(past)
    await recoveriesTick(ctx)
    await recoveriesTick(ctx)
    expect(mail.sent.length).toBe(n + 1)
    expect(mail.sent.at(-1)!.subject).toMatch(/ready/)
    chain.state[W] = guarded({ passkeys: [full(phone)] })
    await recoveriesTick(ctx)
    expect((await row()).outcome).toBe('recovered')
    await recoveryStarted(ctx, W, full(phone), past)
    chain.state[W] = guarded()
    await recoveriesTick(ctx)
    expect((await row()).outcome).toBe('cancelled')
    expect(chain.sent).toHaveLength(0)
  })

  it('is closed to people who are not staff, and to roles that cannot lock accounts', async () => {
    expect((await req('GET', `/v1/admin/recoveries?q=${EMAIL}`)).status).toBe(401)
    expect((await req('POST', `/v1/admin/recoveries/${W}/link`, {})).status).toBe(401)
    const path = `/v1/admin/recoveries/${W}/link`
    expect([allowed('support', 'POST', path), allowed('analyst', 'POST', path), allowed('developer', 'POST', path)]).toEqual([true, false, false])
  })
})

describe('an owner of Klyro approving a new phone, for someone who lost their email too', () => {
  const me: Staff = { email: 'boss@test.co', role: 'owner' }
  const reason = 'Video call, matched their last three payments'
  const device = { wallet: W, publicKey: full(phone), credentialId: phone.credentialId }
  const wire = (challenge: string, key = boss) => key.assert(new Uint8Array(Buffer.from(challenge, 'base64url')))
  const begin = async (staff = me) => startApproval(ctx, staff, W, { code: (await askForHelp(ctx, 'ip', device)).code, reason })
  beforeEach(async () => {
    await ctx.db.query('delete from account_recoveries where wallet = $1', [W])
    await ctx.db.query('insert into email_guardians (wallet, email) values ($1, $2) on conflict (wallet) do update set email = excluded.email', [W, EMAIL])
  })

  it('approves that phone once, writes down who and why, and tells the owner', async () => {
    const p = await begin()
    expect(chain.sent).toHaveLength(0)
    const n = mail.sent.length
    const ok = { id: p.id, assertion: wire(p.challenge) }
    await finishApproval(ctx, me, W, ok)
    expect(chain.sent).toHaveLength(1)
    expect(chain.sent[0][2]).toBe('approve_recovery')
    expect(mail.sent.slice(n).map((m) => m.to)).toContain(EMAIL)
    expect((await ctx.db.query('select approved_by, approved_reason, new_key from account_recoveries where wallet = $1', [W])).rows[0]).toEqual({ approved_by: me.email, approved_reason: reason, new_key: full(phone) })
    await expect(finishApproval(ctx, me, W, ok)).rejects.toMatchObject({ code: 'expired' })
    expect(chain.sent).toHaveLength(1)
  })

  it('refuses a stolen sign-in: another passkey, another owner, another role, a signature for something else', async () => {
    const thief = new VirtualPasskey({ rpId: 'admin.klyro.test', origin: 'https://admin.klyro.test' })
    const a = await begin()
    await expect(finishApproval(ctx, me, W, { id: a.id, assertion: wire(a.challenge, thief) })).rejects.toMatchObject({ status: 401 })
    const b = await begin()
    await expect(finishApproval(ctx, me, W, { id: b.id, assertion: { ...wire(b.challenge, thief), credentialId: boss.credentialId } })).rejects.toMatchObject({ status: 401 })
    const [c, d] = [await begin(), await begin()]
    await expect(finishApproval(ctx, me, W, { id: c.id, assertion: wire(d.challenge) })).rejects.toMatchObject({ status: 401 })
    await expect(finishApproval(ctx, { email: 'other@test.co', role: 'owner' }, W, { id: d.id, assertion: wire(d.challenge) })).rejects.toMatchObject({ code: 'expired' })
    await expect(begin({ email: 'other@test.co', role: 'owner' })).rejects.toMatchObject({ code: 'no_staff_passkey' })
    await expect(begin({ email: me.email, role: 'operations' })).rejects.toMatchObject({ status: 403 })
    expect(chain.sent).toHaveLength(0)
  })

  it('refuses a wrong code, an account Klyro does not guard, a short wait and a second device', async () => {
    await expect(startApproval(ctx, me, W, { code: 'AAAA-AAAA', reason })).rejects.toMatchObject({ status: 404 })
    const { code } = await askForHelp(ctx, 'ip', device)
    await expect(startApproval(ctx, me, W2, { code, reason })).rejects.toMatchObject({ status: 404 })
    const tries: [object, string][] = [
      [{ recoveryConfig: null }, 'not_guarded'],
      [{ recoveryConfig: { guardians: [guardian.publicKey()], threshold: 1, timelockSecs: 600 } }, 'wait_too_short'],
      [{ recovery: { newKey: full(owner), approvals: [guardian.publicKey()], executableAt: 9_999_999_999 } }, 'recovery_pending'],
    ]
    for (const [extra, why] of tries) {
      chain.state[W] = guarded(extra)
      await expect(startApproval(ctx, me, W, { code, reason })).rejects.toMatchObject({ code: why })
    }
    chain.state[W] = guarded({ recoveryConfig: null })
    await expect(askForHelp(ctx, 'ip', device)).rejects.toMatchObject({ code: 'not_guarded' })
  })

  it('works over the API, for owners only', async () => {
    const go = (path: string, body: unknown, token?: string) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })
    const asked = (await (await go('/v1/email-recovery/help', device)).json()) as { code: string }
    expect(asked.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    const at = `/v1/admin/recoveries/${W}/approve`
    expect((await go(`${at}/start`, { code: asked.code, reason })).status).toBe(401)
    expect(['operations', 'support', 'finance', 'analyst'].map((r) => allowed(r as never, 'POST', at) || allowed(r as never, 'POST', `${at}/start`))).toEqual([false, false, false, false])
    const token = await createStaffSession(ctx, me.email)
    const p = (await (await go(`${at}/start`, { code: asked.code, reason }, token)).json()) as { id: string; challenge: string }
    expect((await go(at, { id: p.id, assertion: wire(p.challenge) }, token)).status).toBe(200)
    expect(chain.sent).toHaveLength(1)
  })
})
