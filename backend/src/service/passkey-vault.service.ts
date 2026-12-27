/**
 * Backup passkeys on Bitcoin and Gno.land. Those keys come from one passkey, so another passkey of the wallet opens them
 * only from a copy: encrypted on the device with a secret that other passkey alone can give, and kept here. Klyro cannot
 * read it. Saving one takes a passkey of the wallet, and a copy is only handed out for a passkey the wallet still has.
 */
import { Injectable } from '@nestjs/common'
import { p256 } from '@noble/curves/nist.js'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { b64Field } from '../dtos/common.dto'
import { ApiError, bad, unavailable } from '../exception/errors'
import { decodeB64, sha256 } from '../utils/encoding'
import { verifyAssertion } from './auth/webauthn'
import { uncompressed } from './stellar/core'
import { event } from './stellar/events'
import { stellarNet } from './stellar/net'
import { readKeys } from './stellar/state'

/** The proof that a passkey of the wallet asked for a change to what is stored for its recovery. */
export const proofFields = {
  /** When it was signed (ms). Good for five minutes. */
  at: z.number().int(),
  publicKey: z.string().min(40).max(100),
  assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }),
}
const proofSchema = z.object(proofFields)
export type Proof = z.infer<typeof proofSchema>

const full = (k: string) => Buffer.from(uncompressed(decodeB64(k))).toString('base64')

async function passkeysOf(ctx: Ctx, wallet: string) {
  const n = stellarNet(ctx)
  if (!n) throw unavailable('Stellar is not configured.', 'not_configured')
  return (await readKeys(n, wallet)).passkeys
}

/** A sign-in alone may not change what brings a wallet back: that would quietly break it. A passkey must sign `message`. */
export async function assertWalletSigned(ctx: Ctx, wallet: string, p: Proof, message: string) {
  if (Math.abs(Date.now() - p.at) > 300_000) throw bad('That took too long. Try again.', 'expired')
  const key = full(p.publicKey)
  const passkeys = await passkeysOf(ctx, wallet)
  if (!passkeys.includes(key)) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
  const a = { credentialId: p.assertion.credentialId, authenticatorData: decodeB64(p.assertion.authenticatorData), clientDataJSON: decodeB64(p.assertion.clientDataJSON), signature: decodeB64(p.assertion.signature) }
  const v = verifyAssertion(a, { publicKey: p256.Point.fromHex(Buffer.from(key, 'base64').toString('hex')).toBytes(true), challenge: sha256(message), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
  if (!v.ok) throw new ApiError(401, 'unauthorized', `The passkey signature was refused: ${v.reason}.`)
  return passkeys
}

const saveSchema = z.object({ forKey: z.string().min(40).max(100), ciphertext: z.string().min(20).max(4096), btc: z.boolean(), gno: z.boolean(), ...proofFields })

/** What the passkey signs to save a copy. The app builds the same text (frontend/src/lib/backupPasskey.ts). */
export const passkeyVaultMessage = (wallet: string, at: number, v: { forKey: string; ciphertext: string; btc: boolean; gno: boolean }) =>
  ['klyro/backup-passkey/v1', 'save', wallet, at, v.forKey, v.btc, v.gno, v.ciphertext].join('\n')

@Injectable()
export class PasskeyVaultService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** The copies of the passkeys the wallet has now. One made for a passkey since removed is never given out. */
  async list(wallet: string) {
    const [{ rows }, keys] = await Promise.all([
      this.ctx.db.query<{ public_key: string; ciphertext: string; saved_by: string; has_btc: boolean; has_gno: boolean; created_at: Date }>('select public_key, ciphertext, saved_by, has_btc, has_gno, created_at from passkey_vaults where wallet = $1', [wallet]),
      passkeysOf(this.ctx, wallet),
    ])
    return { items: rows.filter((r) => keys.includes(r.public_key)).map((r) => ({ publicKey: r.public_key, ciphertext: r.ciphertext, savedBy: r.saved_by, btc: r.has_btc, gno: r.has_gno, createdAt: r.created_at })) }
  }

  async save(wallet: string, body: Reader) {
    const i = body(saveSchema)
    if (!i.btc && !i.gno) throw bad('There is no key to save.')
    const keys = await assertWalletSigned(this.ctx, wallet, i, passkeyVaultMessage(wallet, i.at, i))
    const forKey = full(i.forKey)
    if (!keys.includes(forKey)) throw bad('Add that device to your wallet first.')
    await this.ctx.db.query(
      `insert into passkey_vaults (wallet, public_key, ciphertext, has_btc, has_gno, saved_by) values ($1, $2, $3, $4, $5, $6)
       on conflict (wallet, public_key) do update set ciphertext = excluded.ciphertext, has_btc = excluded.has_btc, has_gno = excluded.has_gno, saved_by = excluded.saved_by, created_at = now()`,
      [wallet, forKey, i.ciphertext, i.btc, i.gno, full(i.publicKey)],
    )
    // Copies for passkeys the wallet no longer has are of no use to anyone.
    await this.ctx.db.query('delete from passkey_vaults where wallet = $1 and public_key <> all($2)', [wallet, keys])
    await event(this.ctx, { address: wallet, kind: 'recovery', title: `Another device can open your ${[i.btc && 'Bitcoin', i.gno && 'Gno'].filter(Boolean).join(' and ')} wallet` })
    return this.list(wallet)
  }
}
