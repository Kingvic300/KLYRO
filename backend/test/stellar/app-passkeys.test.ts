/** Passkeys used in the phone apps: Android names its signing certificate as the origin, iPhones name the domain. */
import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { loadConfig, androidOrigin } from '../../src/configuration/config'
import { AppLinksController } from '../../src/controller/app-links.controller'
import type { Ctx } from '../../src/configuration/context'
import { verifyAssertion } from '../../src/service/auth/webauthn'
import { decodeB64 } from '../../src/utils/encoding'
import { VirtualPasskey } from '../virtual-passkey'

const RP = 'klyro.usestakesync.xyz'
const WEB = `https://${RP}`
const cert = () => [...randomBytes(32)].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':')
const PLAY = cert()
const UPLOAD = cert()
const base = { NODE_ENV: 'test', WEBAUTHN_RP_ID: RP, CORS_ALLOWED_ORIGINS: WEB }
const cfg = loadConfig({ ...base, IOS_APP_IDS: 'ABCDE12345.xyz.usestakesync.klyro', ANDROID_PACKAGE: 'xyz.usestakesync.klyro', ANDROID_CERT_SHA256: `${PLAY}, ${UPLOAD.toLowerCase()}` })

function check(origin: string, c = cfg, rpId = RP) {
  const pk = new VirtualPasskey({ rpId, origin })
  const challenge = new Uint8Array(randomBytes(32))
  const raw = pk.assert(challenge)
  const a = { credentialId: raw.credentialId, authenticatorData: decodeB64(raw.authenticatorData), clientDataJSON: decodeB64(raw.clientDataJSON), signature: decodeB64(raw.signature) }
  return verifyAssertion(a, { publicKey: pk.publicKey, challenge, origins: c.webauthnOrigins, rpId: RP, storedSignCount: 0, onchainShape: true })
}

describe('passkeys from the phone apps', () => {
  it('writes the origin as Android does: base64url of the certificate hash, no padding', () => {
    expect(androidOrigin(Array(32).fill('FB').join(':'))).toBe(`android:apk-key-hash:${Buffer.alloc(32, 0xfb).toString('base64url')}`)
    expect(androidOrigin(PLAY)).toMatch(/^android:apk-key-hash:[A-Za-z0-9_-]{43}$/)
  })
  it('takes every listed Android certificate, iPhones and the website', () => {
    for (const o of [androidOrigin(PLAY), androidOrigin(UPLOAD), WEB]) expect(check(o).ok).toBe(true)
  })
  it('refuses another app, and any Android app when none is set', () => {
    expect(check(androidOrigin(cert()))).toEqual({ ok: false, reason: 'origin_not_allowed' })
    expect(check(androidOrigin(PLAY), loadConfig(base))).toEqual({ ok: false, reason: 'origin_not_allowed' })
  })
  it('refuses a passkey made for another domain', () => {
    expect(check(androidOrigin(PLAY), cfg, 'evil.example')).toEqual({ ok: false, reason: 'rp_id_mismatch' })
  })
  it('refuses settings that are wrong or half set, and empty ones mean off', () => {
    expect(() => loadConfig({ ...base, ANDROID_PACKAGE: 'xyz.usestakesync.klyro' })).toThrow(/go together/)
    expect(() => loadConfig({ ...base, ANDROID_CERT_SHA256: PLAY })).toThrow(/go together/)
    expect(() => loadConfig({ ...base, ANDROID_PACKAGE: 'xyz.usestakesync.klyro', ANDROID_CERT_SHA256: 'AA:BB' })).toThrow(/ANDROID_CERT_SHA256/)
    expect(() => loadConfig({ ...base, IOS_APP_IDS: 'xyz.usestakesync.klyro' })).toThrow(/IOS_APP_IDS/)
    expect(loadConfig({ ...base, IOS_APP_IDS: '', ANDROID_PACKAGE: '', ANDROID_CERT_SHA256: '' }).webauthnOrigins).toEqual([WEB])
  })
  it('publishes the files Apple and Google read, and none when the app is not set', () => {
    const on = new AppLinksController({ cfg } as Ctx)
    expect(on.apple()).toEqual({ webcredentials: { apps: ['ABCDE12345.xyz.usestakesync.klyro'] } })
    expect(on.android()[0]!.target).toEqual({ namespace: 'android_app', package_name: 'xyz.usestakesync.klyro', sha256_cert_fingerprints: [PLAY, UPLOAD] })
    const off = new AppLinksController({ cfg: loadConfig(base) } as Ctx)
    expect(() => off.apple()).toThrow()
    expect(() => off.android()).toThrow()
  })
})
