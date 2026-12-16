/**
 * Recovery coordination. The program enforces everything that matters (proof of possession of
 * the new signer, guardian signatures, threshold, timelock, epoch). The backend only collects
 * approvals, pays fees, executes when the chain allows it, and mirrors the result: it rotates
 * the registry, revokes every session, and alerts the owner. It cannot approve on a guardian's
 * behalf; the email guardian signs only after a fresh code bound to this request.
 *
 * Restart safety: every step is re-derived from on-chain state (the recovery PDA and the
 * account's signers and epoch), so a crash at any point is reconciled on the next tick.
 */
import { randomUUID } from 'node:crypto'
import { PublicKey } from '@solana/web3.js'
import { ed25519 } from '@noble/curves/ed25519.js'
import {
  approvalMessage,
  approveRecoveryIx,
  decodeRecoveryRequest,
  deriveRecovery,
  ed25519Ix,
  encodeInitRecoveryMessage,
  executeRecoveryIx,
  initiateRecoveryIx,
  secp256r1Ix,
  type OnchainRecovery,
} from '@klyro/sdk/protocol'
import type { Ctx } from '../../configuration/context'
import type { NetworkName } from '../../configuration/config'
import type { Chain } from '../../gateway/solana/solana'
import { toIx, withTimeout } from '../../gateway/solana/solana'
import { awaitConfirmation, buildAndSimulate, signAsPayer } from '../../gateway/solana/tx'
import { readOnchain } from '../accounts/registry'
import { verifyAssertion, type AssertionInput } from '../auth/webauthn'
import { b64, b64url, decodeB64, sha256 } from '../../utils/encoding'
import { ApiError, bad, notFound, unavailable } from '../../exception/errors'
import { tx } from '../../data/db'
import { audit } from '../../data/audit'
import { metrics } from '../../utils/metrics'
import { revokeByAccount } from '../auth/sessions'
import { cancelLink, enqueue } from '../notify/notify'
import { paymasterHealthy, reserveDaily, settleDaily, sponsorFor } from '../sponsor/sponsor'
import { issueCode, verifyCode } from '../email/otp'

export interface RecoveryRow {
  id: string
  account_id: string
  network: NetworkName
  recovery_pda: string
  new_public_key: string
  kind: 'webauthn' | 'browser'
  credential_id: string
  rp_id: string
  epoch: number
  status: 'pending' | 'executing' | 'executed' | 'cancelled' | 'stale'
  approvals: number
  threshold: number
  executable_at: Date | null
  initiate_signature: string | null
  execute_signature: string | null
  error: string | null
  created_at: Date
  address: string
}

const SELECT = `select r.*, a.address from recovery_requests r join accounts a on a.id = r.account_id`

export async function getRecovery(ctx: Ctx, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { rows } = await ctx.db.query<RecoveryRow>(`${SELECT} where r.id = $1`, [id])
  return rows[0] ?? null
}

async function readPda(chain: Chain, pda: string): Promise<OnchainRecovery | null> {
  const info = await withTimeout(chain.conn.getAccountInfo(new PublicKey(pda), 'confirmed'), 10_000, 'recovery account')
  if (!info || !info.owner.equals(new PublicKey(chain.net.programId))) return null
  return decodeRecoveryRequest(new Uint8Array(info.data))
}

/** Sends one paymaster-paid transaction and waits for confirmation. Recovery steps are idempotent on-chain. */
async function submit(ctx: Ctx, chain: Chain, ixs: ReturnType<typeof toIx>[], payerAllowance = 0n) {
  if (!chain.paymaster) throw unavailable('Relaying is not configured.', 'not_configured')
  if (!(await paymasterHealthy(ctx, chain.net.name))) throw unavailable('The paymaster cannot pay fees right now.', 'paymaster_unavailable')
  const res = await buildAndSimulate(chain, ixs, { maxFee: BigInt(ctx.cfg.SPONSOR_MAX_FEE_LAMPORTS), payerAllowance, maxPriorityMicroLamports: ctx.cfg.MAX_PRIORITY_MICROLAMPORTS })
  if (!res.ok) throw new ApiError(400, res.code === 'simulation_failed' ? 'simulation_failed' : 'invalid_request', res.error, res.logs ? { logs: res.logs } : {})
  const signed = await signAsPayer(chain, res.built.tx)
  await chain.conn.sendRawTransaction(signed.raw, { skipPreflight: true, maxRetries: 3 }).catch(() => {})
  const outcome = await awaitConfirmation(chain, signed.signature, res.built.lastValidBlockHeight)
  return { signature: signed.signature, outcome, fee: res.built.feeLamports }
}

export function approvalText(row: RecoveryRow, chain: Chain, rpIdHash: Uint8Array) {
  return approvalMessage({ chainId: chain.net.chainId, programId: chain.net.programId, smartAccount: row.address, newPublicKey: decodeB64(row.new_public_key), kind: row.kind, rpIdHash, epoch: row.epoch })
}

/** Public view. Exposes only what guardians need, all of which is on-chain anyway. */
export async function view(ctx: Ctx, row: RecoveryRow) {
  const chain = ctx.chains[row.network]!
  const onchain = await readOnchain(chain, row.address)
  const pda = row.status === 'pending' || row.status === 'executing' ? await readPda(chain, row.recovery_pda).catch(() => null) : null
  const msg = pda ? approvalText(row, chain, pda.rpIdHash) : null
  const { rows: approvals } = await ctx.db.query('select guardian, guardian_index, via, status, at from recovery_approvals where request_id = $1', [row.id])
  return {
    id: row.id,
    network: row.network,
    account: row.address,
    status: row.status,
    newSigner: { publicKey: row.new_public_key, kind: row.kind },
    epoch: row.epoch,
    approvals: row.approvals,
    threshold: row.threshold,
    timelockSecs: onchain?.recoveryTimelockSecs ?? null,
    executableAt: row.executable_at?.toISOString() ?? null,
    guardians: (onchain?.guardians ?? []).map((address, index) => ({ index, address, approved: pda ? !!(pda.approvals & (1 << index)) : approvals.some((a) => a.guardian === address && a.status === 'confirmed') })),
    approvalMessage: msg ? { text: new TextDecoder().decode(msg), base64: b64(msg) } : null,
    signatures: { initiate: row.initiate_signature, execute: row.execute_signature },
    error: row.error,
    createdAt: row.created_at.toISOString(),
  }
}

/** Re-derives a request's state from the chain. Safe to call at any time. */
export async function refresh(ctx: Ctx, row: RecoveryRow): Promise<RecoveryRow> {
  if (row.status !== 'pending' && row.status !== 'executing') return row
  const chain = ctx.chains[row.network]!
  const [pda, onchain] = await Promise.all([readPda(chain, row.recovery_pda), readOnchain(chain, row.address)])
  if (!onchain) return row
  if (pda && pda.epoch === row.epoch && pda.epoch === onchain.recoveryEpoch) {
    const approvals = [...Array(8).keys()].filter((i) => pda.approvals & (1 << i)).length
    const executableAt = pda.thresholdMetAt > 0n ? new Date(Number(pda.executableAt) * 1000) : null
    await ctx.db.query('update recovery_requests set approvals = $2, executable_at = $3, threshold = $4, updated_at = now() where id = $1', [row.id, approvals, executableAt, onchain.recoveryThreshold])
    return (await getRecovery(ctx, row.id))!
  }
  const rotated = onchain.signers.length === 1 && b64url(onchain.signers[0].publicKey) === row.new_public_key
  if (rotated) {
    await finalizeRotation(ctx, row)
  } else {
    const status = !pda && onchain.recoveryEpoch === row.epoch ? 'cancelled' : 'stale'
    const won = await ctx.db.query(`update recovery_requests set status = $2, updated_at = now() where id = $1 and status in ('pending','executing') returning id`, [row.id, status])
    if (won.rowCount && status === 'cancelled') await enqueue(ctx.db, { accountId: Number(row.account_id), kind: 'recovery_cancelled', dedupeKey: `recovery_cancelled:${row.id}`, data: { requestId: row.id, account: row.address } })
  }
  return (await getRecovery(ctx, row.id))!
}

/** Mirrors an executed rotation: old signers removed, new signer recorded, every session revoked. */
async function finalizeRotation(ctx: Ctx, row: RecoveryRow) {
  const accountId = Number(row.account_id)
  const done = await tx(ctx.db, async (c) => {
    const won = await c.query(`update recovery_requests set status = 'executed', updated_at = now() where id = $1 and status in ('pending','executing') returning id`, [row.id])
    if (!won.rowCount) return false
    await c.query(`update signers set removed_at = now() where account_id = $1 and removed_at is null and public_key <> $2`, [accountId, row.new_public_key])
    await c.query(
      `insert into signers (account_id, network, credential_id, public_key, kind, rp_id) values ($1,$2,$3,$4,$5,$6)
       on conflict (account_id, public_key) do update set removed_at = null, credential_id = excluded.credential_id, kind = excluded.kind, rp_id = excluded.rp_id`,
      [accountId, row.network, row.credential_id, row.new_public_key, row.kind, row.rp_id],
    )
    await c.query(`update recovery_requests set status = 'stale', updated_at = now() where account_id = $1 and id <> $2 and status in ('pending','executing')`, [accountId, row.id])
    await c.query(`update sessions_auth set revoked_at = now(), revoke_reason = 'recovery' where account_id = $1 and revoked_at is null`, [accountId])
    await enqueue(c, { accountId, kind: 'recovery_completed', dedupeKey: `recovery_completed:${row.id}`, data: { requestId: row.id, account: row.address } })
    return true
  })
  if (done) {
    await revokeByAccount(ctx.db, accountId, 'recovery')
    await audit(ctx.db, { actor: 'recovery', action: 'recovery.executed', target: row.id, network: row.network, detail: { account: row.address } })
    metrics.inc('recoveries_total', { outcome: 'executed' })
  }
}

export async function openRecovery(ctx: Ctx, network: NetworkName, input: { account: string; newSigner: { publicKey: string; kind: 'webauthn' | 'browser'; credentialId: string }; expiresAt: number; assertion: AssertionInput }, ipHash: string) {
  const chain = ctx.chains[network]!
  const { rows: acct } = await ctx.db.query('select id, address from accounts where network = $1 and address = $2', [network, input.account])
  if (!acct[0]) throw notFound('No Klyro account with that address on this network.')
  const onchain = await readOnchain(chain, input.account)
  if (!onchain) throw notFound('The account does not exist on-chain.')
  if (!onchain.guardians.length || !onchain.recoveryThreshold) throw bad('This account has no guardians, so it cannot be recovered.', 'no_guardians')
  const newPublicKey = decodeB64(input.newSigner.publicKey)
  if (onchain.signers.some((s) => b64url(s.publicKey) === b64url(newPublicKey))) throw bad('That key is already a signer of the account.')
  const env = { chainId: chain.net.chainId, programId: chain.net.programId, smartAccount: input.account, newPublicKey, kind: input.newSigner.kind, epoch: onchain.recoveryEpoch, expiresAt: BigInt(input.expiresAt) }
  const v = verifyAssertion(input.assertion, { publicKey: newPublicKey, challenge: sha256(encodeInitRecoveryMessage(env)), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0, onchainShape: true })
  if (!v.ok) throw new ApiError(401, 'signature_mismatch', `The new passkey's signature did not verify (${v.reason}).`)
  if (input.expiresAt < Math.floor(Date.now() / 1000) + 5) throw bad('The signed request has expired.', 'action_expired')
  const pda = deriveRecovery(input.account, newPublicKey, chain.net.programId)
  const live = (await ctx.db.query<RecoveryRow>(`${SELECT} where r.network = $1 and r.recovery_pda = $2 and r.status in ('pending','executing')`, [network, pda])).rows[0]
  if (live) return { replay: true, row: live }

  let signature: string | null = null
  if (!(await readPda(chain, pda))) {
    const sponsor = await sponsorFor(ctx, undefined)
    const budget = BigInt(ctx.cfg.SPONSOR_MAX_FEE_LAMPORTS) + BigInt(ctx.cfg.MAX_CREATE_RENT_LAMPORTS)
    const day = sponsor ? await tx(ctx.db, (c) => reserveDaily(c, sponsor, budget)) : false
    if (!day) throw new ApiError(429, 'sponsor_cap_reached', 'The daily budget for sponsored recovery requests is used up.')
    const ixs = [secp256r1Ix(newPublicKey, v.compactSignature, input.assertion.authenticatorData, input.assertion.clientDataJSON), initiateRecoveryIx(env, input.assertion, chain.paymaster!.publicKey.toBase58())].map(toIx)
    let settled = false
    try {
      const r = await submit(ctx, chain, ixs, BigInt(ctx.cfg.MAX_CREATE_RENT_LAMPORTS))
      signature = r.signature
      const t = r.outcome === 'confirmed' ? await chain.conn.getTransaction(r.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }) : null
      settled = true
      await settleDaily(ctx.db, sponsor!.id, day, budget, t?.meta ? BigInt(t.meta.fee) : 0n)
      if (r.outcome === 'unknown') throw new ApiError(504, 'provider_timeout', 'The recovery request was sent but not yet confirmed. Retry the same request.')
    } catch (e) {
      // Nothing was sent (a refused simulation, say): give the day's budget back, or failed requests would use it all up.
      if (!settled && !(await readPda(chain, pda).catch(() => null))) await settleDaily(ctx.db, sponsor!.id, day, budget, 0n).catch(() => {})
      if (!(await readPda(chain, pda))) throw e
    }
  }
  const pdaState = await readPda(chain, pda)
  if (!pdaState) throw new ApiError(502, 'provider_error', 'The recovery request did not appear on-chain.')
  const id = randomUUID()
  try {
    await ctx.db.query(
      `insert into recovery_requests (id, account_id, network, recovery_pda, new_public_key, kind, credential_id, rp_id, epoch, status, threshold, initiate_signature)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11)`,
      [id, acct[0].id, network, pda, b64url(newPublicKey), input.newSigner.kind, input.newSigner.credentialId, ctx.cfg.WEBAUTHN_RP_ID, pdaState.epoch, onchain.recoveryThreshold, signature],
    )
  } catch (e) {
    if ((e as { code?: string }).code !== '23505') throw e
    const again = (await ctx.db.query<RecoveryRow>(`${SELECT} where r.network = $1 and r.recovery_pda = $2 and r.status in ('pending','executing')`, [network, pda])).rows[0]
    return { replay: true, row: again }
  }
  const url = await cancelLink(ctx.db, ctx.cfg.APP_URL, id, new Date(Date.now() + 30 * 86_400_000))
  await enqueue(ctx.db, { accountId: Number(acct[0].id), kind: 'recovery_started', dedupeKey: `recovery_started:${id}`, data: { requestId: id, account: input.account, cancelUrl: url, timelockHours: Math.round(onchain.recoveryTimelockSecs / 360) / 10 } })
  await audit(ctx.db, { actor: 'anonymous', action: 'recovery.opened', target: id, network, detail: { account: input.account }, ipHash })
  metrics.inc('recoveries_total', { outcome: 'opened' })
  return { replay: false, row: (await getRecovery(ctx, id))! }
}

/** Records a guardian approval. The signature is checked here and again by the program. */
export async function approve(ctx: Ctx, row: RecoveryRow, guardian: string, signature: Uint8Array, via: 'wallet' | 'email') {
  if (row.status !== 'pending') throw new ApiError(409, 'invalid_request', `This recovery is ${row.status}.`)
  const chain = ctx.chains[row.network]!
  const [onchain, pda] = await Promise.all([readOnchain(chain, row.address), readPda(chain, row.recovery_pda)])
  if (!onchain || !pda || pda.epoch !== onchain.recoveryEpoch) {
    await refresh(ctx, row)
    throw new ApiError(409, 'invalid_request', 'This recovery request is no longer open.')
  }
  const index = onchain.guardians.indexOf(guardian)
  if (index < 0) throw new ApiError(403, 'not_a_guardian', 'That address is not a guardian of this account.')
  const msg = approvalText(row, chain, pda.rpIdHash)
  let ok = false
  try {
    ok = signature.length === 64 && ed25519.verify(signature, msg, new PublicKey(guardian).toBytes())
  } catch {
    ok = false
  }
  if (!ok) throw new ApiError(400, 'signature_mismatch', 'The guardian signature does not match this recovery request.')
  if (pda.approvals & (1 << index)) return refresh(ctx, row)
  const ins = await ctx.db.query(
    `insert into recovery_approvals (request_id, guardian, guardian_index, signature, via, status) values ($1,$2,$3,$4,$5,'pending') on conflict (request_id, guardian) do nothing returning guardian`,
    [row.id, guardian, index, b64url(signature), via],
  )
  if (!ins.rowCount) {
    const prev = (await ctx.db.query(`select status, at < now() - interval '60 seconds' as old from recovery_approvals where request_id = $1 and guardian = $2`, [row.id, guardian])).rows[0]
    // A concurrent duplicate needs no second submission; a stuck one (crash mid-submit) is retried.
    // Resubmitting is safe: the program rejects a duplicate approval.
    if (prev?.status === 'confirmed' || (prev?.status === 'pending' && !prev.old)) return refresh(ctx, row)
    await ctx.db.query(`update recovery_approvals set status = 'pending', signature = $3 where request_id = $1 and guardian = $2`, [row.id, guardian, b64url(signature)])
  }
  try {
    const r = await submit(ctx, chain, [ed25519Ix(new PublicKey(guardian).toBytes(), signature, msg), approveRecoveryIx(chain.net.programId, row.address, decodeB64(row.new_public_key), index)].map(toIx))
    await ctx.db.query(`update recovery_approvals set status = $3, tx_signature = $4 where request_id = $1 and guardian = $2`, [row.id, guardian, r.outcome === 'confirmed' ? 'confirmed' : 'pending', r.signature])
  } catch (e) {
    await ctx.db.query(`update recovery_approvals set status = 'failed' where request_id = $1 and guardian = $2`, [row.id, guardian])
    throw e
  }
  const fresh = await refresh(ctx, row)
  await enqueue(ctx.db, { accountId: Number(row.account_id), kind: 'recovery_approved', dedupeKey: `recovery_approved:${row.id}:${guardian}`, data: { requestId: row.id, account: row.address, guardian, approvals: fresh.approvals, threshold: fresh.threshold } })
  await audit(ctx.db, { actor: `guardian:${guardian}`, action: 'recovery.approved', target: row.id, network: row.network, detail: { via } })
  return fresh
}

/** Email guardian, step 1: sends a code bound to this request to the account's verified address. */
export async function emailGuardianStart(ctx: Ctx, row: RecoveryRow) {
  if (row.status !== 'pending') return
  const e = (await ctx.db.query('select address, verified_at, guardian_pubkey from emails where account_id = $1', [row.account_id])).rows[0]
  if (!e?.verified_at || !e.guardian_pubkey) return // no enumeration: the caller always sees the same answer
  const onchain = await readOnchain(ctx.chains[row.network]!, row.address)
  if (!onchain?.guardians.includes(e.guardian_pubkey)) return
  await issueCode(ctx, { accountId: Number(row.account_id), address: e.address, purpose: 'recovery_approval', recoveryId: row.id })
}

/** Email guardian, step 2: a fresh code for THIS request unlocks one approval signature. */
export async function emailGuardianApprove(ctx: Ctx, row: RecoveryRow, code: string) {
  if (!ctx.guardians) throw unavailable('The email guardian is not configured.', 'not_configured')
  await verifyCode(ctx, { accountId: Number(row.account_id), purpose: 'recovery_approval', recoveryId: row.id, code })
  const e = (await ctx.db.query('select guardian_key_ref, guardian_pubkey from emails where account_id = $1', [row.account_id])).rows[0]
  if (!e?.guardian_key_ref) throw bad('This account has no email guardian.')
  const chain = ctx.chains[row.network]!
  const pda = await readPda(chain, row.recovery_pda)
  if (!pda) throw new ApiError(409, 'invalid_request', 'This recovery request is no longer open.')
  const signer = await ctx.guardians.signer(e.guardian_key_ref)
  const sig = await signer.sign(approvalText(row, chain, pda.rpIdHash))
  return approve(ctx, row, e.guardian_pubkey, sig, 'email')
}

/** Worker: refresh open requests and execute those the chain now allows. Never forces anything. */
export async function recoveryTick(ctx: Ctx) {
  const { rows } = await ctx.db.query<RecoveryRow>(`${SELECT} where r.status in ('pending','executing') order by r.created_at limit 50`)
  for (const r0 of rows) {
    try {
      const r = await refresh(ctx, r0)
      if (r.status !== 'pending' && r.status !== 'executing') continue
      if (r.approvals < r.threshold || !r.executable_at || r.executable_at.getTime() > Date.now()) continue
      const claimed = await ctx.db.query(`update recovery_requests set status = 'executing', updated_at = now() where id = $1 and status = 'pending' returning id`, [r.id])
      if (!claimed.rowCount && r.status !== 'executing') continue
      const chain = ctx.chains[r.network]!
      const pda = await readPda(chain, r.recovery_pda)
      if (!pda) {
        await refresh(ctx, (await getRecovery(ctx, r.id))!)
        continue
      }
      try {
        const res = await submit(ctx, chain, [toIx(executeRecoveryIx(chain.net.programId, r.address, decodeB64(r.new_public_key), pda.rentPayer))])
        await ctx.db.query('update recovery_requests set execute_signature = $2, error = null where id = $1', [r.id, res.signature])
      } catch (e) {
        await ctx.db.query(`update recovery_requests set status = 'pending', error = $2 where id = $1 and status = 'executing'`, [r.id, (e as Error).message.slice(0, 300)])
      }
      await refresh(ctx, (await getRecovery(ctx, r.id))!)
    } catch (e) {
      ctx.log.warn({ recovery: r0.id, err: (e as Error).message }, 'recovery tick failed; will retry')
    }
  }
  return rows.length
}
