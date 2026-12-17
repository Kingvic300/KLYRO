/** Guardian recovery routes for Solana smart accounts. The rules are enforced by the Solana program. */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx, SessionInfo } from '../configuration/context'
import type { NetworkName } from '../configuration/config'
import { InjectCtx } from '../configuration/ctx'
import { assertionSchema } from '../dtos/common.dto'
import { decodeB64, isAddress, sha256 } from '../utils/encoding'
import { ApiError, bad, notFound } from '../exception/errors'
import { readOnchain } from './accounts/registry'
import { approve, emailGuardianApprove, emailGuardianStart, getRecovery, openRecovery, refresh, view, type RecoveryRow } from './recovery/recovery'
import { publicJob, relay, relaySchema } from './relayer/relayer'
import { rateLimit } from '../utils/ratelimit'
import { toAssertion } from './auth.service'

const key33 = z.string().refine((s) => {
  try {
    const b = decodeB64(s)
    return b.length === 33 && (b[0] === 2 || b[0] === 3)
  } catch {
    return false
  }
}, 'must be a 33-byte compressed P-256 key')

export const openSchema = z.object({ account: z.string().refine(isAddress, 'must be an address'), newSigner: z.object({ publicKey: key33, kind: z.enum(['webauthn', 'browser']), credentialId: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/) }), expiresAt: z.number().int().positive(), assertion: assertionSchema })
export const approveSchema = z.object({ guardian: z.string().refine(isAddress, 'must be an address'), signature: z.string().min(1).max(200) })
export const codeSchema = z.object({ code: z.string().max(12) })

@Injectable()
export class RecoveryService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async load(id: string): Promise<RecoveryRow> {
    const row = await getRecovery(this.ctx, id)
    if (!row) throw notFound('No such recovery request.')
    return refresh(this.ctx, row)
  }

  /** On-chain recovery settings a new device needs to sign the request (all public on-chain data). */
  async state(network: NetworkName, account: string) {
    const ctx = this.ctx
    if (!isAddress(account)) throw bad('account must be an address.', 'invalid_address')
    const chain = ctx.chains[network]!
    const o = await readOnchain(chain, account)
    if (!o) throw notFound('No such account on-chain.')
    return { account, epoch: o.recoveryEpoch, guardians: o.guardians, threshold: o.recoveryThreshold, timelockSecs: o.recoveryTimelockSecs, programId: chain.net.programId, chainId: chain.net.chainId, rpId: ctx.cfg.WEBAUTHN_RP_ID }
  }

  /** Opens a recovery request: 201, or 200 when it repeats one already open. */
  async open(network: NetworkName, ipHash: string, b: z.infer<typeof openSchema>) {
    await rateLimit(this.ctx.redis, `recovery-open-acct:${b.account}`, 5, 86_400)
    // One network address cannot spend the sponsor's daily budget across many accounts.
    await rateLimit(this.ctx.redis, `recovery-open-ip:${ipHash}`, 10, 86_400)
    const out = await openRecovery(this.ctx, network, { ...b, assertion: toAssertion(b.assertion) }, ipHash)
    return { status: out.replay ? 200 : 201, body: await view(this.ctx, out.row) }
  }

  async mine(s: SessionInfo) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query<RecoveryRow>(`select r.*, a.address from recovery_requests r join accounts a on a.id = r.account_id where r.account_id = $1 order by r.created_at desc limit 20`, [s.accountId])
    return { requests: await Promise.all(rows.map(async (x) => view(ctx, await refresh(ctx, x)))) }
  }

  async cancelLink(token: string) {
    const { rows } = await this.ctx.db.query('select request_id from cancel_links where token_hash = $1 and expires_at > now()', [Buffer.from(sha256(token))])
    if (!rows[0]) throw notFound('This link has expired.')
    return view(this.ctx, await this.load(rows[0].request_id))
  }

  async get(id: string) {
    return view(this.ctx, await this.load(id))
  }

  async approve(id: string, b: z.infer<typeof approveSchema>) {
    const row = await this.load(id)
    return view(this.ctx, await approve(this.ctx, row, b.guardian, decodeB64(b.signature), 'wallet'))
  }

  async emailStart(id: string) {
    await emailGuardianStart(this.ctx, await this.load(id))
    return { sent: true, note: 'If this account has an email guardian, a code was sent to its verified address.' }
  }

  async emailApprove(id: string, b: z.infer<typeof codeSchema>) {
    const row = await this.load(id)
    return view(this.ctx, await emailGuardianApprove(this.ctx, row, b.code))
  }

  /** Owner cancellation: a passkey-signed cancel_recovery action, relayed like any other. 202, or 200 on replay. */
  async cancel(id: string, s: SessionInfo, ipHash: string, readBody: () => z.infer<typeof relaySchema>) {
    const row = await this.load(id)
    if (Number(row.account_id) !== s.accountId) throw notFound('No such recovery request.')
    const input = readBody()
    if (input.action.type !== 'cancel_recovery' || input.action.newPublicKey.replace(/=+$/, '') !== row.new_public_key || input.action.epoch !== row.epoch) throw new ApiError(400, 'invalid_request', 'The signed action must cancel this request.')
    const out = await relay(this.ctx, s, input, undefined, ipHash)
    return { status: out.replay ? 200 : 202, body: { ...publicJob(out.job), replayed: out.replay || undefined } }
  }
}
