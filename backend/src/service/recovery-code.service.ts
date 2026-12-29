/**
 * The recovery code: one code the person keeps, for the networks guardians do not cover. Klyro never sees it. It
 * stores the Bitcoin and Gno keys encrypted on the device with the code, and the address the code controls on Base and
 * Monad (added there as an owner, see EvmWalletService). The vault's id is derived from the code, so knowing the id
 * means holding the code; the ciphertext is useless without it.
 *
 * The person may keep only half of it and leave the other here (Klyro as guardian of these networks). Klyro's half opens
 * nothing alone, and goes only to a passkey the wallet's contract on Stellar accepts now: whoever lost every device gets
 * there by recovering that account, and the contract itself makes that wait and lets the owner cancel it.
 */
import { Inject, Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { notFound, unavailable } from '../exception/errors'
import { assertChainEnabled } from '../chains/switches'
import { suiAddr, suiNet } from '../gateway/sui'
import { BuyService } from './buy.service'
import { EvmWalletService } from './evm-wallet.service'
import { assertWalletSigned, proofFields } from './passkey-vault.service'
import { event } from './stellar/events'
import { pushTo } from './stellar/push'
import { assertNotLocked } from './stellar/locks'
import { SolWalletService } from './sol-wallet.service'
import { byCode, prepareByCode, submitByCode } from './sui/code'

const vaultId = z.string().regex(/^[0-9a-f]{64}$/)
const saveSchema = z.object({ id: vaultId, evmOwner: z.string().regex(/^0x[0-9a-f]{40}$/), ciphertext: z.string().min(20).max(4096), btc: z.boolean(), gno: z.boolean(), klyroHalf: z.string().regex(/^[0-9a-f]{32}$/).optional(), suiOwner: z.string().regex(/^0x[0-9a-f]{64}$/).optional(), ...proofFields })
const halfSchema = z.object({ wallet: z.string().regex(/^C[A-Z2-7]{55}$/), ...proofFields })
/** Without `to`: the wallet's current devices are put back in charge. */
const suiSchema = z.object({ id: vaultId, address: suiAddr, to: suiAddr.optional(), asset: z.enum(['SUI', 'USDC']).default('SUI') })
const removeSchema = z.object(proofFields)

/** What the passkey signs to save or remove a vault. The app builds the same text (frontend/src/lib/recoveryCode.ts). */
export const vaultMessage = (op: 'save' | 'remove' | 'half', wallet: string, at: number, v?: { id: string; evmOwner: string; ciphertext: string; btc: boolean; gno: boolean; klyroHalf?: string; suiOwner?: string }) =>
  ['klyro/recovery-code/v1', op, wallet, at, ...(v ? [v.id, v.evmOwner, v.btc, v.gno, v.ciphertext] : []), ...(v?.klyroHalf ? [`half:${v.klyroHalf}`] : []), ...(v?.suiOwner ? [`sui:${v.suiOwner}`] : [])].join('\n')

@Injectable()
export class RecoveryCodeService {
  constructor(
    @InjectCtx() private readonly ctx: Ctx,
    @Inject(EvmWalletService) private readonly evm: EvmWalletService,
    @Inject(BuyService) private readonly buy: BuyService,
    @Inject(SolWalletService) private readonly sol: SolWalletService,
  ) {}

  async get(wallet: string) {
    const v = (await this.ctx.db.query<{ evm_owner: string; has_btc: boolean; has_gno: boolean; halves: boolean; sui_owner: string | null; created_at: Date }>('select evm_owner, sui_owner, has_btc, has_gno, klyro_half is not null as halves, created_at from recovery_vaults where wallet = $1', [wallet])).rows[0]
    return { code: v ? { evmOwner: v.evm_owner, btc: v.has_btc, gno: v.has_gno, halves: v.halves, sui: v.sui_owner, createdAt: v.created_at } : null }
  }

  async save(wallet: string, body: Reader) {
    const i = body(saveSchema)
    await assertWalletSigned(this.ctx, wallet, i, vaultMessage('save', wallet, i.at, i))
    await this.ctx.db.query(
      `insert into recovery_vaults (wallet, id, evm_owner, ciphertext, has_btc, has_gno, klyro_half, sui_owner) values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (wallet) do update set id = excluded.id, evm_owner = excluded.evm_owner, ciphertext = excluded.ciphertext, has_btc = excluded.has_btc, has_gno = excluded.has_gno, klyro_half = excluded.klyro_half, sui_owner = excluded.sui_owner, created_at = now()`,
      [wallet, i.id, i.evmOwner, i.ciphertext, i.btc, i.gno, i.klyroHalf ?? null, i.suiOwner ?? null],
    )
    if (i.suiOwner) await this.ctx.db.query('insert into sui_code_owners (address, wallet) values ($1, $2) on conflict (address) do nothing', [i.suiOwner, wallet])
    await event(this.ctx, { address: wallet, kind: 'recovery', title: 'Recovery code made' })
    return this.get(wallet)
  }

  async remove(wallet: string, body: Reader) {
    const i = body(removeSchema)
    await assertWalletSigned(this.ctx, wallet, i, vaultMessage('remove', wallet, i.at))
    await this.ctx.db.query('delete from recovery_vaults where wallet = $1', [wallet])
    await event(this.ctx, { address: wallet, kind: 'recovery', title: 'Recovery code turned off' })
    return { code: null }
  }

  /** Klyro's half, to a passkey of the wallet. The owner is told each time, on every device. */
  async half(body: Reader) {
    const i = body(halfSchema)
    await assertWalletSigned(this.ctx, i.wallet, i, vaultMessage('half', i.wallet, i.at))
    await assertNotLocked(this.ctx, i.wallet)
    const v = (await this.ctx.db.query<{ klyro_half: string | null }>('select klyro_half from recovery_vaults where wallet = $1', [i.wallet])).rows[0]
    if (!v?.klyro_half) throw notFound('Klyro keeps no half of a code for this wallet.')
    await event(this.ctx, { address: i.wallet, kind: 'recovery', title: 'Klyro’s half of your recovery code was used' })
    await pushTo(this.ctx, i.wallet, { title: 'Your recovery code was used', body: 'One of your devices asked for Klyro’s half. Not you? Lock your account now.', url: '/app/security/recovery', tag: 'recovery-half', ttl: 86_400 }).catch(() => {})
    return { half: v.klyro_half }
  }

  private async byId(id: string) {
    const v = (await this.ctx.db.query<{ wallet: string; ciphertext: string; sui_owner: string | null }>('select wallet, ciphertext, sui_owner from recovery_vaults where id = $1', [vaultId.parse(id)])).rows[0]
    if (!v) throw notFound('No wallet uses that recovery code. Check it for typing mistakes.')
    return v
  }

  /** With the code: the encrypted keys, and what the code can open on Base and Monad. */
  async open(body: Reader) {
    const { id } = body(z.object({ id: vaultId }))
    const v = await this.byId(id)
    const n = this.ctx.cfg.SUI_KEEP_ADDRESS && v.sui_owner ? suiNet(this.ctx) : null
    // Sui being down must not hide the rest.
    const [evm, sui] = await Promise.all([this.evm.byCode(id), n ? byCode(this.ctx, n, v.wallet, v.sui_owner!).catch(() => null) : []])
    return { wallet: v.wallet, ciphertext: v.ciphertext, evm, sui }
  }

  /** On Sui, for the code to sign: the wallet's current devices back in charge, or one coin moved out. */
  async suiPrepare(body: Reader) {
    const { id, ...i } = body(suiSchema)
    const n = this.suiOn()
    const v = await this.byId(id)
    await assertChainEnabled(this.ctx, 'sui', n.name)
    await assertNotLocked(this.ctx, v.wallet)
    if (!v.sui_owner) throw notFound('This code was not set up on Sui.')
    return prepareByCode(this.ctx, n, { wallet: v.wallet, owner: v.sui_owner }, i)
  }

  async suiSubmit(body: Reader) {
    const i = body(z.object({ id: z.string().max(64), signature: z.string().max(200) }))
    const n = this.suiOn()
    await assertChainEnabled(this.ctx, 'sui', n.name)
    return submitByCode(this.ctx, n, i.id, i.signature)
  }

  private suiOn() {
    const n = this.ctx.cfg.SUI_KEEP_ADDRESS ? suiNet(this.ctx) : null
    if (!n) throw unavailable('Recovery codes are not switched on for Sui yet.', 'not_configured')
    return n
  }

  /** Solana's key comes from the Bitcoin key, so a code that holds that one opens it too. */
  async solInfo(body: Reader) {
    const { id, to } = body(z.object({ id: vaultId, to: z.string().max(44).optional() }))
    // Klyro takes no fee on money being rescued.
    return { ...(await this.sol.sendInfo((await this.byId(id)).wallet, to)), klyroFee: null }
  }

  async solBroadcast(body: Reader) {
    const { id, tx } = body(z.object({ id: vaultId, tx: z.string().max(2000) }))
    return this.sol.broadcast((await this.byId(id)).wallet, tx)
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
