/** Authentication, sessions, bootstrap registration and new-device lookup, through the HTTP API with real Postgres, Redis and Solana. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { waitFor, Api, closeCtx, derive, newAccount, register, signIn, signedRelay, testCtx, VirtualPasskey } from './helpers'
import { sha256 } from '../src/utils/encoding'

let ctx: Ctx
let app: ReturnType<typeof createApp>
beforeAll(async () => {
  ctx = await testCtx()
  await ctx.redis.flushdb()
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))

describe('bootstrap registration', () => {
  it('creates the smart account on-chain, verifies it, records the signer and issues a session', async () => {
    const api = new Api(app)
    const pk = new VirtualPasskey()
    const r = await register(api, pk)
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.account.address).toBe(derive(pk).address)
    expect(r.body.signature).toBeTruthy()
    const { rows } = await ctx.db.query('select g.kind, g.rp_id, a.address from signers g join accounts a on a.id = g.account_id where g.credential_id = $1', [pk.credentialId])
    expect(rows).toEqual([{ kind: 'webauthn', rp_id: 'localhost', address: derive(pk).address }])
    api.token = r.body.session.accessToken
    const me = await api.get('/v1/accounts/me')
    expect(me.body.nonce).toBe('0')
    expect(me.body.signers[0].credentialId).toBe(pk.credentialId)
  })

  it('refuses registration with a forged assertion, a reused challenge, or a body that differs from what was signed', async () => {
    const api = new Api(app)
    const forged = await register(api, new VirtualPasskey(), { tamperBody: (b) => (b.assertion.signature = new VirtualPasskey().assert(new Uint8Array(32)).signature) })
    expect(forged.status).toBe(401)
    const pk = new VirtualPasskey()
    const swapped = await register(api, pk, { tamperBody: (b) => (b.policy.tokenDaily = '999999999999') })
    expect(swapped.status).toBe(401)
    expect(await ctx.chains.devnet!.conn.getAccountInfo(new (await import('@solana/web3.js')).PublicKey(derive(pk).address))).toBeNull()
    let captured: any
    const ok = await register(api, new VirtualPasskey(), { tamperBody: (b) => (captured = structuredClone(b)) })
    expect(ok.status).toBe(201)
    const replay = await api.post('/v1/accounts', captured)
    expect(replay.status).toBe(401) // challenge already consumed
  })

  it('registers concurrently without duplicates', async () => {
    const api = new Api(app)
    const pk = new VirtualPasskey()
    const [a, b] = await Promise.all([register(api, pk), register(api, pk)])
    expect([a.status, b.status].sort()).toEqual([201, 201])
    const { rows } = await ctx.db.query('select count(*)::int as n from signers where credential_id = $1', [pk.credentialId])
    expect(rows[0].n).toBe(1)
  })
})

describe('sign-in', () => {
  let pk: VirtualPasskey
  beforeAll(async () => {
    pk = new VirtualPasskey({ counter: 'increment' })
    await newAccount(new Api(app), pk)
  })

  it('signs in with a valid assertion', async () => {
    const r = await signIn(new Api(app), pk)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.account.address).toBe(derive(pk).address)
    expect(r.body.session.accessToken).toMatch(/^kat_/)
  })

  it.each([
    ['invalid signature', { tamper: true }],
    ['wrong origin', { origin: 'https://evil.example' }],
    ['wrong RP ID (rpIdHash)', { rpId: 'evil.example' }],
    ['missing UV flag', { flags: 0x01 }],
    ['missing UP flag', { flags: 0x04 }],
    ['create ceremony', { type: 'webauthn.create' }],
    ['cross-origin iframe', { crossOrigin: true }],
    ['signature counter regression', { counter: 1 }],
  ])('rejects %s', async (_n, o) => {
    const r = await signIn(new Api(app), pk, 'session', o as never)
    expect(r.status).toBe(401)
    expect(r.body.code).toBe('unauthorized')
  })

  it('rejects a wrong challenge, an expired challenge, and a challenge of another purpose', async () => {
    const api = new Api(app)
    const ch = await api.post('/v1/auth/challenge', { purpose: 'session' })
    const wrong = await api.post('/v1/auth/session', { challengeId: ch.body.challengeId, assertion: pk.assert(new Uint8Array(32).fill(9)) })
    expect(wrong.status).toBe(401)
    const ch2 = await api.post('/v1/auth/challenge', { purpose: 'session' })
    await ctx.db.query(`update auth_challenges set expires_at = now() - interval '1 second' where id = $1`, [ch2.body.challengeId])
    const expired = await api.post('/v1/auth/session', { challengeId: ch2.body.challengeId, assertion: pk.assert(Buffer.from(ch2.body.challenge, 'base64url')) })
    expect(expired.status).toBe(401)
    const reg = await api.post('/v1/auth/challenge', { purpose: 'register' })
    const purpose = await api.post('/v1/auth/session', { challengeId: reg.body.challengeId, assertion: pk.assert(Buffer.from(reg.body.challenge, 'base64url')) })
    expect(purpose.status).toBe(401)
  })

  it('lets exactly one of many concurrent uses of a challenge succeed', async () => {
    const api = new Api(app)
    const ch = await api.post('/v1/auth/challenge', { purpose: 'session' })
    const assertion = pk.assert(Buffer.from(ch.body.challenge, 'base64url'))
    const results = await Promise.all(Array.from({ length: 6 }, () => api.post('/v1/auth/session', { challengeId: ch.body.challengeId, assertion })))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
  })

  it('rejects a valid assertion from a credential that is not registered (and says nothing about which)', async () => {
    const stranger = new VirtualPasskey()
    const r = await signIn(new Api(app), stranger, 'lookup')
    expect(r.status).toBe(401)
    const wrongKey = await signIn(new Api(app), pk, 'lookup', { signWith: stranger.secret })
    expect(wrongKey.status).toBe(401)
    expect(r.body.error).toBe(wrongKey.body.error)
  })

  it('does not reveal an account for a bare credential id (GET lookup needs proof)', async () => {
    const r = await new Api(app).get(`/v1/accounts/lookup?credentialId=${pk.credentialId}`)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('assertion_required')
    expect(JSON.stringify(r.body)).not.toContain(derive(pk).address)
  })

  it('signs in on a "new device" with the same (synced) credential via discoverable lookup', async () => {
    const r = await signIn(new Api(app, undefined, 'devnet', '10.9.9.9'), pk, 'lookup')
    expect(r.status).toBe(200)
    expect(r.body.account.address).toBe(derive(pk).address)
  })

  it('accepts browser-key assertions as a separate signer kind', async () => {
    const bk = new VirtualPasskey({ kind: 'browser' })
    const r = await register(new Api(app), bk)
    expect(r.status).toBe(201)
    expect(r.body.signer.kind).toBe('browser')
    expect((await signIn(new Api(app), bk)).status).toBe(200)
  })
})

describe('sessions', () => {
  let pk: VirtualPasskey
  let api: Api
  let refreshToken: string
  beforeAll(async () => {
    pk = new VirtualPasskey()
    api = new Api(app)
    const a = await newAccount(api, pk)
    refreshToken = a.session.refreshToken
  })

  it('rejects missing, malformed and expired access tokens', async () => {
    expect((await new Api(app).get('/v1/auth/session')).status).toBe(401)
    expect((await new Api(app, 'kat_nope').get('/v1/auth/session')).status).toBe(401)
    const s = await signIn(new Api(app), pk)
    await ctx.db.query(`update sessions_auth set access_expires_at = now() - interval '1 second' where access_hash = sha256($1::bytea)`, [Buffer.from(s.body.session.accessToken)])
    expect((await new Api(app, s.body.session.accessToken).get('/v1/auth/session')).status).toBe(401)
  })

  it('rotates refresh tokens and revokes the family when an old refresh token is replayed', async () => {
    const r1 = await api.post('/v1/auth/refresh', { refreshToken })
    expect(r1.status, JSON.stringify(r1.body)).toBe(200)
    const next = r1.body.session
    expect(next.refreshToken).not.toBe(refreshToken)
    expect((await new Api(app, next.accessToken).get('/v1/auth/session')).status).toBe(200)
    expect((await new Api(app, api.token).get('/v1/auth/session')).status).toBe(401) // old access ended at rotation
    const replay = await api.post('/v1/auth/refresh', { refreshToken })
    expect(replay.status).toBe(401)
    expect((await new Api(app, next.accessToken).get('/v1/auth/session')).status).toBe(401) // whole family revoked
    expect((await api.post('/v1/auth/refresh', { refreshToken: next.refreshToken })).status).toBe(401)
  })

  it('logout revokes the session', async () => {
    const s = (await signIn(new Api(app), pk)).body.session
    const a = new Api(app, s.accessToken)
    expect((await a.post('/v1/auth/logout')).status).toBe(200)
    expect((await a.get('/v1/auth/session')).status).toBe(401)
    expect((await a.post('/v1/auth/refresh', { refreshToken: s.refreshToken })).status).toBe(401)
  })

  it('binds a session to its network', async () => {
    const s = (await signIn(new Api(app), pk)).body.session
    // A network the server does not serve is refused outright.
    const r = await new Api(app, s.accessToken, 'mainnet').get('/v1/auth/session')
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('not_configured')
    // A session issued for another network is refused on this one.
    await ctx.db.query(`update sessions_auth set network = 'mainnet' where access_hash = sha256($1::bytea)`, [Buffer.from(s.accessToken)])
    const x = await new Api(app, s.accessToken).get('/v1/auth/session')
    expect(x.status).toBe(401)
  })

  it('isolates accounts: a session only ever sees its own account', async () => {
    const other = new Api(app)
    await newAccount(other)
    const mine = await new Api(app, (await signIn(new Api(app), pk)).body.session.accessToken).get('/v1/accounts/me')
    const theirs = await other.get('/v1/accounts/me')
    expect(mine.body.address).toBe(derive(pk).address)
    expect(theirs.body.address).not.toBe(mine.body.address)
  })

  it('ends sessions and refuses sign-in once the signer is removed on-chain', async () => {
    const owner = new VirtualPasskey()
    const a = new Api(app)
    await newAccount(a, owner)
    const second = new VirtualPasskey()
    const add = await a.post('/v1/relay', { ...(await signedRelay(a, owner, { type: 'add_signer', publicKey: second.publicKey, kind: 'webauthn', rpIdHash: sha256('localhost') }, { json: { type: 'add_signer', publicKey: Buffer.from(second.publicKey).toString('base64url'), kind: 'webauthn', credentialId: second.credentialId } })) })
    expect(add.status, JSON.stringify(add.body)).toBe(202)
    expect((await waitFor(ctx, a, add.body.id)).status).toBe('confirmed')
    const s2 = await signIn(new Api(app), second)
    expect(s2.status, JSON.stringify(s2.body)).toBe(200)
    const secondApi = new Api(app, s2.body.session.accessToken)
    expect((await secondApi.get('/v1/accounts/me')).status).toBe(200)

    const rm = await a.post('/v1/relay', await signedRelay(a, owner, { type: 'remove_signer', publicKey: second.publicKey }))
    expect(rm.status, JSON.stringify(rm.body)).toBe(202)
    expect((await waitFor(ctx, a, rm.body.id)).status).toBe('confirmed')
    expect((await secondApi.get('/v1/accounts/me')).status).toBe(401)
    expect((await secondApi.post('/v1/auth/refresh', { refreshToken: s2.body.session.refreshToken })).status).toBe(401)
    expect((await signIn(new Api(app), second)).status).toBe(401)
  })
})
