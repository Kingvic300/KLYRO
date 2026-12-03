/**
 * Opaque bearer sessions. Access tokens live 15 minutes; refresh tokens rotate on every use,
 * and the family ends 7 days after sign-in. Presenting a refresh token twice revokes the
 * whole family (theft signal). Tokens are stored only as SHA-256 digests.
 *
 * A session unlocks off-chain data and relaying. It never authorizes moving funds: every
 * financial action still needs a fresh passkey signature that the program verifies.
 */
import { randomUUID } from 'node:crypto'
import type { Db } from '../../data/db'
import { tx } from '../../data/db'
import type { NetworkName } from '../../configuration/config'
import { randomToken, sha256 } from '../../utils/encoding'
import { unauthorized } from '../../exception/errors'
import { audit } from '../../data/audit'
import type { SessionInfo } from '../../configuration/context'

export const ACCESS_TTL_SEC = 15 * 60
export const REFRESH_TTL_SEC = 7 * 24 * 3600

const digest = (t: string) => Buffer.from(sha256(t))

export interface Tokens {
  accessToken: string
  refreshToken: string
  accessExpiresAt: string
  refreshExpiresAt: string
}

async function insert(db: Db | import('pg').PoolClient, s: { familyId: string; accountId: number; network: NetworkName; credentialId: string; refreshExpiresAt?: Date }): Promise<Tokens> {
  const accessToken = `kat_${randomToken()}`
  const refreshToken = `krt_${randomToken()}`
  const { rows } = await db.query<{ access_expires_at: Date; refresh_expires_at: Date }>(
    `insert into sessions_auth (id, family_id, account_id, network, credential_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
     values ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7), $8, coalesce($9, now() + make_interval(secs => $10)))
     returning access_expires_at, refresh_expires_at`,
    [randomUUID(), s.familyId, s.accountId, s.network, s.credentialId, digest(accessToken), ACCESS_TTL_SEC, digest(refreshToken), s.refreshExpiresAt ?? null, REFRESH_TTL_SEC],
  )
  return { accessToken, refreshToken, accessExpiresAt: rows[0].access_expires_at.toISOString(), refreshExpiresAt: rows[0].refresh_expires_at.toISOString() }
}

export const issueSession = (db: Db, accountId: number, network: NetworkName, credentialId: string) =>
  insert(db, { familyId: randomUUID(), accountId, network, credentialId })

/** Resolves a live access token. The signer must still be active. */
export async function authenticate(db: Db, accessToken: string): Promise<SessionInfo | null> {
  if (!/^kat_[A-Za-z0-9_-]{43}$/.test(accessToken)) return null
  const { rows } = await db.query(
    `select s.id, s.account_id, s.network, s.credential_id, a.address, a.vault
       from sessions_auth s join accounts a on a.id = s.account_id
      where s.access_hash = $1 and s.revoked_at is null and s.access_expires_at > now()
        and exists (select 1 from signers g where g.account_id = s.account_id and g.network = s.network
                    and g.credential_id = s.credential_id and g.removed_at is null)`,
    [digest(accessToken)],
  )
  const r = rows[0]
  return r ? { sessionId: r.id, accountId: Number(r.account_id), network: r.network, credentialId: r.credential_id, address: r.address, vault: r.vault } : null
}

/**
 * Rotates a refresh token. `stillAuthorized` re-checks the signer (on-chain) before a new
 * token is issued, so a removed signer cannot keep refreshing.
 */
export async function refresh(db: Db, refreshToken: string, stillAuthorized: (s: { accountId: number; network: NetworkName; credentialId: string }) => Promise<boolean>): Promise<Tokens> {
  if (!/^krt_[A-Za-z0-9_-]{43}$/.test(refreshToken)) throw unauthorized()
  const { rows } = await db.query(
    `select id, family_id, account_id, network, credential_id, refresh_expires_at, rotated_at, revoked_at from sessions_auth where refresh_hash = $1`,
    [digest(refreshToken)],
  )
  const s = rows[0]
  if (!s || s.revoked_at) throw unauthorized()
  if (s.rotated_at) {
    await revokeFamily(db, s.family_id, 'refresh_reuse')
    await audit(db, { actor: `account:${s.account_id}`, action: 'session.refresh_reuse', target: s.family_id, network: s.network })
    throw unauthorized('This sign-in was used twice, so it was ended everywhere. Sign in again.')
  }
  if (new Date(s.refresh_expires_at) <= new Date()) throw unauthorized('Your sign-in expired. Sign in again.')
  const sess = { accountId: Number(s.account_id), network: s.network as NetworkName, credentialId: s.credential_id as string }
  if (!(await stillAuthorized(sess))) {
    await revokeFamily(db, s.family_id, 'signer_removed')
    throw unauthorized('This passkey is no longer a signer on the account.')
  }
  return tx(db, async (c) => {
    const won = await c.query(
      `update sessions_auth set rotated_at = now(), access_expires_at = least(access_expires_at, now())
        where id = $1 and rotated_at is null and revoked_at is null returning id`,
      [s.id],
    )
    if (!won.rowCount) throw unauthorized() // a concurrent refresh won; the loser gets nothing
    return insert(c, { familyId: s.family_id, ...sess, refreshExpiresAt: new Date(s.refresh_expires_at) })
  })
}

export async function revokeFamily(db: Db, familyId: string, reason: string) {
  await db.query(`update sessions_auth set revoked_at = now(), revoke_reason = $2 where family_id = $1 and revoked_at is null`, [familyId, reason])
}
export async function revokeSessionFamilyOf(db: Db, sessionId: string, reason: string) {
  await db.query(
    `update sessions_auth set revoked_at = now(), revoke_reason = $2 where family_id = (select family_id from sessions_auth where id = $1) and revoked_at is null`,
    [sessionId, reason],
  )
}
/** Ends every session of one credential (signer removed) or of the whole account (recovery). */
export async function revokeByCredential(db: Db, network: NetworkName, credentialId: string, reason: string) {
  const r = await db.query(`update sessions_auth set revoked_at = now(), revoke_reason = $3 where network = $1 and credential_id = $2 and revoked_at is null`, [network, credentialId, reason])
  return r.rowCount ?? 0
}
export async function revokeByAccount(db: Db, accountId: number, reason: string) {
  const r = await db.query(`update sessions_auth set revoked_at = now(), revoke_reason = $2 where account_id = $1 and revoked_at is null`, [accountId, reason])
  return r.rowCount ?? 0
}
