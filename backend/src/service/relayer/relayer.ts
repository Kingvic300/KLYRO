/**
 * Relayer. Turns a passkey-signed Klyro action into a sponsored Solana transaction.
 *
 * The client sends a structured action plus its WebAuthn assertion, never a transaction.
 * The relayer rebuilds the exact signed message from the action and the account's on-chain
 * state, verifies the assertion, and constructs the only transaction shape the program
 * accepts: [compute budget, secp256r1 verify, one Klyro instruction]. There is no path that
 * signs an arbitrary client-supplied transaction with the paymaster.
 *
 * Internal status → API status:
 *   received | reserved | signed → queued
 *   submitted                    → submitted
 *   unknown                      → submitted (uncertain: true)  — never reported as failed
 *   confirmed                    → confirmed  (cluster "confirmed" commitment)
 *   failed | expired             → failed
 */
import { randomUUID } from 'node:crypto'
import { PublicKey } from '@solana/web3.js'
import { z } from 'zod'
import { actionIx, associatedTokenAddress, decodeRecoveryRequest, decodeSession, deriveRecovery, deriveSession, MAX_SESSION_SECS, encodeActionMessage, MAX_VAULT_FEE, secp256r1Ix, type Action, type Envelope, type OnchainAccount } from '@klyro/sdk/protocol'
import { enqueue } from '../notify/notify'
import { metrics } from '../../utils/metrics'
import type { Ctx, SessionInfo } from '../../configuration/context'
import type { Chain } from '../../gateway/solana/solana'
import { toIx, withTimeout } from '../../gateway/solana/solana'
import { buildAndSimulate, signAsPayer } from '../../gateway/solana/tx'
import { assertionSchema, u64String } from '../../dtos/common.dto'
import { b64, b64url, decodeB64, isAddress, jsonSafe, sha256 } from '../../utils/encoding'
import { ApiError, bad, notFound, unauthorized, unavailable } from '../../exception/errors'
import { tx } from '../../data/db'
import { readOnchain, syncSigners } from '../accounts/registry'
import { verifyAssertion, type AssertionInput } from '../auth/webauthn'
import { toAssertion } from '../auth.service'
import { paymasterHealthy, reserve, settle, sponsorFor } from '../sponsor/sponsor'
import { audit } from '../../data/audit'
import { klyroIxIndex, recordRelayActivity } from '../activity/activity'
import { revokeByCredential } from '../auth/sessions'

/** Landed-but-failed transactions allowed per account per day before relaying pauses. */
export const FAILED_LANDED_PER_DAY = 5
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'])
const addr = z.string().refine(isAddress, 'must be a base58 address')
const key33 = z.string().refine((s) => {
  try {
    const b = decodeB64(s)
    return b.length === 33 && (b[0] === 2 || b[0] === 3)
  } catch {
    return false
  }
}, 'must be a 33-byte compressed P-256 key')
const policy = z.object({ solPerTx: u64String, solDaily: u64String, tokenMint: addr, tokenPerTx: u64String, tokenDaily: u64String })

export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('transfer_sol'), recipient: addr, lamports: u64String }),
  z.object({
    type: z.literal('transfer_token'),
    recipient: addr,
    mint: addr,
    amount: u64String,
    decimals: z.number().int().min(0).max(18),
    tokenProgram: addr.default('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
    destinationTokenAccount: addr.optional(),
  }),
  z.object({ type: z.literal('add_signer'), publicKey: key33, kind: z.enum(['webauthn', 'browser']), credentialId: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/), rpId: z.string().max(253).optional() }),
  z.object({ type: z.literal('remove_signer'), publicKey: key33 }),
  z.object({ type: z.literal('set_policy'), policy }),
  z.object({ type: z.literal('set_recovery'), guardians: z.array(addr).max(7), threshold: z.number().int().min(0).max(7), timelockSecs: z.number().int().min(1).max(30 * 86_400) }),
  z.object({ type: z.literal('cancel_recovery'), newPublicKey: key33, epoch: z.number().int().min(0).max(0xffff_ffff) }),
  z.object({ type: z.literal('create_session'), sessionKey: addr, expiresAt: u64String, solLimit: u64String, tokenLimit: u64String, recipient: addr.nullish() }),
  z.object({ type: z.literal('revoke_session'), sessionKey: addr }),
  z.object({ type: z.literal('set_fee_mode'), mode: z.enum(['auto', 'sponsored', 'vault']) }),
])
/** Rent the paymaster pays for a session account: 8-byte discriminator + Session::INIT_SPACE (182). */
export const SESSION_SPACE = 190
async function payerAllowance(chain: Chain, type: string) {
  return type === 'create_session' ? BigInt(await withTimeout(chain.conn.getMinimumBalanceForRentExemption(SESSION_SPACE, 'confirmed'), 10_000, 'rent')) : 0n
}
const MANAGEMENT = new Set(['add_signer', 'remove_signer', 'set_policy', 'set_recovery'])

export const relaySchema = z.object({
  idempotencyKey: z.string().min(8).max(128).regex(/^[A-Za-z0-9_.:-]+$/),
  nonce: u64String,
  expiresAt: z.number().int().positive(),
  vaultFee: u64String.default(0n),
  action: actionSchema,
  assertion: assertionSchema,
})
export type RelayInput = z.infer<typeof relaySchema>

/** Everything needed to rebuild the transaction for a retry (all of it public once submitted). */
interface Stored {
  action: Record<string, unknown>
  expiresAt: number
  vaultFee: string
  signerIndex: number
  signer: string
  proof: { authenticatorData: string; clientDataJSON: string; signature: string }
  destinationTokenAccount?: string
  newSigner?: { credentialId: string; kind: string; rpId: string }
  recoveryRentPayer?: string
  sessionRentPayer?: string
  previousPolicy?: Record<string, string>
}

export function toAction(a: RelayInput['action'], rpId: string): Action {
  switch (a.type) {
    case 'transfer_sol':
      return a
    case 'transfer_token':
      return { type: a.type, recipient: a.recipient, mint: a.mint, amount: a.amount, decimals: a.decimals, tokenProgram: a.tokenProgram }
    case 'add_signer':
      return { type: a.type, publicKey: decodeB64(a.publicKey), kind: a.kind, rpIdHash: sha256(a.rpId ?? rpId) }
    case 'remove_signer':
      return { type: a.type, publicKey: decodeB64(a.publicKey) }
    case 'set_policy':
      return a
    case 'set_recovery':
      return a
    case 'cancel_recovery':
      return { type: a.type, newPublicKey: decodeB64(a.newPublicKey), epoch: a.epoch }
    case 'create_session':
      return { type: a.type, sessionKey: a.sessionKey, expiresAt: a.expiresAt, solLimit: a.solLimit, tokenLimit: a.tokenLimit, recipient: a.recipient ?? undefined }
    case 'revoke_session':
      return a
    case 'set_fee_mode':
      return a
  }
}

const requestHash = (i: RelayInput) => Buffer.from(sha256(JSON.stringify(jsonSafe([i.nonce, i.expiresAt, i.vaultFee, i.action, i.assertion]))))

export interface JobRow {
  id: string
  account_id: string
  network: 'devnet' | 'mainnet'
  sponsor_id: string | null
  idempotency_key: string
  request_hash: Buffer
  action_type: string
  action: Stored
  nonce: string
  credential_id: string
  status: string
  fee_mode: 'sponsored' | 'vault'
  reserved_lamports: string
  sponsor_day: string | null
  fee_lamports: string | null
  signature: string | null
  slot: string | null
  error: string | null
  error_code: string | null
  attempts: number
  reconciled: boolean
  created_at: Date
  confirmed_at: Date | null
}

const PUBLIC: Record<string, string> = { received: 'queued', reserved: 'queued', signed: 'queued', submitted: 'submitted', unknown: 'submitted', confirmed: 'confirmed', failed: 'failed', expired: 'failed' }

export function publicJob(j: JobRow) {
  return {
    id: j.id,
    status: PUBLIC[j.status],
    internalStatus: j.status,
    uncertain: j.status === 'unknown' || undefined,
    actionType: j.action_type,
    nonce: j.nonce,
    signature: j.signature,
    slot: j.slot,
    feeMode: j.fee_mode,
    feeLamports: j.fee_lamports ?? (j.reserved_lamports !== '0' ? j.reserved_lamports : null),
    feeFinal: j.reconciled,
    error: j.error,
    errorCode: j.error_code,
    attempts: j.attempts,
    createdAt: j.created_at.toISOString(),
    confirmedAt: j.confirmed_at?.toISOString() ?? null,
  }
}

async function jobBy(ctx: Ctx, where: string, args: unknown[]) {
  const { rows } = await ctx.db.query<JobRow>(`select * from relay_jobs where ${where}`, args)
  return rows[0] ?? null
}
export const getJob = (ctx: Ctx, accountId: number, id: string) =>
  /^[0-9a-f-]{36}$/i.test(id) ? jobBy(ctx, 'id = $1 and account_id = $2', [id, accountId]) : Promise.resolve(null)

function idempotent(existing: JobRow, hash: Buffer) {
  if (!existing.request_hash.equals(hash)) throw new ApiError(409, 'idempotency_conflict', 'This idempotencyKey was already used with a different request.')
  return { replay: true, job: existing }
}

async function setJob(ctx: Ctx | { db: import('../../data/db').Tx }, id: string, f: Record<string, unknown>) {
  const keys = Object.keys(f)
  await ctx.db.query(`update relay_jobs set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1`, [id, ...keys.map((k) => f[k])])
}

/** Readable early refusals mirroring the program's policy. The program enforces them regardless. */
function mirrorPolicy(o: OnchainAccount, a: Action, signerKind: string, nowSec: number) {
  if (a.type !== 'transfer_sol' && a.type !== 'transfer_token') return
  const today = BigInt(Math.floor(nowSec / 86_400))
  const fresh = o.spendDay !== today
  if (a.type === 'transfer_sol') {
    if (a.lamports > o.policy.solPerTx) throw bad('Above your per-transfer SOL limit.', 'invalid_request')
    if ((fresh ? 0n : o.solSpent) + a.lamports > o.policy.solDaily) throw bad('Would pass your daily SOL limit.', 'invalid_request')
  } else {
    if (a.mint !== o.policy.tokenMint) throw bad('This token is not enabled by your account policy.', 'invalid_request')
    let perTx = o.policy.tokenPerTx
    let daily = o.policy.tokenDaily
    if (signerKind === 'browser') {
      const unit = 10n ** BigInt(a.decimals)
      perTx = perTx < 100n * unit ? perTx : 100n * unit
      daily = daily < 200n * unit ? daily : 200n * unit
    }
    if (a.amount > perTx) throw bad('Above your per-transfer limit.', 'invalid_request')
    if ((fresh ? 0n : o.tokenSpent) + a.amount > daily) throw bad('Would pass your daily limit.', 'invalid_request')
  }
}

async function checkToken(chain: Chain, a: Extract<Action, { type: 'transfer_token' }>, destination: string) {
  if (!TOKEN_PROGRAMS.has(a.tokenProgram)) throw bad('Unsupported token program.')
  const [mint, dest] = await withTimeout(chain.conn.getMultipleAccountsInfo([new PublicKey(a.mint), new PublicKey(destination)], 'confirmed'), 10_000, 'token accounts')
  if (!mint || mint.owner.toBase58() !== a.tokenProgram || mint.data.length < 45) throw bad('That mint does not exist under this token program.')
  if (mint.data[44] !== a.decimals) throw bad(`The mint has ${mint.data[44]} decimals, not ${a.decimals}.`)
  if (!dest || dest.owner.toBase58() !== a.tokenProgram || dest.data.length < 72) throw bad('The recipient has no token account for this mint. It must exist before a sponsored transfer.', 'invalid_request')
  if (new PublicKey(dest.data.subarray(0, 32)).toBase58() !== a.mint || new PublicKey(dest.data.subarray(32, 64)).toBase58() !== a.recipient) throw bad('The destination token account does not belong to the recipient for this mint.', 'invalid_address')
}

function rebuild(chain: Chain, j: JobRow, rpId: string) {
  const s = j.action
  const parsed = actionSchema.parse(jsonSafe(s.action))
  const action = toAction(parsed, rpId)
  const env: Envelope = {
    chainId: chain.net.chainId,
    programId: chain.net.programId,
    smartAccount: '',
    signer: decodeB64(s.signer),
    nonce: BigInt(j.nonce),
    expiresAt: BigInt(s.expiresAt),
    vaultFee: BigInt(s.vaultFee),
    action,
  }
  return { env, proof: { authenticatorData: decodeB64(s.proof.authenticatorData), clientDataJSON: decodeB64(s.proof.clientDataJSON) }, sig: decodeB64(s.proof.signature) }
}

function instructions(chain: Chain, env: Envelope, signerIndex: number, proof: { authenticatorData: Uint8Array; clientDataJSON: Uint8Array }, sig: Uint8Array, destination?: string, recoveryRentPayer?: string, sessionRentPayer?: string) {
  return [
    secp256r1Ix(env.signer, sig, proof.authenticatorData, proof.clientDataJSON),
    actionIx(env, signerIndex, proof, chain.paymaster!.publicKey.toBase58(), { destinationTokenAccount: destination, recoveryRentPayer, sessionRentPayer }),
  ].map(toIx)
}

/** Signs, persists the signed bytes, then sends. Persisting first means a crash can never lose a transaction that might land. */
export async function signPersistSend(ctx: Ctx, chain: Chain, jobId: string, attempt: number, built: import('../../gateway/solana/tx').Built) {
  const signed = await signAsPayer(chain, built.tx)
  await tx(ctx.db, async (c) => {
    await c.query(
      `insert into relay_attempts (job_id, attempt, signature, tx_base64, blockhash, last_valid_block_height, status) values ($1,$2,$3,$4,$5,$6,'signed')`,
      [jobId, attempt, signed.signature, b64(signed.raw), built.blockhash, built.lastValidBlockHeight],
    )
    // Never resurrect a job the worker already released: nothing is sent in that case.
    const live = await c.query(
      `update relay_jobs set status = 'signed', signature = $2, attempts = $3, updated_at = now() where id = $1 and status in ('received','reserved','signed','submitted') returning id`,
      [jobId, signed.signature, attempt],
    )
    if (!live.rowCount) throw new ApiError(409, 'idempotency_conflict', 'This relay job was closed before it could be sent. Submit again.')
  })
  try {
    await withTimeout(chain.conn.sendRawTransaction(signed.raw, { skipPreflight: true, maxRetries: 0 }), 5_000, 'send')
    await ctx.db.query(`update relay_attempts set status = 'sent', sent_at = now() where signature = $1 and status = 'signed'`, [signed.signature])
    await ctx.db.query(`update relay_jobs set status = 'submitted', updated_at = now() where id = $1 and status = 'signed'`, [jobId])
  } catch (e) {
    // Outcome unknown: the worker re-broadcasts the same bytes or proves it can no longer land.
    ctx.log.warn({ job: jobId, err: (e as Error).message }, 'send failed; worker will reconcile')
  }
  return signed.signature
}

export async function relay(ctx: Ctx, s: SessionInfo, input: RelayInput, appKey: string | { sponsorId: number } | undefined, ipHash: string) {
  const chain = ctx.chains[s.network]!
  if (!chain.paymaster) throw unavailable('Relaying is not configured on this network.', 'not_configured')
  const hash = requestHash(input)
  const prior = await jobBy(ctx, 'account_id = $1 and idempotency_key = $2', [s.accountId, input.idempotencyKey])
  if (prior) return idempotent(prior, hash)

  const onchain = await readOnchain(chain, s.address)
  if (!onchain) throw unauthorized('This account does not exist on-chain.')
  const live = await syncSigners(ctx, s.network, s.accountId, onchain)
  const a: AssertionInput = toAssertion(input.assertion)
  const { rows: cands } = await ctx.db.query<{ id: number; public_key: string; kind: string; sign_count: string; rp_id: string }>(
    `select id, public_key, kind, sign_count, rp_id from signers where account_id = $1 and credential_id = $2 and removed_at is null`,
    [s.accountId, a.credentialId],
  )
  const action = toAction(input.action, ctx.cfg.WEBAUTHN_RP_ID)
  if (input.vaultFee > MAX_VAULT_FEE) throw bad(`vaultFee is above the program maximum of ${MAX_VAULT_FEE} lamports.`)

  let chosen: { index: number; env: Envelope; compact: Uint8Array; signerId: number; kind: string; signCount: number } | null = null
  let reason = 'unknown_signer'
  for (const cnd of cands) {
    if (!live.has(cnd.public_key)) continue
    const index = onchain.signers.findIndex((x) => b64url(x.publicKey) === cnd.public_key)
    if (index < 0) continue
    const env: Envelope = { chainId: chain.net.chainId, programId: chain.net.programId, smartAccount: s.address, signer: onchain.signers[index].publicKey, nonce: input.nonce, expiresAt: BigInt(input.expiresAt), vaultFee: input.vaultFee, action }
    const v = verifyAssertion(a, { publicKey: env.signer, challenge: sha256(encodeActionMessage(env)), origins: ctx.cfg.webauthnOrigins, rpId: cnd.rp_id, storedSignCount: Number(cnd.sign_count), onchainShape: true })
    if (v.ok) {
      chosen = { index, env, compact: v.compactSignature, signerId: cnd.id, kind: cnd.kind, signCount: v.signCount }
      break
    }
    reason = v.reason
  }
  if (!chosen) {
    await audit(ctx.db, { actor: `account:${s.accountId}`, action: 'relay.signature_rejected', network: s.network, detail: { reason }, ipHash })
    throw new ApiError(400, 'signature_mismatch', `The passkey signature does not cover this action (${reason}).`)
  }
  if (input.nonce !== onchain.nonce) throw new ApiError(409, 'nonce_mismatch', `This action was signed for nonce ${input.nonce}, but the account is at nonce ${onchain.nonce}. Sign it again.`, { expectedNonce: onchain.nonce.toString() })
  const nowSec = Math.floor(Date.now() / 1000)
  if (input.expiresAt < nowSec + 5) throw bad('The signed action has expired. Sign it again.', 'action_expired')
  if (MANAGEMENT.has(action.type) && chosen.kind !== 'webauthn') throw new ApiError(403, 'restricted_signer', 'A browser-key signer cannot change signers, limits or guardians. Use a passkey signer, or recover the account through guardians.')
  mirrorPolicy(onchain, action, chosen.kind, nowSec)
  let recoveryRentPayer: string | undefined
  if (action.type === 'cancel_recovery') {
    const pda = deriveRecovery(s.address, action.newPublicKey, chain.net.programId)
    const info = await withTimeout(chain.conn.getAccountInfo(new PublicKey(pda), 'confirmed'), 10_000, 'recovery account')
    if (!info) throw notFound('There is no pending recovery for that signer.')
    const rec = decodeRecoveryRequest(new Uint8Array(info.data))
    if (rec.epoch !== action.epoch) throw bad('The epoch does not match the pending recovery request.')
    recoveryRentPayer = rec.rentPayer
  }
  let sessionRentPayer: string | undefined
  if (action.type === 'revoke_session') {
    const info = await withTimeout(chain.conn.getAccountInfo(new PublicKey(deriveSession(s.address, action.sessionKey, chain.net.programId)), 'confirmed'), 10_000, 'session account')
    if (!info) throw notFound('There is no active session for that key.')
    sessionRentPayer = decodeSession(new Uint8Array(info.data)).rentPayer
  }
  if (action.type === 'create_session') {
    const secs = action.expiresAt - BigInt(nowSec)
    if (secs <= 0n || secs > BigInt(MAX_SESSION_SECS)) throw bad('A session must expire in the future and within 30 days.')
    if (action.solLimit === 0n && action.tokenLimit === 0n) throw bad('A session needs a SOL or token limit above zero.')
  }
  let destination: string | undefined
  if (action.type === 'transfer_token') {
    destination = input.action.type === 'transfer_token' ? (input.action.destinationTokenAccount ?? associatedTokenAddress(action.recipient, action.mint, action.tokenProgram)) : undefined
    await checkToken(chain, action, destination!)
  }
  if ((action.type === 'transfer_sol' || action.type === 'transfer_token') && (action.recipient === s.address || action.recipient === s.vault)) throw bad('The recipient is this account.', 'invalid_address')
  await ctx.db.query('update signers set sign_count = $2 where id = $1 and sign_count < $2', [chosen.signerId, chosen.signCount])

  // Transactions that land and then fail still cost the paymaster their fee (in either fee mode,
  // since the vault only reimburses on success). Stop relaying for an account that keeps doing it.
  const { rows: burnt } = await ctx.db.query(
    `select count(*)::int as n from relay_jobs where account_id = $1 and error_code = 'transaction_failed' and created_at > now() - interval '1 day'`,
    [s.accountId],
  )
  if (burnt[0].n >= FAILED_LANDED_PER_DAY) throw new ApiError(429, 'sponsor_cap_reached', 'Too many of this account\'s transactions failed on-chain today. Relaying is paused until tomorrow.', { cap: 'failed_transactions' })

  const feeMode = input.vaultFee > 0n ? 'vault' : 'sponsored'
  // Mirrors the program's fee-mode rule; safety actions are exempt there too.
  if (!['cancel_recovery', 'revoke_session', 'set_fee_mode'].includes(action.type)) {
    if (onchain.feeMode === 'sponsored' && feeMode === 'vault') throw bad('This account only allows sponsored fees. Sign again with no vault fee.', 'fee_mode_mismatch')
    if (onchain.feeMode === 'vault' && feeMode === 'sponsored') throw bad('This account pays its own fees. Sign again with a vault fee.', 'fee_mode_mismatch')
  }
  const sponsor = feeMode === 'sponsored' ? await sponsorFor(ctx, appKey) : null
  if (feeMode === 'sponsored' && !sponsor) throw unauthorized('Unknown app key.')
  const stored: Stored = {
    action: jsonSafe(input.action) as Record<string, unknown>,
    expiresAt: input.expiresAt,
    vaultFee: input.vaultFee.toString(),
    signerIndex: chosen.index,
    signer: b64url(chosen.env.signer),
    proof: { authenticatorData: b64url(a.authenticatorData), clientDataJSON: b64url(a.clientDataJSON), signature: b64url(chosen.compact) },
    destinationTokenAccount: destination,
    recoveryRentPayer,
    sessionRentPayer,
    previousPolicy: action.type === 'set_policy' ? (jsonSafe(onchain.policy) as Record<string, string>) : undefined,
    newSigner: input.action.type === 'add_signer' ? { credentialId: input.action.credentialId, kind: input.action.kind, rpId: input.action.rpId ?? ctx.cfg.WEBAUTHN_RP_ID } : undefined,
  }

  // Insert the job. Unique constraints make concurrent duplicates collapse onto one row.
  const id = randomUUID()
  const messageHash = Buffer.from(sha256(encodeActionMessage(chosen.env)))
  try {
    await ctx.db.query(
      `insert into relay_jobs (id, account_id, network, kind, sponsor_id, idempotency_key, request_hash, message_hash, action_type, action, nonce, credential_id, status, fee_mode)
       values ($1,$2,$3,'action',$4,$5,$6,$7,$8,$9,$10,$11,'received',$12)`,
      [id, s.accountId, s.network, sponsor?.id ?? null, input.idempotencyKey, hash, messageHash, action.type, stored, input.nonce.toString(), a.credentialId, feeMode],
    )
  } catch (e) {
    if ((e as { code?: string }).code !== '23505') throw e
    const byKey = await jobBy(ctx, 'account_id = $1 and idempotency_key = $2', [s.accountId, input.idempotencyKey])
    if (byKey) return idempotent(byKey, hash)
    const byMsg = await jobBy(ctx, `network = $1 and message_hash = $2 and status not in ('failed','expired')`, [s.network, messageHash])
    if (byMsg && Number(byMsg.account_id) === s.accountId) return { replay: true, job: byMsg }
    throw new ApiError(409, 'nonce_mismatch', 'Another action with this nonce is already being relayed. Wait for it, then sign again with the next nonce.')
  }

  const fail = async (status: number, code: string, error: string, extra: Record<string, unknown> = {}) => {
    await setJob(ctx, id, { status: 'failed', error, error_code: code })
    throw new ApiError(status, code, error, { id, ...extra })
  }

  if (!(await paymasterHealthy(ctx, s.network))) await fail(503, 'paymaster_unavailable', 'The paymaster cannot pay fees right now. Try again later.')
  const maxFee = feeMode === 'vault' ? input.vaultFee : BigInt(sponsor!.max_fee_lamports)
  const ixs = instructions(chain, chosen.env, chosen.index, a, chosen.compact, destination, recoveryRentPayer, sessionRentPayer)
  const res = await buildAndSimulate(chain, ixs, { maxFee, payerAllowance: await payerAllowance(chain, action.type), maxPriorityMicroLamports: ctx.cfg.MAX_PRIORITY_MICROLAMPORTS })
  if (!res.ok) {
    if (res.code === 'fee_above_cap') await fail(400, feeMode === 'vault' ? 'invalid_request' : 'sponsor_cap_reached', res.error)
    await fail(400, res.code === 'unauthorized_payer_debit' ? 'simulation_failed' : res.code === 'tx_too_large' ? 'invalid_request' : 'simulation_failed', res.error, res.logs ? { logs: res.logs } : {})
  }
  const built = (res as Extract<typeof res, { ok: true }>).built

  if (feeMode === 'sponsored') {
    const r = await tx(ctx.db, async (c) => {
      const out = await reserve(c, sponsor!, s.accountId, built.feeLamports)
      if (!out.ok) throw out
      await c.query(`update relay_jobs set status = 'reserved', reserved_lamports = $2, sponsor_day = (now() at time zone 'utc')::date, updated_at = now() where id = $1`, [id, built.feeLamports.toString()])
      return out
    }).catch((e) => (e && e.ok === false ? e : Promise.reject(e)))
    if (!r.ok) {
      const midnight = Math.ceil((Math.floor(Date.now() / 86_400_000) + 1) * 86_400 - Date.now() / 1000)
      await audit(ctx.db, { actor: `account:${s.accountId}`, action: 'sponsor.cap_reached', network: s.network, detail: { cap: r.cap } })
      await fail(429, 'sponsor_cap_reached', `The ${r.cap === 'user' ? 'daily sponsored transaction limit for your account' : 'app\'s daily sponsorship budget'} is used up. Sign again with a vault fee of at least ${built.feeLamports} lamports to pay from your vault.`, {
        cap: r.cap,
        vaultFeeLamports: built.feeLamports.toString(),
        retryAfterSeconds: midnight,
      })
    }
  } else {
    await setJob(ctx, id, { status: 'reserved', reserved_lamports: built.feeLamports.toString() })
  }

  await signPersistSend(ctx, chain, id, 1, built)
  await audit(ctx.db, { actor: `account:${s.accountId}`, action: 'relay.submitted', target: id, network: s.network, detail: { type: action.type, feeMode, fee: built.feeLamports.toString() }, ipHash })
  return { replay: false, job: (await jobBy(ctx, 'id = $1', [id]))! }
}

/* ------------------------------------------------------------------ worker */

async function finalize(ctx: Ctx, chain: Chain, j: JobRow, signature: string, landedErr: unknown) {
  const t = await withTimeout(chain.conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }), 10_000, 'getTransaction')
  if (!t) return // not yet available from this RPC; next tick
  const fee = BigInt(t.meta?.fee ?? 0)
  const ok = !landedErr && !t.meta?.err
  await tx(ctx.db, async (c) => {
    const won = await c.query(
      `update relay_jobs set status = $2, signature = $3, slot = $4, fee_lamports = $5, reconciled = true, error = $6, error_code = $7,
              confirmed_at = case when $2 = 'confirmed' then now() else null end, updated_at = now()
        where id = $1 and status in ('signed','submitted','unknown','reserved') returning id`,
      [j.id, ok ? 'confirmed' : 'failed', signature, t.slot, fee.toString(), ok ? null : `Transaction failed on-chain: ${JSON.stringify(t.meta?.err)}`, ok ? null : 'transaction_failed'],
    )
    if (!won.rowCount) return
    await c.query(`update relay_attempts set status = 'landed' where signature = $1`, [signature])
    metrics.inc('relay_jobs_total', { status: ok ? 'confirmed' : 'failed_onchain', fee_mode: j.fee_mode })
    // A landed transaction is charged its real fee whether it succeeded or failed.
    if (j.fee_mode === 'sponsored' && j.sponsor_id && j.sponsor_day) await settle(c, Number(j.sponsor_id), Number(j.account_id), j.sponsor_day, BigInt(j.reserved_lamports), fee)
    if (ok) await recordRelayActivity(c, { ...j, signature }, t.slot, t.blockTime ?? null, fee, klyroIxIndex(t, chain.net.programId))
  })
  if (ok) await afterConfirm(ctx, chain, j)
}

/** Registry, recovery and alert side effects of confirmed management actions. */
async function afterConfirm(ctx: Ctx, chain: Chain, j: JobRow) {
  const accountId = Number(j.account_id)
  const addr = (await ctx.db.query('select address from accounts where id = $1', [accountId])).rows[0]?.address
  const act = j.action.action as Record<string, any>
  const note = (kind: Parameters<typeof enqueue>[1]['kind'], data: Record<string, unknown>) => enqueue(ctx.db, { accountId, kind, dedupeKey: `${kind}:${j.id}`, data: { account: addr, ...data } })
  if (j.action_type === 'add_signer') await note('signer_added', { kind: act.kind })
  if (j.action_type === 'remove_signer') await note('signer_removed', {})
  if (j.action_type === 'set_recovery') {
    await ctx.db.query(`update recovery_requests set status = 'stale', updated_at = now() where account_id = $1 and status in ('pending','executing')`, [accountId])
    await note('guardians_changed', { count: act.guardians.length, threshold: act.threshold, timelockHours: Math.round(act.timelockSecs / 360) / 10 })
  }
  if (j.action_type === 'cancel_recovery') {
    const pda = deriveRecovery(addr, decodeB64(act.newPublicKey), chain.net.programId)
    const won = await ctx.db.query(`update recovery_requests set status = 'cancelled', updated_at = now() where network = $1 and recovery_pda = $2 and status in ('pending','executing') returning id`, [j.network, pda])
    if (won.rowCount) await note('recovery_cancelled', { requestId: won.rows[0].id })
  }
  if (j.action_type === 'set_policy' && j.action.previousPolicy) {
    const p = act.policy
    const q = j.action.previousPolicy
    const raised = ['solPerTx', 'solDaily', 'tokenPerTx', 'tokenDaily'].filter((k) => BigInt(p[k]) > BigInt(q[k])).concat(p.tokenMint !== q.tokenMint ? ['tokenMint'] : [])
    if (raised.length) await note('limits_raised', { summary: raised.join(', ') })
  }
  if (j.action_type === 'add_signer' && j.action.newSigner) {
    const pk = (j.action.action as { publicKey: string }).publicKey
    await ctx.db.query(
      `insert into signers (account_id, network, credential_id, public_key, kind, rp_id) values ($1,$2,$3,$4,$5,$6)
       on conflict (account_id, public_key) do update set removed_at = null, credential_id = excluded.credential_id`,
      [accountId, j.network, j.action.newSigner.credentialId, b64url(decodeB64(pk)), j.action.newSigner.kind, j.action.newSigner.rpId],
    )
  }
  if (j.action_type === 'remove_signer') {
    const { rows } = await ctx.db.query('select address from accounts where id = $1', [accountId])
    const onchain = await readOnchain(chain, rows[0].address)
    if (onchain) await syncSigners(ctx, j.network, accountId, onchain)
    else {
      const pk = b64url(decodeB64((j.action.action as { publicKey: string }).publicKey))
      const { rows: g } = await ctx.db.query(`update signers set removed_at = now() where account_id = $1 and public_key = $2 returning credential_id`, [accountId, pk])
      for (const x of g) await revokeByCredential(ctx.db, j.network, x.credential_id, 'signer_removed')
    }
  }
}

async function release(ctx: Ctx, j: JobRow, status: 'failed' | 'expired', code: string, error: string) {
  await tx(ctx.db, async (c) => {
    const won = await c.query(`update relay_jobs set status = $2, error = $3, error_code = $4, reconciled = true, fee_lamports = 0, updated_at = now() where id = $1 and status not in ('confirmed','failed','expired') returning id`, [j.id, status, error, code])
    if (won.rowCount && j.fee_mode === 'sponsored' && j.sponsor_id && j.sponsor_day) await settle(c, Number(j.sponsor_id), Number(j.account_id), j.sponsor_day, BigInt(j.reserved_lamports), 0n)
    if (won.rowCount) metrics.inc('relay_jobs_total', { status, code })
  })
}

/** Reconciles one open job. Safe to run repeatedly and after a crash. */
export async function reconcileJob(ctx: Ctx, j: JobRow) {
  const chain = ctx.chains[j.network]
  if (!chain?.paymaster) return
  const { rows: attempts } = await ctx.db.query<{ attempt: number; signature: string; tx_base64: string; last_valid_block_height: string; status: string; sent_at: Date | null }>(
    'select attempt, signature, tx_base64, last_valid_block_height, status, sent_at from relay_attempts where job_id = $1 order by attempt',
    [j.id],
  )
  if (!attempts.length) {
    // Nothing was ever signed, so nothing can land. Release after a grace period.
    if (Date.now() - j.created_at.getTime() > 120_000) await release(ctx, j, 'failed', 'interrupted', 'The relay was interrupted before anything was sent. Submit again.')
    return
  }
  const statuses = (await withTimeout(chain.conn.getSignatureStatuses(attempts.map((a) => a.signature), { searchTransactionHistory: true }), 10_000, 'statuses')).value
  const landed = statuses.findIndex((st) => st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized'))
  if (landed >= 0) return finalize(ctx, chain, j, attempts[landed].signature, statuses[landed]!.err)
  if (statuses.some((st) => st)) return // seen but not yet confirmed

  const last = attempts[attempts.length - 1]
  const height = await withTimeout(chain.conn.getBlockHeight('confirmed'), 10_000, 'block height')
  if (height <= Number(last.last_valid_block_height)) {
    // Still able to land: (re)broadcast the exact same bytes. Same signature, so this can never double-execute.
    if (!last.sent_at || Date.now() - last.sent_at.getTime() > 2_000) {
      await chain.conn.sendRawTransaction(Buffer.from(last.tx_base64, 'base64'), { skipPreflight: true, maxRetries: 0 }).then(
        async () => {
          await ctx.db.query(`update relay_attempts set status = 'sent', sent_at = now() where signature = $1`, [last.signature])
          await ctx.db.query(`update relay_jobs set status = 'submitted', updated_at = now() where id = $1 and status in ('signed','reserved')`, [j.id])
        },
        () => {},
      )
    }
    return
  }
  if (j.status === 'unknown') return
  // Every attempt's blockhash has expired and none landed.
  await ctx.db.query(`update relay_attempts set status = 'dropped' where job_id = $1 and status in ('signed','sent')`, [j.id])
  const { rows } = await ctx.db.query('select address from accounts where id = $1', [j.account_id])
  const onchain = await readOnchain(chain, rows[0].address)
  if (!onchain || onchain.nonce !== BigInt(j.nonce)) {
    // The nonce moved but none of our transactions landed. We cannot prove what happened, so we say so.
    await setJob(ctx, j.id, { status: 'unknown', error: 'The account nonce advanced, but none of this job\'s transactions landed. The action was not executed by this relayer.', error_code: 'outcome_unknown' })
    return
  }
  // Nonce unchanged ⇒ the action has not executed. A fresh blockhash is safe: the nonce still allows at most one execution.
  if (j.attempts >= 3) return release(ctx, j, 'expired', 'expired', 'The transaction did not land after 3 attempts. Submit again.')
  if (j.action.expiresAt < Math.floor(Date.now() / 1000) + 5) return release(ctx, j, 'failed', 'action_expired', 'The signed action expired before it could land. Sign it again.')
  const { env, proof, sig } = rebuild(chain, j, ctx.cfg.WEBAUTHN_RP_ID)
  env.smartAccount = rows[0].address
  const maxFee = j.fee_mode === 'vault' ? BigInt(j.action.vaultFee) : BigInt(j.reserved_lamports) > 0n ? BigInt(j.reserved_lamports) : BigInt(ctx.cfg.SPONSOR_MAX_FEE_LAMPORTS)
  const res = await buildAndSimulate(chain, instructions(chain, env, j.action.signerIndex, proof, sig, j.action.destinationTokenAccount, j.action.recoveryRentPayer, j.action.sessionRentPayer), { maxFee, payerAllowance: await payerAllowance(chain, j.action_type), maxPriorityMicroLamports: ctx.cfg.MAX_PRIORITY_MICROLAMPORTS })
  if (!res.ok) return release(ctx, j, 'failed', res.code === 'simulation_failed' ? 'simulation_failed' : res.code, res.error)
  await signPersistSend(ctx, chain, j.id, j.attempts + 1, res.built)
  await audit(ctx.db, { actor: 'relayer', action: 'relay.retry', target: j.id, network: j.network, detail: { attempt: j.attempts + 1 } })
}

export async function relayTick(ctx: Ctx) {
  const { rows } = await ctx.db.query<JobRow>(`select * from relay_jobs where status in ('received','reserved','signed','submitted','unknown') order by created_at limit 50`)
  for (const j of rows) {
    try {
      await reconcileJob(ctx, j)
    } catch (e) {
      ctx.log.warn({ job: j.id, err: (e as Error).message }, 'reconcile failed; will retry')
    }
  }
  return rows.length
}
