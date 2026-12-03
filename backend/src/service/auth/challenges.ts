import { randomBytes, randomUUID } from 'node:crypto'
import type { Db } from '../../data/db'
import type { NetworkName } from '../../configuration/config'
import { b64url, decodeB64 } from '../../utils/encoding'
import { unauthorized } from '../../exception/errors'

export type Purpose = 'session' | 'register' | 'lookup'
export const CHALLENGE_TTL_SEC = 300

export async function createChallenge(db: Db, purpose: Purpose, network: NetworkName, credentialId?: string) {
  const id = randomUUID()
  const bytes = new Uint8Array(randomBytes(32))
  const challenge = b64url(bytes)
  const { rows } = await db.query<{ expires_at: Date }>(
    `insert into auth_challenges (id, challenge, purpose, network, credential_id, expires_at)
     values ($1,$2,$3,$4,$5, now() + make_interval(secs => $6)) returning expires_at`,
    [id, challenge, purpose, network, credentialId ?? null, CHALLENGE_TTL_SEC],
  )
  return { challengeId: id, challenge, expiresAt: rows[0].expires_at.toISOString() }
}

/**
 * Consumes a challenge exactly once. Concurrent consumers race on one UPDATE; only one wins.
 * Burns the challenge even if the assertion later fails to verify.
 */
export async function consumeChallenge(db: Db, id: string, purpose: Purpose, network: NetworkName) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw unauthorized('That sign-in request expired. Start again.')
  const { rows } = await db.query<{ challenge: string; credential_id: string | null }>(
    `update auth_challenges set consumed_at = now()
     where id = $1 and purpose = $2 and network = $3 and consumed_at is null and expires_at > now()
     returning challenge, credential_id`,
    [id, purpose, network],
  )
  if (!rows[0]) throw unauthorized('That sign-in request expired or was already used. Start again.')
  return { challenge: decodeB64(rows[0].challenge), credentialId: rows[0].credential_id }
}
