import { Injectable } from '@nestjs/common'
import { assertChainEnabled } from '../chains/switches'
import type { Request } from 'express'
import { p256 } from '@noble/curves/nist.js'
import { z } from 'zod'
import { normalizeSuiAddress, toBase64 } from '@mysten/sui/utils'
import { Transaction } from '@mysten/sui/transactions'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { parseBody } from '../decorators/params.decorator'
import { ApiError, bad, unavailable } from '../exception/errors'
import { b64Field } from '../dtos/common.dto'
import { b64url, decodeB64, randomToken } from '../utils/encoding'
import { normalizeSignature, verifyAssertion } from './auth/webauthn'
import { approvalKey, settleApproval } from './approvals'
import { identityOf } from './identity.service'
import { pushTo } from './stellar/push'
import { describeAgent } from './stellar/wallet'
import type { Reader } from '../decorators/params.decorator'
import { COIN, balances, buildTransfer, challengeFor, fromUnits, passkeySignature, sameType, suiAddr, suiAddress, suiNet, toUnits } from '../gateway/sui'

export const accountQuery = z.object({ publicKey: z.string().min(40).max(100) })
const prepareSchema = z.object({ publicKey: z.string().min(40).max(100), to: suiAddr, asset: z.enum(['SUI', 'USDC']), amount: z.string().regex(/^\d{1,12}(\.\d{1,9})?$/) })
const submitSchema = z.object({ id: z.string().max(64), publicKey: z.string().min(40).max(100), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) })

/** Sui sends from a passkey address, gas paid by Klyro's sponsor. Prepare, then submit the signed bytes. */
@Injectable()
export class SuiService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private net() {
    const n = suiNet(this.ctx)
    if (!n) throw unavailable('Sui is not enabled on this deployment.', 'not_configured')
    return n
  }

  config() {
    const n = suiNet(this.ctx)
    return n ? { enabled: true, network: n.name, sponsor: n.sponsor.toSuiAddress(), usdc: n.usdc } : { enabled: false }
  }

  async account(q: z.infer<typeof accountQuery>) {
    const address = suiAddress(decodeB64(q.publicKey))
    return { address, balances: await balances(this.net(), address) }
  }

  /** The body is read after the network check, so a disabled deployment says so first. */
  async prepare(req: Request) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = parseBody(req, prepareSchema)
    const sender = suiAddress(decodeB64(i.publicKey))
    const risks: { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[] = []
    if (i.to.toLowerCase() === sender.toLowerCase()) risks.push({ level: 'block', code: 'self', title: 'Sending to yourself', explain: 'The recipient is this same account.' })
    const units = toUnits(i.amount, i.asset === 'SUI' ? 9 : 6)
    if (units <= 0n) throw bad('Enter an amount.')
    const bal = await balances(n, sender)
    if (toUnits(bal[i.asset], i.asset === 'SUI' ? 9 : 6) < units) risks.push({ level: 'block', code: 'balance', title: `Not enough ${i.asset}`, explain: `The account holds ${bal[i.asset]} ${i.asset}.` })
    const preview = { title: `Send ${i.amount} ${i.asset}`, summary: `You're sending ${i.amount} ${i.asset} to ${i.to.slice(0, 6)}…${i.to.slice(-4)} on Sui ${n.name}. Klyro pays the gas.`, network: `sui-${n.name}`, risks, effects: [] as { asset: string; delta: string }[], feePaidBy: 'Klyro' }
    if (risks.some((x) => x.level === 'block')) return ({ id: null, challenge: null, preview, blocked: true })
    const bytes = await buildTransfer(n, sender, i.to, i.asset, units)
    if (selfPaid(bytes, sender)) {
      preview.summary = preview.summary.replace('Klyro pays the gas.', 'Klyro cannot pay the gas right now, so this account pays it: at most 0.01 SUI.')
      preview.feePaidBy = 'you'
    }
    // A real dry run: the balance changes the network reports, not ones we infer.
    const dry = await n.client.simulateTransaction({ transaction: bytes, include: { balanceChanges: true } })
    if (dry.$kind !== 'Transaction' || !dry.Transaction.status.success) {
      const st = dry.Transaction?.status ?? dry.FailedTransaction?.status
      preview.risks.push({ level: 'block', code: 'simulation', title: 'The network would refuse this', explain: st && !st.success ? st.error.message : 'Simulation failed.' })
      return ({ id: null, challenge: null, preview, blocked: true })
    }
    preview.effects = (dry.Transaction.balanceChanges ?? [])
      .filter((b) => normalizeSuiAddress(b.address) === normalizeSuiAddress(sender))
      .map((b) => ({ asset: sameType(b.coinType, COIN.SUI.type) ? 'SUI' : sameType(b.coinType, n.usdc) ? 'USDC' : b.coinType.split('::').pop()!, delta: fromUnits(BigInt(b.amount), sameType(b.coinType, COIN.SUI.type) ? 9 : 6) }))
    const id = randomToken(16)
    const challenge = challengeFor(bytes)
    await ctx.redis.set(`sui:prep:${id}`, JSON.stringify({ bytes: toBase64(bytes), sender, challenge: b64url(challenge), request: { publicKey: i.publicKey, to: i.to, asset: i.asset, amount: i.amount }, preview }), 'EX', 300)
    // `txBytes` lets the client recompute the challenge and check the transfer before signing (T-1).
    return ({ id, challenge: b64url(challenge), txBytes: toBase64(bytes), preview, blocked: false })
  }

  async submit(req: Request) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = parseBody(req, submitSchema)
    const raw = await ctx.redis.getdel(`sui:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { bytes: string; sender: string; challenge: string }
    const key = decodeB64(i.publicKey)
    const compressed = key.length === 33 ? key : p256.Point.fromHex(Buffer.from(key).toString('hex')).toBytes(true)
    if (suiAddress(compressed) !== prep.sender) throw bad('That passkey is not the sender.')
    const a = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    const v = verifyAssertion(a, { publicKey: compressed, challenge: decodeB64(prep.challenge), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
    if (!v.ok) throw new ApiError(401, 'unauthorized', `The passkey signature was refused: ${v.reason}.`)
    const bytes = decodeB64(prep.bytes)
    const userSig = passkeySignature(compressed, a.authenticatorData, a.clientDataJSON, normalizeSignature(a.signature)!)
    const signatures = selfPaid(bytes, prep.sender) ? [userSig] : [userSig, (await n.sponsor.signTransaction(bytes)).signature]
    const res = await n.client.executeTransaction({ transaction: bytes, signatures })
    const t = res.Transaction ?? res.FailedTransaction!
    if (res.$kind !== 'Transaction' || !t.status.success) {
      const why = !t.status.success ? t.status.error.message : 'Sui refused the transaction.'
      await settleApproval(ctx, i.id, { status: 'failed', error: why })
      throw new ApiError(422, 'refused', why)
    }
    await n.client.waitForTransaction({ digest: t.digest })
    const result = { digest: t.digest, explorer: `https://suiscan.xyz/${n.name}/tx/${t.digest}` }
    // Approved on a phone for a computer: the computer learns the outcome from the approval.
    await settleApproval(ctx, i.id, { status: 'approved', result })
    return result
  }

  /**
   * A computer asks the phone to approve a prepared Sui transfer, filed with the wallet's other
   * approvals so the phone's inbox finds it. The phone gets what the computer asked for and the bytes
   * the server built, and checks them itself before its passkey signs (verify-sui).
   */
  async approval(wallet: string, ua: string | undefined, body: Reader) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = body(z.object({ prepId: z.string().max(64) }))
    const key = `sui:prep:${i.prepId}`
    const raw = await ctx.redis.get(key)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { bytes: string; sender: string; challenge: string; request?: unknown; preview?: unknown }
    if (!prep.request) throw bad('This request cannot be approved on a phone. Review it again.', 'expired')
    // Only a Sui address of this wallet's own identity.
    const who = await identityOf(ctx, wallet)
    const { rows } = who
      ? await ctx.db.query('select 1 from chain_accounts where identity_id = $1 and chain = $2 and lower(address) = lower($3)', [who.id, 'sui', prep.sender])
      : { rows: [] }
    if (!rows.length) throw new ApiError(403, 'forbidden', 'That Sui account is not this wallet’s.')
    const id = randomToken(12)
    const ttl = Math.max(60, await ctx.redis.ttl(key))
    const device = describeAgent(ua ?? '')
    const a = {
      address: wallet,
      prepId: i.prepId,
      kind: 'sui',
      status: 'pending',
      device,
      at: Date.now(),
      preview: prep.preview ?? null,
      payload: prep.challenge,
      validUntil: 0,
      parts: [{ network: 'sui', id: i.prepId, payload: prep.challenge, txBytes: prep.bytes, request: prep.request }],
    }
    await ctx.redis.set(approvalKey(id), JSON.stringify(a), 'EX', ttl)
    await ctx.redis.set(`st:appr:prep:${i.prepId}`, id, 'EX', ttl)
    await ctx.redis.zadd(`st:appr:list:${wallet}`, Date.now(), id)
    await ctx.redis.expire(`st:appr:list:${wallet}`, 600)
    const title = (prep.preview as { title?: string } | undefined)?.title ?? 'A Sui transfer'
    await pushTo(ctx, wallet, { title: 'Approve in Klyro', body: `${title} on Sui, from ${device}. Tap to review.`, url: `/app?approve=${id}`, tag: `approve-${id}`, ttl })
    return { id, expiresIn: ttl }
  }
}

/** True when the sender pays its own gas (Klyro's sponsor was empty when the transfer was built). */
function selfPaid(bytes: Uint8Array, sender: string) {
  const owner = Transaction.from(bytes).getData().gasData.owner
  return !!owner && normalizeSuiAddress(owner) === normalizeSuiAddress(sender)
}
