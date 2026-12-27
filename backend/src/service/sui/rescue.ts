/**
 * Guardian rescue: after a recovery, none of the wallet's devices is a key of its earlier Sui address
 * any more, so its guardians move what is left there, together, into the wallet's current account.
 *
 * No Sui timelock is needed: the destination is always the wallet's current account, which each
 * guardian's device computes itself from Stellar (verify-sui), and that only changes through Stellar
 * recovery, whose timelock the owner can cancel. One transfer per asset; guardians sign the same bytes
 * one at a time (gas from the sponsor's address balance, so the bytes stay valid), and the transfer is
 * sent once their weight reaches the threshold.
 */
import { toBase64 } from '@mysten/sui/utils'
import { TransactionDataBuilder } from '@mysten/sui/transactions'
import { suiNet } from '../../gateway/sui'
import { PasskeyPublicKey } from '@mysten/sui/keypairs/passkey'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad } from '../../exception/errors'
import { balances, buildTransfer, challengeFor, passkeySignature, toUnits, type SuiNet } from '../../gateway/sui'
import { b64url, decodeB64, randomToken } from '../../utils/encoding'
import { normalizeSignature, verifyAssertion } from '../auth/webauthn'
import { pushTo } from '../stellar/push'
import { stellarNet } from '../stellar/net'
import { readAccount } from '../stellar/state'
import { compressedB64, moverOf, planMultisig, suiHome, type SuiPlan } from './home'

const DAY_MS = 86_400_000

interface Row {
  id: string
  ward: string
  from_address: string
  to_address: string
  asset: 'SUI' | 'USDC'
  amount: string
  tx_bytes: string
  challenge: string
  signatures: Record<string, string>
  status: string
  digest: string | null
  error: string | null
  expires_at: Date
  devices: string[]
  guardians: string[]
  threshold: number
}

const planOf = (r: Row): SuiPlan => ({ devices: r.devices, guardians: r.guardians, threshold: r.threshold })

async function load(ctx: Ctx, id: string) {
  const { rows } = await ctx.db.query<Row>(
    `select r.*, a.devices, a.guardians, a.threshold from sui_rescues r join sui_accounts a on a.address = coalesce(r.signer_address, r.from_address) where r.id = $1`,
    [id],
  )
  if (!rows[0]) throw new ApiError(404, 'not_found', 'No such rescue.')
  return rows[0]
}

const view = (r: Row, n: SuiNet) => ({
  id: r.id,
  ward: r.ward,
  from: r.from_address,
  to: r.to_address,
  asset: r.asset,
  amount: r.amount,
  txBytes: r.tx_bytes,
  challenge: r.challenge,
  plan: planOf(r),
  signed: Object.keys(r.signatures),
  status: r.status === 'collecting' && r.expires_at.getTime() < Date.now() ? 'expired' : r.status,
  digest: r.digest,
  explorer: r.digest ? `https://suiscan.xyz/${n.name}/tx/${r.digest}` : null,
  error: r.error,
  expiresAt: r.expires_at.getTime(),
})

/** The ward asks its guardians to move one asset out of an earlier address. */
export async function createRescue(ctx: Ctx, n: SuiNet, ward: string, from: string, asset: 'SUI' | 'USDC') {
  const h = await suiHome(ctx, n, ward)
  if (!h) throw bad('That wallet has no passkeys on Stellar.')
  const e = h.earlier.find((x) => x.address.toLowerCase() === from.toLowerCase())
  if (!e?.plan) throw bad('That is not one of your earlier Sui accounts.')
  const mover = moverOf(e, h.now, h.native)
  if (mover === 'device') throw bad('One of your devices can move this itself: no guardians needed.')
  if (mover === 'none') throw bad('That address had no guardians, so they cannot move it.')
  const { rows: open } = await ctx.db.query<{ id: string }>(
    `select id from sui_rescues where ward = $1 and from_address = $2 and asset = $3 and to_address = $4 and status = 'collecting' and expires_at > now()`,
    [ward, e.address, asset, h.address],
  )
  if (open[0]) return view(await load(ctx, open[0].id), n)
  const amount = (await balances(n, e.address))[asset]
  const units = toUnits(amount, asset === 'SUI' ? 9 : 6)
  if (units <= 0n) throw bad(`No ${asset} at that address.`)
  const bytes = await buildTransfer(n, e.address, h.address, asset, units, { stableGas: true })
  const dry = await n.client.simulateTransaction({ transaction: bytes })
  if (dry.$kind !== 'Transaction' || !dry.Transaction.status.success) throw bad('The network would refuse this transfer. Try again later.', 'simulation')
  const id = randomToken(12)
  await ctx.db.query(
    `insert into sui_rescues (id, ward, from_address, to_address, asset, amount, tx_bytes, challenge, expires_at, signer_address) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [id, ward, e.address, h.address, asset, amount, toBase64(bytes), b64url(challengeFor(bytes)), new Date(Date.now() + DAY_MS), planMultisig(e.plan).address],
  )
  // Tell the guardians that are Klyro wallets.
  const sn = stellarNet(ctx)
  const guardians = sn ? ((await readAccount(sn, ward).catch(() => null))?.recoveryConfig?.guardians ?? []).filter((g) => g.startsWith('C')) : []
  for (const g of guardians) {
    await pushTo(ctx, g, { title: 'A friend needs your help', body: `Approve moving ${amount} ${asset} into their recovered Klyro wallet on Sui.`, url: `/app/guardian?rescue=${id}`, tag: `sui-rescue-${id}`, ttl: 86_400 }).catch(() => {})
  }
  return view(await load(ctx, id), n)
}

export async function getRescue(ctx: Ctx, n: SuiNet, id: string) {
  return view(await load(ctx, id), n)
}

/** A guardian's passkey signature; the transfer is sent once enough guardians signed. */
export async function signRescue(
  ctx: Ctx,
  n: SuiNet,
  guardian: string,
  id: string,
  i: { publicKey: string; assertion: { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string } },
) {
  const r = await load(ctx, id)
  if (r.status !== 'collecting') return view(r, n)
  if (r.expires_at.getTime() < Date.now()) throw bad('This request expired. Ask your friend for a new one.', 'expired')
  const key = decodeB64(i.publicKey)
  const me = compressedB64(key)
  if (!r.guardians.includes(me)) throw new ApiError(403, 'forbidden', 'This passkey is not one of that account’s guardians.')
  // The key must be this guardian wallet's own passkey on Stellar.
  const sn = stellarNet(ctx)
  const gs = sn ? await readAccount(sn, guardian) : null
  if (!gs?.passkeys.some((k) => compressedB64(decodeB64(k)) === me)) throw new ApiError(403, 'forbidden', 'That passkey is not this wallet’s.')
  const compressed = decodeB64(me)
  const a = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
  const v = verifyAssertion(a, { publicKey: compressed, challenge: decodeB64(r.challenge), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
  if (!v.ok) throw new ApiError(401, 'unauthorized', `The passkey signature was refused: ${v.reason}.`)
  const bytes = decodeB64(r.tx_bytes)
  const sig = passkeySignature(compressed, a.authenticatorData, a.clientDataJSON, normalizeSignature(a.signature)!)
  if (!(await new PasskeyPublicKey(compressed).verifyTransaction(bytes, sig))) throw bad('That signature does not sign this transfer.')
  const { rows } = await ctx.db.query<{ signatures: Record<string, string> }>(
    `update sui_rescues set signatures = signatures || jsonb_build_object($2::text, $3::text) where id = $1 and status = 'collecting' returning signatures`,
    [id, me, sig],
  )
  const sigs = rows[0]?.signatures ?? {}
  if (Object.keys(sigs).length < r.threshold) return view(await load(ctx, id), n)
  // Enough guardians: claim the send (only one request does it), then send.
  const claim = await ctx.db.query(`update sui_rescues set status = 'sending' where id = $1 and status = 'collecting'`, [id])
  if (!claim.rowCount) return view(await load(ctx, id), n)
  const ms = planMultisig(planOf(r))
  const userSig = ms.publicKey.combinePartialSignatures(Object.values(sigs).slice(0, r.threshold))
  let definite = false
  try {
    // The digest is known before sending, so a crash can be followed up (healRescues).
    await ctx.db.query('update sui_rescues set digest = $2 where id = $1', [id, TransactionDataBuilder.getDigestFromBytes(bytes)])
    const res = await n.client.executeTransaction({ transaction: bytes, signatures: [userSig, (await n.sponsor.signTransaction(bytes)).signature] })
    const t = res.Transaction ?? res.FailedTransaction!
    if (res.$kind !== 'Transaction' || !t.status.success) definite = true
    if (res.$kind !== 'Transaction' || !t.status.success) throw new Error(!t.status.success ? t.status.error.message : 'Sui refused the transaction.')
    await n.client.waitForTransaction({ digest: t.digest })
    await ctx.db.query(`update sui_rescues set status = 'sent', digest = $2 where id = $1`, [id, t.digest])
    await pushTo(ctx, r.ward, { title: 'Your Sui money is back', body: `${r.amount} ${r.asset} moved into your Sui account.`, url: '/app/networks', tag: `sui-rescue-${id}`, ttl: 86_400 }).catch(() => {})
  } catch (e) {
    // Only a refusal Sui itself reported ends it. A lost answer leaves it 'sending': the transfer may have landed, and
    // healRescues asks Sui about its digest before anyone is told to try again.
    if (definite) await ctx.db.query(`update sui_rescues set status = 'failed', error = $2 where id = $1`, [id, (e as Error).message.slice(0, 500)])
    else ctx.log.warn({ rescue: id, err: (e as Error).message }, 'sui rescue: outcome unknown; healRescues will check')
  }
  return view(await load(ctx, id), n)
}

/** Rescues left 'sending' by a crash or a lost answer: ask Sui what happened to that digest. */
export async function healRescues(ctx: Ctx, n = suiNet(ctx)) {
  if (!n) return
  const { rows } = await ctx.db.query(`select id, digest, created_at from sui_rescues where status = 'sending' and digest is not null and created_at < now() - interval '10 minutes' limit 10`)
  for (const r of rows) {
    try {
      const res = await n.client.getTransaction({ digest: r.digest, include: { effects: true } })
      const t = res.Transaction ?? res.FailedTransaction!
      const ok = res.$kind === 'Transaction' && t.status.success
      await ctx.db.query(`update sui_rescues set status = $2, error = $3 where id = $1 and status = 'sending'`, [r.id, ok ? 'sent' : 'failed', ok ? null : 'Sui did not execute the transfer.'])
    } catch (e) {
      // Only a clear "no such transaction", long after, lets the person start again.
      if (/not ?found/i.test((e as Error).message) && Date.now() - new Date(r.created_at).getTime() > 86_400_000)
        await ctx.db.query(`update sui_rescues set status = 'failed', error = 'The transfer never reached Sui. Start it again.' where id = $1 and status = 'sending'`, [r.id])
    }
  }
}
