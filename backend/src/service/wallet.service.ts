/**
 * One Klyro wallet over several chains: one passkey confirmation for a change that applies to all of
 * the wallet's accounts (lock, limits, allowlist, devices, recovery, a PIN or tap to pay).
 *
 * Each chain prepares its own part as usual (POST /v1/<chain>/prepare). POST /v1/wallet/joint takes
 * those prepared ids, puts each part's 32-byte signing hash in the fixed chain order and returns the
 * one challenge to sign (gateway/joint.ts). POST /v1/wallet/joint/submit verifies the assertion and
 * submits every part to its chain, each with the whole hash list and its own index.
 *
 * Adding a chain: register its service in `chains` below (preparedPayload + submitPrepared) and add
 * it to JOINT_ORDER. Nothing else here changes.
 */
import { Inject, Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { b64Field } from '../dtos/common.dto'
import { bad } from '../exception/errors'
import { JOINT_ORDER, MAX_JOINT, jointChallenge, type JointChain } from '../gateway/joint'
import { b64url, decodeB64, randomToken } from '../utils/encoding'
import { StarknetService } from './starknet.service'
import { StellarService } from './stellar.service'

type Assertion = { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string }
interface ChainPart {
  preparedPayload(id: string): Promise<{ payload: Uint8Array; wallet: string } | null>
  submitPrepared(ipHash: string, i: { id: string; publicKey: string; assertion: Assertion }, joint: { hashes: Uint8Array[]; index: number }): Promise<unknown>
}

const TTL = 600

@Injectable()
export class WalletService {
  private readonly chains: Record<JointChain, ChainPart>
  constructor(
    @InjectCtx() private readonly ctx: Ctx,
    @Inject(StellarService) stellar: StellarService,
    @Inject(StarknetService) starknet: StarknetService,
  ) {
    this.chains = { stellar, starknet }
  }

  /** The one challenge for several prepared parts of the same wallet. */
  async joint(body: Reader) {
    const i = body(z.object({ parts: z.array(z.object({ network: z.enum(JOINT_ORDER), id: z.string().max(64) })).min(2).max(MAX_JOINT) }))
    const parts = [...i.parts].sort((a, b) => JOINT_ORDER.indexOf(a.network) - JOINT_ORDER.indexOf(b.network))
    if (new Set(parts.map((p) => p.network)).size !== parts.length) throw bad('One part per network.')
    const loaded = await Promise.all(parts.map((p) => this.chains[p.network].preparedPayload(p.id)))
    if (loaded.some((x) => !x)) throw bad('This request expired. Review it again.', 'expired')
    if (new Set(loaded.map((x) => x!.wallet)).size !== 1) throw bad('Every part must belong to the same wallet.')
    const hashes = loaded.map((x) => x!.payload)
    const id = randomToken(16)
    const payload = b64url(jointChallenge(hashes))
    await this.ctx.redis.set(`jn:${id}`, JSON.stringify({ parts, hashes: hashes.map((h) => b64url(h)), payload }), 'EX', TTL)
    return { id, payload }
  }

  /** Verifies the one assertion and submits every part, in chain order. Reports each part's result. */
  async submit(ipHash: string, body: Reader) {
    const i = body(z.object({ id: z.string().max(64), publicKey: z.string().max(200), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    const raw = await this.ctx.redis.getdel(`jn:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const j = JSON.parse(raw) as { parts: { network: JointChain; id: string }[]; hashes: string[] }
    const hashes = j.hashes.map((h) => decodeB64(h))
    const results: { network: JointChain; ok: boolean; result?: unknown; error?: string }[] = []
    for (const [index, p] of j.parts.entries()) {
      try {
        const result = await this.chains[p.network].submitPrepared(ipHash, { id: p.id, publicKey: i.publicKey, assertion: i.assertion }, { hashes, index })
        results.push({ network: p.network, ok: true, result })
      } catch (e) {
        // The first part failing stops the rest; a later part failing leaves the earlier ones done.
        if (index === 0) throw e
        results.push({ network: p.network, ok: false, error: (e as Error).message })
      }
    }
    return { results }
  }
}
