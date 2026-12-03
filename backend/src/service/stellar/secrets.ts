/** AES-256-GCM for the session keys held for recurring payments. The key is derived from STELLAR_KEY_SECRET. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { Ctx } from '../../configuration/context'

const key = (ctx: Ctx) => createHash('sha256').update(`klyro-stellar-keys|${ctx.cfg.STELLAR_KEY_SECRET}`).digest()

export function encryptSecret(ctx: Ctx, plain: string) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key(ctx), iv)
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return `v1.${iv.toString('base64')}.${enc.toString('base64')}.${c.getAuthTag().toString('base64')}`
}

export function decryptSecret(ctx: Ctx, sealed: string) {
  const [v, iv, enc, tag] = sealed.split('.')
  if (v !== 'v1') throw new Error('unknown key format')
  const d = createDecipheriv('aes-256-gcm', key(ctx), Buffer.from(iv, 'base64'))
  d.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8')
}
