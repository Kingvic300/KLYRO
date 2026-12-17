/** Sign-in for Solana-account sessions (the original backend): challenges, sign in, refresh and log out. */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx, SessionInfo } from '../configuration/context'
import type { NetworkName } from '../configuration/config'
import { InjectCtx } from '../configuration/ctx'
import { assertionSchema } from '../dtos/common.dto'
import { consumeChallenge, createChallenge } from './auth/challenges'
import { issueSession, refresh, revokeByAccount, revokeSessionFamilyOf } from './auth/sessions'
import { decodeB64 } from '../utils/encoding'
import { readOnchain, signInWith, syncSigners } from './accounts/registry'
import { audit } from '../data/audit'
import type { AssertionInput } from './auth/webauthn'
import { unauthorized } from '../exception/errors'

export const toAssertion = (a: z.infer<typeof assertionSchema>): AssertionInput => ({
  credentialId: a.credentialId,
  authenticatorData: decodeB64(a.authenticatorData),
  clientDataJSON: decodeB64(a.clientDataJSON),
  signature: decodeB64(a.signature),
})

export const signInSchema = z.object({ challengeId: z.string(), purpose: z.enum(['session', 'lookup']).optional(), assertion: assertionSchema })
export const challengeSchema = z.object({ purpose: z.enum(['session', 'register', 'lookup']), credentialId: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/).optional() })
export const refreshSchema = z.object({ refreshToken: z.string().max(200) })

@Injectable()
export class AuthService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async challenge(network: NetworkName, b: z.infer<typeof challengeSchema>) {
    const ch = await createChallenge(this.ctx.db, b.purpose, network, b.credentialId)
    return { ...ch, purpose: b.purpose, rpId: this.ctx.cfg.WEBAUTHN_RP_ID, network }
  }

  /** Sign-in with a passkey (known or discoverable credential). Shared by /auth/session and /accounts/lookup. */
  async passkeySignIn(network: NetworkName, ipHash: string, b: z.infer<typeof signInSchema>, purposes: ('session' | 'lookup')[]) {
    const ctx = this.ctx
    const purpose = b.purpose ?? purposes[0]
    if (!purposes.includes(purpose)) throw unauthorized()
    const ch = await consumeChallenge(ctx.db, b.challengeId, purpose, network)
    const a = toAssertion(b.assertion)
    if (ch.credentialId && ch.credentialId !== a.credentialId) throw unauthorized('This challenge was issued for another passkey.')
    try {
      const s = await signInWith(ctx, network, a, ch.challenge)
      const tokens = await issueSession(ctx.db, s.account_id, network, s.credential_id)
      await audit(ctx.db, { actor: `account:${s.account_id}`, action: `auth.${purpose}`, network, ipHash })
      return { account: { address: s.address, vault: s.vault, network }, signer: { credentialId: s.credential_id, kind: s.kind, publicKey: s.public_key }, session: tokens }
    } catch (e) {
      await audit(ctx.db, { actor: 'anonymous', action: `auth.${purpose}.failed`, network, ipHash })
      throw e
    }
  }

  async refresh(network: NetworkName, b: z.infer<typeof refreshSchema>) {
    const ctx = this.ctx
    const chain = ctx.chains[network]!
    const tokens = await refresh(ctx.db, b.refreshToken, async (s) => {
      if (s.network !== network) return false
      const { rows } = await ctx.db.query('select address from accounts where id = $1', [s.accountId])
      const onchain = rows[0] && (await readOnchain(chain, rows[0].address))
      if (!onchain) return false
      await syncSigners(ctx, s.network, s.accountId, onchain)
      const live = await ctx.db.query('select 1 from signers where account_id = $1 and credential_id = $2 and removed_at is null', [s.accountId, s.credentialId])
      return !!live.rowCount
    })
    return { session: tokens }
  }

  session(s: SessionInfo) {
    return { account: { address: s.address, vault: s.vault, network: s.network }, credentialId: s.credentialId }
  }

  async logout(s: SessionInfo) {
    await revokeSessionFamilyOf(this.ctx.db, s.sessionId, 'logout')
    return { ok: true }
  }

  async logoutAll(s: SessionInfo, network: NetworkName) {
    const n = await revokeByAccount(this.ctx.db, s.accountId, 'logout_all')
    await audit(this.ctx.db, { actor: `account:${s.accountId}`, action: 'auth.logout_all', network, detail: { n } })
    return { ok: true, revoked: n }
  }
}
