/** Creates, adopts and looks up Solana smart accounts (the original backend). */
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import { encodeCreateMessage, createAccountIx, deriveSmartAccount, secp256r1Ix, type Policy } from '@klyro/sdk/protocol'
import type { Ctx, SessionInfo } from '../configuration/context'
import type { NetworkName } from '../configuration/config'
import { InjectCtx } from '../configuration/ctx'
import { assertionSchema, u64String } from '../dtos/common.dto'
import { b64url, decodeB64, isAddress, sha256, jsonSafe } from '../utils/encoding'
import { ApiError, bad, unauthorized, unavailable } from '../exception/errors'
import { consumeChallenge } from './auth/challenges'
import { verifyAssertion } from './auth/webauthn'
import { issueSession } from './auth/sessions'
import { readOnchain, recordAccount } from './accounts/registry'
import { toIx } from '../gateway/solana/solana'
import { awaitConfirmation, buildAndSimulate, signAsPayer } from '../gateway/solana/tx'
import { audit } from '../data/audit'
import { rateLimit } from '../utils/ratelimit'
import { paymasterHealthy, reserveDaily, settleDaily, sponsorFor } from './sponsor/sponsor'
import { tx } from '../data/db'
import { toAssertion } from './auth.service'

const policySchema = z.object({
  solPerTx: u64String,
  solDaily: u64String,
  tokenMint: z.string().refine(isAddress, 'must be a base58 address'),
  tokenPerTx: u64String,
  tokenDaily: u64String,
})

export const createSchema = z.object({
  challengeId: z.string(),
  publicKey: z.string(),
  kind: z.enum(['webauthn', 'browser']),
  policy: policySchema,
  expiresAt: z.number().int().positive(),
  assertion: assertionSchema,
})

@Injectable()
export class AccountsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /**
   * Bootstrap: create (or adopt) the smart account for a brand-new passkey and sign in.
   * Proof of possession = an assertion over the create message, which embeds a fresh
   * server challenge. No session is needed (there is no account yet) and none is issued
   * until the account has been read back from the chain.
   */
  async create(network: NetworkName, ipHash: string, appKeyHeader: string | undefined, b: z.infer<typeof createSchema>) {
    const ctx = this.ctx
    const chain = ctx.chains[network]!
    const publicKey = decodeB64(b.publicKey)
    if (publicKey.length !== 33 || (publicKey[0] !== 2 && publicKey[0] !== 3)) throw bad('publicKey must be a 33-byte compressed P-256 key.')
    const policy: Policy = b.policy
    if (policy.solPerTx > policy.solDaily || policy.tokenPerTx > policy.tokenDaily) throw bad('Per-transaction limits cannot exceed daily limits.')
    if (chain.net.usdcMint && policy.tokenMint !== chain.net.usdcMint) throw bad('policy.tokenMint must be this network\'s USDC mint.')

    const ch = await consumeChallenge(ctx.db, b.challengeId, 'register', network)
    const create = { chainId: chain.net.chainId, programId: chain.net.programId, publicKey, kind: b.kind, serverNonce: ch.challenge, expiresAt: BigInt(b.expiresAt), policy }
    const message = encodeCreateMessage(create)
    const a = toAssertion(b.assertion)
    const v = verifyAssertion(a, { publicKey, challenge: sha256(message), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0, onchainShape: true })
    if (!v.ok) throw new ApiError(401, 'signature_mismatch', `The passkey signature did not verify (${v.reason}).`)
    if (b.expiresAt < Math.floor(Date.now() / 1000) + 5) throw bad('The signed creation request has expired.', 'action_expired')

    const { address } = deriveSmartAccount(publicKey, chain.net.programId)
    let signature: string | undefined
    if (!(await readOnchain(chain, address))) {
      // Sponsored creation costs the paymaster rent, so it is capped per IP per day.
      await rateLimit(ctx.redis, `create:${ipHash}`, ctx.cfg.CREATE_PER_IP_PER_DAY, 86_400)
      if (!chain.paymaster) throw unavailable('Sponsored account creation is not configured.', 'not_configured')
      if (!(await paymasterHealthy(ctx, network))) throw unavailable('The paymaster is low on funds.', 'paymaster_unavailable')
      const ixs = [secp256r1Ix(publicKey, v.compactSignature, a.authenticatorData, a.clientDataJSON), createAccountIx(create, a, chain.paymaster.publicKey.toBase58())].map(toIx)
      const res = await buildAndSimulate(chain, ixs, { maxFee: BigInt(ctx.cfg.SPONSOR_MAX_FEE_LAMPORTS), payerAllowance: BigInt(ctx.cfg.MAX_CREATE_RENT_LAMPORTS), maxPriorityMicroLamports: ctx.cfg.MAX_PRIORITY_MICROLAMPORTS })
      if (!res.ok) {
        // A concurrent request may have created it in the meantime.
        if (!(await readOnchain(chain, address))) throw new ApiError(400, res.code === 'fee_above_cap' ? 'sponsor_cap_reached' : 'simulation_failed', res.error)
      } else {
        // Creation (fee + rent) counts against the sponsor's daily budget, then settles to the real cost.
        const sponsor = await sponsorFor(ctx, appKeyHeader)
        if (!sponsor) throw unauthorized('Unknown app key.')
        const budget = res.built.feeLamports + BigInt(ctx.cfg.MAX_CREATE_RENT_LAMPORTS)
        const day = await tx(ctx.db, (q) => reserveDaily(q, sponsor, budget))
        if (!day) throw new ApiError(429, 'sponsor_cap_reached', 'The daily budget for sponsored account creation is used up. Try again tomorrow.')
        const signed = await signAsPayer(chain, res.built.tx)
        signature = signed.signature
        await chain.conn.sendRawTransaction(signed.raw, { skipPreflight: true, maxRetries: 3 }).catch(() => {})
        const outcome = await awaitConfirmation(chain, signed.signature, res.built.lastValidBlockHeight)
        if (outcome !== 'unknown') {
          const t = outcome === 'expired' ? null : await chain.conn.getTransaction(signed.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }).catch(() => null)
          const charged = t?.meta ? BigInt(t.meta.preBalances[0]) - BigInt(t.meta.postBalances[0]) : 0n
          await settleDaily(ctx.db, sponsor.id, day, budget, charged)
        }
        await audit(ctx.db, { actor: 'paymaster', action: 'account.create_tx', target: address, network, detail: { signature, outcome, fee: res.built.feeLamports.toString() } })
        if (outcome === 'unknown') throw new ApiError(504, 'provider_timeout', 'Account creation was submitted but not yet confirmed. Ask for a new challenge and retry; it will not be created twice.')
      }
    }
    const rec = await recordAccount(ctx, network, address, { publicKey, credentialId: a.credentialId, kind: b.kind, rpId: ctx.cfg.WEBAUTHN_RP_ID })
    const session = await issueSession(ctx.db, rec.accountId, network, a.credentialId)
    await audit(ctx.db, { actor: `account:${rec.accountId}`, action: 'account.registered', target: address, network, ipHash: ipHash })
    return { account: { address, vault: rec.vault, network }, signer: { credentialId: a.credentialId, kind: b.kind, publicKey: b64url(publicKey) }, signature, session }
  }

  /** Current on-chain state the client needs to sign the next action (nonce, signer index, policy). */
  async me(s: SessionInfo) {
    const ctx = this.ctx
    const chain = ctx.chains[s.network]!
    const onchain = await readOnchain(chain, s.address)
    if (!onchain) throw unauthorized('The account no longer exists on-chain.')
    const { rows } = await ctx.db.query('select credential_id, public_key, kind from signers where account_id = $1 and removed_at is null', [s.accountId])
    const byKey = new Map(rows.map((x) => [x.public_key, x.credential_id]))
    return jsonSafe({
        address: s.address,
        vault: s.vault,
        network: s.network,
        programId: chain.net.programId,
        chainId: chain.net.chainId,
        nonce: onchain.nonce,
        signers: onchain.signers.map((x, index) => ({ index, publicKey: b64url(x.publicKey), kind: x.kind, credentialId: byKey.get(b64url(x.publicKey)) ?? null })),
        policy: onchain.policy,
        spent: { day: onchain.spendDay, sol: onchain.solSpent, token: onchain.tokenSpent },
        recovery: { guardians: onchain.guardians, threshold: onchain.recoveryThreshold, timelockSecs: onchain.recoveryTimelockSecs, epoch: onchain.recoveryEpoch },
        feeMode: onchain.feeMode,
        sessionEpoch: onchain.sessionEpoch,
      })
  }
}
