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
import { notFound } from '../exception/errors'
import { paymasterInvoke, uncompressed } from './stellar/core'
import { stellarNet } from './stellar/net'
import { readAccount as readStellar } from './stellar/state'
import { waitingKey } from './stellar/email-recovery'
import { changeFeesOwed } from './stellar/wallet'
import { toUnits } from './stellar/actions'
import { starknetNet } from './starknet/net'
import { readAccount as readStarknet } from './starknet/state'
import { send as starknetSend } from './starknet/core'
import { walletAccount } from './starknet/wallet'
import { assertChainEnabled } from '../chains/switches'
import { depositMove, getMove, moveOff, quoteMove } from './wallet/move'

const walletAddress = z.string().regex(/^[GC][A-Z2-7]{55}$/)
const pubKey = z.string().min(40).max(100)
const RECOVERY_TTL = 30 * 86_400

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
    if (parts.some((p) => p.network === 'stellar') && !(await this.stellarJoint(loaded[0]!.wallet)))
      throw bad('This wallet needs the latest account update (Security, Upgrade) to confirm everything at once.', 'joint_unsupported')
    const hashes = loaded.map((x) => x!.payload)
    const id = randomToken(16)
    const payload = b64url(jointChallenge(hashes))
    await this.ctx.redis.set(`jn:${id}`, JSON.stringify({ parts, hashes: hashes.map((h) => b64url(h)), payload }), 'EX', TTL)
    // The parts and their hashes, in challenge order: the client checks its own parts are there (T-1).
    return { id, payload, parts, hashes: hashes.map((h) => b64url(h)) }
  }

  /** Whether the wallet's Stellar account runs code that accepts a joint signature. */
  private async stellarJoint(wallet: string) {
    const ok = this.ctx.cfg.STELLAR_JOINT_WASMS.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
    if (!ok.length) return false
    const n = stellarNet(this.ctx)
    if (!n) return false
    const s = await readStellar(n, wallet)
    if (s.exists) return !!s.wasmHash && ok.includes(s.wasmHash)
    // Not deployed yet: it will be deployed with the factory's current code.
    const latest = await this.ctx.redis.get('st:latestWasm').catch(() => null)
    return !!latest && ok.includes(latest)
  }

  /** Verifies the one assertion and submits every part, in chain order. Reports each part's result. */
  async submit(ipHash: string, body: Reader) {
    const i = body(z.object({ id: z.string().max(64), publicKey: z.string().max(200), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    const peek = await this.ctx.redis.get(`jn:${i.id}`)
    if (!peek) throw bad('This request expired. Review it again.', 'expired')
    // Every part's chain must be running before any part is sent: a paused second chain would leave the first done alone.
    for (const p of (JSON.parse(peek) as { parts: { network: JointChain }[] }).parts) {
      const n = p.network === 'stellar' ? stellarNet(this.ctx) : starknetNet(this.ctx)
      if (n) await assertChainEnabled(this.ctx, p.network, n.name)
    }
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

  /* ------------------------------------------------------------ recovery of the whole wallet */

  /**
   * Each wallet's account on every network, for guardians: a guardian who is a Klyro wallet guards
   * the friend's Starknet account with their own Starknet account. Null for an address that is not
   * a Klyro wallet (it can only guard on Stellar).
   */
  async accounts(query: Reader) {
    const q = query(z.object({ wallets: z.string().max(2000) }))
    const list = [...new Set(q.wallets.split(',').map((x) => x.trim()).filter(Boolean))].slice(0, 20)
    const sn = starknetNet(this.ctx)
    const items = await Promise.all(
      list.map(async (w) => {
        const known = walletAddress.safeParse(w).success && (await this.ctx.db.query('select 1 from stellar_accounts where address = $1', [w])).rowCount! > 0
        return { wallet: w, klyro: known, starknet: known && sn ? (await walletAccount(this.ctx, sn, w)).address : null }
      }),
    )
    return { items }
  }

  /**
   * A new device asks to take over a wallet whose passkey is lost. It only records the new key so
   * guardians can see what they approve; nothing changes until enough guardians approve on-chain
   * and the timelock passes. Then anyone may finish it (execute).
   */
  async startRecovery(body: Reader) {
    const i = body(z.object({ wallet: walletAddress, publicKey: pubKey, credentialId: z.string().max(1024) }))
    if (!(await this.ctx.db.query('select 1 from stellar_accounts where address = $1', [i.wallet])).rowCount) throw notFound('No Klyro wallet at that address.')
    const waiting = JSON.stringify({ publicKey: i.publicKey, credentialId: i.credentialId, at: Date.now() })
    await this.ctx.redis.set(`rc:${i.wallet}`, waiting, 'EX', RECOVERY_TTL)
    // Also under its own key: anyone can ask to recover a wallet, and must not replace the device the guardians approved.
    await this.ctx.redis.set(waitingKey(i.wallet, i.publicKey), waiting, 'EX', RECOVERY_TTL)
    return this.recovery(i.wallet, i.publicKey)
  }

  /** Where a wallet's recovery stands, on every network: guardians, approvals, when it can finish. */
  async recovery(walletParam: string, device?: string) {
    const wallet = walletAddress.parse(walletParam)
    const st = stellarNet(this.ctx)
    if (!st) throw notFound('Not available.')
    // Asked about one device: that device's own request, whoever else asked since.
    const key = device && pubKey.safeParse(device).success ? waitingKey(wallet, device) : `rc:${wallet}`
    const raw = await this.ctx.redis.get(key)
    const pending = raw ? (JSON.parse(raw) as { publicKey: string; credentialId: string; at: number }) : null
    const s = await readStellar(st, wallet)
    const sn = starknetNet(this.ctx)
    const snAcct = sn ? await walletAccount(this.ctx, sn, wallet).catch(() => null) : null
    const k = snAcct && sn ? await readStarknet(sn, snAcct.address).catch(() => null) : null
    const part = (a: { recoveryConfig: { guardians: string[]; threshold: number; timelockSecs: number } | null; recovery: { newKey: string; approvals: string[]; executableAt: number } | null } | null) =>
      a && { guardians: a.recoveryConfig?.guardians ?? [], threshold: a.recoveryConfig?.threshold ?? 0, timelockSecs: a.recoveryConfig?.timelockSecs ?? 0, newKey: a.recovery?.newKey ?? null, approvals: a.recovery?.approvals ?? [], executableAt: a.recovery?.executableAt ?? 0 }
    return { wallet, starknet: snAcct?.address ?? null, pending: pending && { publicKey: pending.publicKey, at: pending.at }, networks: { stellar: part(s), starknet: k && k.exists ? part(k) : null } }
  }

  /**
   * Finishes a recovery on every network where it is ready (permissionless on-chain: the guardians'
   * approvals and the timelock are the authority), then records the new device so it can sign in.
   */
  async executeRecovery(walletParam: string) {
    const wallet = walletAddress.parse(walletParam)
    const ctx = this.ctx
    const now = Math.floor(Date.now() / 1000)
    const view = await this.recovery(wallet)
    const done: string[] = []
    const errors: Record<string, string> = {}
    const st = stellarNet(ctx)!
    const s = view.networks.stellar
    if (s?.executableAt && s.executableAt <= now) {
      try {
        await paymasterInvoke(st, wallet, 'execute_recovery', [])
        done.push('stellar')
      } catch (e) {
        errors.stellar = (e as Error).message.slice(0, 200)
      }
    }
    const sn = starknetNet(ctx)
    const k = view.networks.starknet
    if (sn && view.starknet && k?.executableAt && k.executableAt <= now) {
      try {
        await starknetSend(sn, [{ contractAddress: view.starknet, entrypoint: 'execute_recovery', calldata: [] }])
        done.push('starknet')
      } catch (e) {
        errors.starknet = (e as Error).message.slice(0, 200)
      }
    }
    // The device whose key is now on the account: never just the last one that asked.
    const taken = s?.newKey
    const latest = taken ? await ctx.redis.get(`rc:${wallet}`) : null
    const pendingRaw = taken ? ((await ctx.redis.get(waitingKey(wallet, taken))) ?? (latest && waitingKey(wallet, JSON.parse(latest).publicKey) === waitingKey(wallet, taken) ? latest : null)) : null
    if (done.includes('stellar') && pendingRaw) {
      const p = JSON.parse(pendingRaw) as { publicKey: string; credentialId: string }
      const key = Buffer.from(uncompressed(decodeB64(p.publicKey)))
      await ctx.db.query('update stellar_devices set removed_at = now() where address = $1 and removed_at is null', [wallet])
      await ctx.db.query(
        `insert into stellar_devices (address, public_key, credential_id, label) values ($1,$2,$3,'Recovered device')
         on conflict (address, public_key) do update set removed_at = null, credential_id = excluded.credential_id`,
        [wallet, key, p.credentialId],
      )
    }
    // A completed recovery, on any network, owes one small fee (once, however many networks finish it),
    // paid with the next payment approved on the phone: never in the way of getting the wallet back.
    if (done.length && (await ctx.redis.set(`rc:fee:${wallet}`, '1', 'EX', 30 * 86_400, 'NX')) === 'OK') await changeFeesOwed(ctx, wallet, toUnits(String(ctx.cfg.RECOVERY_FEE_USDC)))
    if (!done.length && !Object.keys(errors).length) throw bad('Not ready yet: it needs enough guardian approvals and the waiting time to pass.', 'not_ready')
    return { done, errors, ...(await this.recovery(wallet)) }
  }

  /* ------------------------------------------------------------ one balance across networks */

  /** Whether USDC can be moved between the wallet's accounts here. */
  moveInfo() {
    const why = moveOff(this.ctx)
    return { available: !why, reason: why }
  }

  /** A quote to have `amount` USDC arrive on `to`, and the transfer the wallet signs on the other network. */
  quoteMove(wallet: string, body: Reader) {
    const i = body(z.object({ to: z.enum(['stellar', 'starknet']), amount: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/) }))
    return quoteMove(this.ctx, wallet, i.to, i.amount)
  }

  depositMove(wallet: string, id: string, body: Reader) {
    const i = body(z.object({ txHash: z.string().regex(/^(0x)?[0-9a-fA-F]{1,64}$/) }))
    return depositMove(this.ctx, wallet, id, i.txHash)
  }

  getMove(wallet: string, id: string) {
    return getMove(this.ctx, wallet, id)
  }
}
