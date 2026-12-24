/**
 * The recovery code: one code the person keeps, for the networks guardians do not cover. Klyro never sees it. It
 * stores the Bitcoin and Gno keys encrypted on the device with the code, and the address the code controls on Base and
 * Monad (added there as an owner, see EvmWalletService). The vault's id is derived from the code, so knowing the id
 * means holding the code; the ciphertext is useless without it.
 */
import { Inject, Injectable } from '@nestjs/common'
import { p256 } from '@noble/curves/nist.js'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { b64Field } from '../dtos/common.dto'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { decodeB64, sha256 } from '../utils/encoding'
import { verifyAssertion } from './auth/webauthn'
import { BuyService } from './buy.service'
import { EvmWalletService } from './evm-wallet.service'
import { uncompressed } from './stellar/core'
import { event } from './stellar/events'
import { assertNotLocked } from './stellar/locks'
import { stellarNet } from './stellar/net'
import { readKeys } from './stellar/state'

const vaultId = z.string().regex(/^[0-9a-f]{64}$/)
const proof = {
  /** When it was signed (ms). Good for five minutes. */
  at: z.number().int(),
  publicKey: z.string().min(40).max(100),
  assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }),
}
const saveSchema = z.object({ id: vaultId, evmOwner: z.string().regex(/^0x[0-9a-f]{40}$/), ciphertext: z.string().min(20).max(4096), btc: z.boolean(), gno: z.boolean(), ...proof })
const removeSchema = z.object(proof)
type Proof = z.infer<typeof removeSchema>

/** What the passkey signs to save or remove a vault. The app builds the same text (frontend/src/lib/recoveryCode.ts). */
export const vaultMessage = (op: 'save' | 'remove', wallet: string, at: number, v?: { id: string; evmOwner: string; ciphertext: string; btc: boolean; gno: boolean }) =>
  ['klyro/recovery-code/v1', op, wallet, at, ...(v ? [v.id, v.evmOwner, v.btc, v.gno, v.ciphertext] : [])].join('\n')

@Injectable()
export class RecoveryCodeService {
  constructor(
    @InjectCtx() private readonly ctx: Ctx,
    @Inject(EvmWalletService) private readonly evm: EvmWalletService,
    @Inject(BuyService) private readonly buy: BuyService,
  ) {}

  async get(wallet: string) {
    const v = (await this.ctx.db.query<{ evm_owner: string; has_btc: boolean; has_gno: boolean; created_at: Date }>('select evm_owner, has_btc, has_gno, created_at from recovery_vaults where wallet = $1', [wallet])).rows[0]
    return { code: v ? { evmOwner: v.evm_owner, btc: v.has_btc, gno: v.has_gno, createdAt: v.created_at } : null }
  }

  /** A sign-in alone may not replace or remove the vault: that would quietly break the owner's recovery. A passkey must sign it. */
  private async assertSigned(wallet: string, p: Proof, message: string) {
    if (Math.abs(Date.now() - p.at) > 300_000) throw bad('That took too long. Try again.', 'expired')
    const n = stellarNet(this.ctx)
    if (!n) throw unavailable('Stellar is not configured.', 'not_configured')
    const key = Buffer.from(uncompressed(decodeB64(p.publicKey)))
    if (!(await readKeys(n, wallet)).passkeys.includes(key.toString('base64'))) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
    const a = { credentialId: p.assertion.credentialId, authenticatorData: decodeB64(p.assertion.authenticatorData), clientDataJSON: decodeB64(p.assertion.clientDataJSON), signature: decodeB64(p.assertion.signature) }
    const v = verifyAssertion(a, { publicKey: p256.Point.fromHex(key.toString('hex')).toBytes(true), challenge: sha256(message), origins: this.ctx.cfg.webauthnOrigins, rpId: this.ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
    if (!v.ok) throw new ApiError(401, 'unauthorized', `The passkey signature was refused: ${v.reason}.`)
  }

  async save(wallet: string, body: Reader) {
    const i = body(saveSchema)
    await this.assertSigned(wallet, i, vaultMessage('save', wallet, i.at, i))
    await this.ctx.db.query(
      `insert into recovery_vaults (wallet, id, evm_owner, ciphertext, has_btc, has_gno) values ($1, $2, $3, $4, $5, $6)
       on conflict (wallet) do update set id = excluded.id, evm_owner = excluded.evm_owner, ciphertext = excluded.ciphertext, has_btc = excluded.has_btc, has_gno = excluded.has_gno, created_at = now()`,
      [wallet, i.id, i.evmOwner, i.ciphertext, i.btc, i.gno],
    )
    await event(this.ctx, { address: wallet, kind: 'recovery', title: 'Recovery code made' })
    return this.get(wallet)
  }

  async remove(wallet: string, body: Reader) {
    const i = body(removeSchema)
    await this.assertSigned(wallet, i, vaultMessage('remove', wallet, i.at))
    await this.ctx.db.query('delete from recovery_vaults where wallet = $1', [wallet])
    await event(this.ctx, { address: wallet, kind: 'recovery', title: 'Recovery code turned off' })
    return { code: null }
  }

  private async byId(id: string) {
    const v = (await this.ctx.db.query<{ wallet: string; ciphertext: string }>('select wallet, ciphertext from recovery_vaults where id = $1', [vaultId.parse(id)])).rows[0]
    if (!v) throw notFound('No wallet uses that recovery code. Check it for typing mistakes.')
    return v
  }

  /** With the code: the encrypted keys, and what the code can open on Base and Monad. */
  async open(body: Reader) {
    const { id } = body(z.object({ id: vaultId }))
    const v = await this.byId(id)
    return { wallet: v.wallet, ciphertext: v.ciphertext, evm: await this.evm.byCode(id) }
  }

  async btcInfo(body: Reader) {
    const { id } = body(z.object({ id: vaultId }))
    return this.buy.btcSendInfo((await this.byId(id)).wallet)
  }

  /** Passes on a transaction signed on the device with the recovered key. */
  async btcBroadcast(body: Reader) {
    const { id } = body(z.object({ id: vaultId, hex: z.string() }))
    const { wallet } = await this.byId(id)
    await assertNotLocked(this.ctx, wallet)
    return this.buy.btcBroadcast(wallet, body)
  }
}
