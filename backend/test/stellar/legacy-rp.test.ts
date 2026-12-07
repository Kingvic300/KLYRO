/**
 * Legacy relying parties: after the move from klyro-w48l.vercel.app to klyro.usestakesync.xyz,
 * a PIN (browser-key) wallet restored from a backup still signs for the old rpId while the
 * page origin is the new domain. Those assertions verify; anything else still fails.
 */
import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { loadConfig } from '../../src/configuration/config'
import { isLegacyOrigin, matchRpId, verifyAssertion } from '../../src/service/auth/webauthn'
import { decodeB64 } from '../../src/utils/encoding'
import { VirtualPasskey } from '../virtual-passkey'

const NEW = 'klyro.usestakesync.xyz'
const OLD = 'klyro-w48l.vercel.app'
const ORIGIN = `https://${NEW}`
const cfg = loadConfig({ NODE_ENV: 'test', WEBAUTHN_RP_ID: NEW, WEBAUTHN_LEGACY_RP_IDS: OLD, CORS_ALLOWED_ORIGINS: ORIGIN })

function check(pk: VirtualPasskey, o: { rpId?: string; origin?: string } = {}, rpIds = cfg.rpIds) {
  const challenge = new Uint8Array(randomBytes(32))
  const raw = pk.assert(challenge, o)
  const a = { credentialId: raw.credentialId, authenticatorData: decodeB64(raw.authenticatorData), clientDataJSON: decodeB64(raw.clientDataJSON), signature: decodeB64(raw.signature) }
  const rpId = matchRpId(a.authenticatorData, rpIds)
  return { rpId, v: verifyAssertion(a, { publicKey: pk.publicKey, challenge, origins: cfg.webauthnOrigins, rpId, storedSignCount: 0 }) }
}

describe('legacy relying parties', () => {
  it('lists the current rpId first, then the legacy ones', () => {
    expect(cfg.rpIds).toEqual([NEW, OLD])
    expect(loadConfig({ NODE_ENV: 'test', WEBAUTHN_RP_ID: NEW, WEBAUTHN_LEGACY_RP_IDS: `${NEW},${OLD}` }).rpIds).toEqual([NEW, OLD])
  })

  it('verifies a new-domain wallet', () => {
    const r = check(new VirtualPasskey({ rpId: NEW, origin: ORIGIN }))
    expect(r.rpId).toBe(NEW)
    expect(r.v.ok).toBe(true)
  })

  it('verifies a restored old wallet signing for the legacy rpId on the new origin', () => {
    const r = check(new VirtualPasskey({ kind: 'browser', rpId: OLD, origin: ORIGIN }))
    expect(r.rpId).toBe(OLD)
    expect(r.v.ok).toBe(true)
  })

  it('refuses the legacy rpId once it is no longer configured', () => {
    const r = check(new VirtualPasskey({ kind: 'browser', rpId: OLD, origin: ORIGIN }), {}, [NEW])
    expect(r.v).toEqual({ ok: false, reason: 'rp_id_mismatch' })
  })

  it('refuses an unknown rpId and a foreign origin', () => {
    expect(check(new VirtualPasskey({ rpId: 'evil.example', origin: ORIGIN })).v).toEqual({ ok: false, reason: 'rp_id_mismatch' })
    expect(check(new VirtualPasskey({ rpId: OLD, origin: 'https://evil.example' })).v.ok).toBe(false)
  })
  it('spots pages on a legacy domain, so no new wallet is made there', () => {
    expect(isLegacyOrigin(`https://${OLD}`, cfg.rpIds)).toBe(true)
    expect(isLegacyOrigin(ORIGIN, cfg.rpIds)).toBe(false)
    expect(isLegacyOrigin(undefined, cfg.rpIds)).toBe(false)
    expect(isLegacyOrigin('not a url', cfg.rpIds)).toBe(false)
    expect(isLegacyOrigin(`https://${OLD}`, [NEW])).toBe(false)
  })
})
