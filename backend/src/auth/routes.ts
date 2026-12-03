import { Router } from '../http/router'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { assertionSchema, body, limit, requireSession } from '../lib/http'
import { consumeChallenge, createChallenge } from './challenges'
import { issueSession, refresh, revokeByAccount, revokeSessionFamilyOf } from './sessions'
import { decodeB64 } from '../lib/encoding'
import { readOnchain, signInWith, syncSigners } from '../accounts/registry'
import { audit } from '../lib/audit'
import type { AssertionInput } from './webauthn'
import { unauthorized } from '../lib/errors'

export const toAssertion = (a: z.infer<typeof assertionSchema>): AssertionInput => ({
  credentialId: a.credentialId,
  authenticatorData: decodeB64(a.authenticatorData),
  clientDataJSON: decodeB64(a.clientDataJSON),
  signature: decodeB64(a.signature),
})

/** Sign-in with a passkey (known or discoverable credential). Shared by /auth/session and /accounts/lookup. */
export async function passkeySignIn(ctx: Ctx, c: import('../http/context').Context<Env>, purposes: ('session' | 'lookup')[]) {
  const network = c.get('network')
  const b = await body(c, z.object({ challengeId: z.string(), purpose: z.enum(['session', 'lookup']).optional(), assertion: assertionSchema }))
  const purpose = b.purpose ?? purposes[0]
  if (!purposes.includes(purpose)) throw unauthorized()
  const ch = await consumeChallenge(ctx.db, b.challengeId, purpose, network)
  const a = toAssertion(b.assertion)
  if (ch.credentialId && ch.credentialId !== a.credentialId) throw unauthorized('This challenge was issued for another passkey.')
  try {
    const s = await signInWith(ctx, network, a, ch.challenge)
    const tokens = await issueSession(ctx.db, s.account_id, network, s.credential_id)
    await audit(ctx.db, { actor: `account:${s.account_id}`, action: `auth.${purpose}`, network, ipHash: c.get('ipHash') })
    return { account: { address: s.address, vault: s.vault, network }, signer: { credentialId: s.credential_id, kind: s.kind, publicKey: s.public_key }, session: tokens }
  } catch (e) {
    await audit(ctx.db, { actor: 'anonymous', action: `auth.${purpose}.failed`, network, ipHash: c.get('ipHash') })
    throw e
  }
}

export function authRoutes(ctx: Ctx) {
  const r = new Router<Env>()

  r.post('/challenge', limit(ctx, 'challenge', 30, 60), async (c) => {
    const b = await body(c, z.object({ purpose: z.enum(['session', 'register', 'lookup']), credentialId: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/).optional() }))
    const ch = await createChallenge(ctx.db, b.purpose, c.get('network'), b.credentialId)
    return c.json({ ...ch, purpose: b.purpose, rpId: ctx.cfg.WEBAUTHN_RP_ID, network: c.get('network') })
  })

  r.post('/session', limit(ctx, 'signin', 20, 60), async (c) => c.json(await passkeySignIn(ctx, c, ['session', 'lookup'])))

  r.post('/refresh', limit(ctx, 'refresh', 30, 60), async (c) => {
    const b = await body(c, z.object({ refreshToken: z.string().max(200) }))
    const chain = ctx.chains[c.get('network')]!
    const tokens = await refresh(ctx.db, b.refreshToken, async (s) => {
      if (s.network !== c.get('network')) return false
      const { rows } = await ctx.db.query('select address from accounts where id = $1', [s.accountId])
      const onchain = rows[0] && (await readOnchain(chain, rows[0].address))
      if (!onchain) return false
      await syncSigners(ctx, s.network, s.accountId, onchain)
      const live = await ctx.db.query('select 1 from signers where account_id = $1 and credential_id = $2 and removed_at is null', [s.accountId, s.credentialId])
      return !!live.rowCount
    })
    return c.json({ session: tokens })
  })

  r.get('/session', requireSession(ctx), (c) => {
    const s = c.get('session')
    return c.json({ account: { address: s.address, vault: s.vault, network: s.network }, credentialId: s.credentialId })
  })

  r.post('/logout', requireSession(ctx), async (c) => {
    await revokeSessionFamilyOf(ctx.db, c.get('session').sessionId, 'logout')
    return c.json({ ok: true })
  })

  r.post('/logout-all', requireSession(ctx), async (c) => {
    const n = await revokeByAccount(ctx.db, c.get('session').accountId, 'logout_all')
    await audit(ctx.db, { actor: `account:${c.get('session').accountId}`, action: 'auth.logout_all', network: c.get('network'), detail: { n } })
    return c.json({ ok: true, revoked: n })
  })
  return r
}
