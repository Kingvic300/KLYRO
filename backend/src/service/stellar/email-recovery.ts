/**
 * Email recovery of a Stellar wallet. Klyro's email guardian is one of the wallet's guardians, added by the owner with
 * their passkey. It approves a new device only after a code sent to the email fixed at that moment. The account
 * contract still enforces the number of approvals and the wait, and the owner can cancel until it ends.
 *
 * Asking always gets the same answer, so nobody can learn which emails have a wallet. An IP that keeps asking, or keeps
 * guessing codes, is refused here for a day. Only here: a mobile network can put thousands of people behind one IP.
 */
import { Address, xdr } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { b64, decodeB64, randomToken } from '../../utils/encoding'
import { recoveryStarted } from '../admin/recoveries'
import { issueCode, verifyCode } from '../email/otp'
import { mails } from '../email/messages'
import { paymasterInvoke, uncompressed } from './core'
import { event } from './events'
import { stellarNet, type StellarDeployment } from './net'
import { pushTo } from './push'
import { readAccount } from './state'

const BLOCK_SECS = 86_400
/** Emails asked for and wrong codes, per IP and hour, before it is blocked. */
const MAX_STARTS = 5
const MAX_WRONG = 10
const REQUEST_SECS = 900

/** Stellar with Klyro's guardian key, or a plain refusal when this server has none. */
export const guardianNet = (ctx: Ctx) => {
  const n = stellarNet(ctx)
  if (!n?.emailGuardian || !ctx.email) throw unavailable('Email recovery is not available yet.', 'not_configured')
  return n as StellarDeployment & { emailGuardian: NonNullable<StellarDeployment['emailGuardian']> }
}
export const mask = (email: string) => email.replace(/^(.).*(@.*)$/, '$1•••$2')
export const keyB64 = (key: string) => b64(uncompressed(decodeB64(key)))
/** Where a device waiting to take over a wallet is kept. By its key, so nobody can replace another person's. */
export const waitingKey = (wallet: string, publicKey: string) => `rc:${wallet}:${keyB64(publicKey)}`

export async function assertNotBlocked(ctx: Ctx, ip: string) {
  const ttl = await ctx.redis.ttl(`rcm:block:${ip}`).catch(() => {
    throw unavailable('Recovery is unavailable for a moment. Try again shortly.')
  })
  if (ttl > 0) throw new ApiError(429, 'recovery_blocked', 'Too many recovery tries from this connection. Email recovery is blocked here for 24 hours. A guardian can still help you.', { retryAfterSeconds: ttl })
}
async function strike(ctx: Ctx, ip: string, kind: 'start' | 'wrong', max: number) {
  const key = `rcm:${kind}:${ip}`
  const n = Number((await ctx.redis.multi().incr(key).expire(key, 3600, 'NX').exec())?.[0]?.[1] ?? 0)
  if (n <= max) return
  await ctx.redis.set(`rcm:block:${ip}`, '1', 'EX', BLOCK_SECS)
  ctx.log.warn({ ipHash: ip, kind }, 'email recovery: connection blocked for a day')
  await assertNotBlocked(ctx, ip)
}

/** For the wallet's own settings: whether it can be used, and which email holds it. */
export async function emailRecoveryState(ctx: Ctx, wallet: string) {
  const n = stellarNet(ctx)
  if (!n?.emailGuardian || !ctx.email) return { enabled: false as const }
  const guardian = n.emailGuardian.publicKey()
  const [st, bound, mail] = await Promise.all([
    readAccount(n, wallet),
    ctx.db.query<{ email: string }>('select email from email_guardians where wallet = $1', [wallet]),
    ctx.db.query<{ email: string }>('select email from stellar_emails where address = $1 and verified_at is not null', [wallet]),
  ])
  const on = !!st.recoveryConfig?.guardians.includes(guardian)
  return { enabled: true as const, guardian, on, email: on && bound.rows[0] ? mask(bound.rows[0].email) : null, verifiedEmail: mail.rows[0] ? mask(mail.rows[0].email) : null }
}

/** Fixes the wallet's verified email as the one that recovers it. Called just before the owner adds the guardian; refused after. */
export async function bindEmail(ctx: Ctx, wallet: string) {
  const n = guardianNet(ctx)
  const mail = (await ctx.db.query<{ email: string }>('select email from stellar_emails where address = $1 and verified_at is not null', [wallet])).rows[0]
  if (!mail) throw bad('Add and verify an email first.', 'email_needed')
  const st = await readAccount(n, wallet)
  if (st.recoveryConfig?.guardians.includes(n.emailGuardian.publicKey())) throw new ApiError(409, 'email_fixed', 'Email recovery is already on. To use another email, turn it off first, then on again.')
  await ctx.db.query('insert into email_guardians (wallet, email) values ($1, $2) on conflict (wallet) do update set email = excluded.email, created_at = now()', [wallet, mail.email])
  return { guardian: n.emailGuardian.publicKey(), email: mask(mail.email) }
}

export interface EmailStart {
  email: string
  /** Only needed when several wallets use the email. */
  wallet?: string
  publicKey: string
  credentialId: string
}

export async function startEmailRecovery(ctx: Ctx, ip: string, i: EmailStart) {
  guardianNet(ctx)
  await assertNotBlocked(ctx, ip)
  await strike(ctx, ip, 'start', MAX_STARTS)
  const id = randomToken(16)
  // Not awaited: how long the answer takes must not tell whether the email has a wallet.
  void findAndSend(ctx, id, i).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'email recovery: no code sent'))
  return { id, expiresIn: REQUEST_SECS }
}

export async function findAndSend(ctx: Ctx, id: string, i: EmailStart) {
  const n = guardianNet(ctx)
  const { rows } = await ctx.db.query<{ wallet: string }>('select wallet from email_guardians where email = $1 and ($2::text is null or wallet = $2) limit 20', [i.email, i.wallet ?? null])
  const guardian = n.emailGuardian.publicKey()
  const live: string[] = []
  for (const r of rows) if ((await readAccount(n, r.wallet)).recoveryConfig?.guardians.includes(guardian)) live.push(r.wallet)
  if (!live.length) return
  if (live.length > 1) {
    // One such email an hour at most.
    if ((await ctx.redis.set(`rcm:which:${i.email}`, '1', 'EX', 3600, 'NX')) === 'OK') await ctx.email!.send({ to: i.email, ...mails.whichWallet(ctx.cfg.APP_URL) })
    return
  }
  await ctx.redis.set(`rcm:req:${id}`, JSON.stringify({ wallet: live[0], publicKey: i.publicKey, credentialId: i.credentialId }), 'EX', REQUEST_SECS)
  await issueCode(ctx, { stellar: live[0]!, address: i.email, purpose: 'recovery_approval' })
}

/** The right code: the email guardian approves the new device on-chain, which starts the wait (or counts as one approval). */
export async function verifyEmailRecovery(ctx: Ctx, ip: string, i: { id: string; code: string }) {
  guardianNet(ctx)
  await assertNotBlocked(ctx, ip)
  const raw = await ctx.redis.get(`rcm:req:${i.id}`)
  if (!raw) {
    await strike(ctx, ip, 'wrong', MAX_WRONG)
    throw bad('Wrong or expired code. Check the email, or ask for a new code.', 'invalid_code')
  }
  const r = JSON.parse(raw) as { wallet: string; publicKey: string; credentialId: string }
  const confirmed = `rcm:ok:${i.id}`
  // A right code stays right for this request, so a failed network call can be tried again without another email.
  if (!(await ctx.redis.get(confirmed))) {
    const sentTo = await verifyCode(ctx, { stellar: r.wallet, purpose: 'recovery_approval', code: i.code }).catch(async (e) => {
      await strike(ctx, ip, 'wrong', MAX_WRONG)
      throw e instanceof ApiError && e.status === 400 ? bad('Wrong or expired code. Check the email, or ask for a new code.', 'invalid_code') : e
    })
    const bound = (await ctx.db.query<{ email: string }>('select email from email_guardians where wallet = $1', [r.wallet])).rows[0]
    if (bound?.email !== sentTo) throw new ApiError(403, 'forbidden', 'That email no longer recovers this wallet.')
    await ctx.redis.set(confirmed, '1', 'EX', REQUEST_SECS)
  }
  await approveDevice(ctx, r)
  return { wallet: r.wallet }
}

/**
 * Klyro's guardian approves one new device on-chain, which starts the contract's wait (or counts as one approval), and the
 * owner is told on every device. `staff`: who at Klyro approved it, when it was not an email code.
 */
export async function approveDevice(ctx: Ctx, r: { wallet: string; publicKey: string; credentialId: string }, staff?: { by: string; reason: string }) {
  const n = guardianNet(ctx)
  const newKey = keyB64(r.publicKey)
  const guardian = n.emailGuardian.publicKey()
  const st = await readAccount(n, r.wallet)
  if (!st.recoveryConfig?.guardians.includes(guardian)) throw new ApiError(403, 'forbidden', 'Email recovery was turned off for this wallet.')
  const same = st.recovery?.newKey === newKey
  if (st.recovery?.executableAt && !same) throw new ApiError(409, 'recovery_pending', 'Another device is already recovering this wallet. If that is not you, cancel it from a device that still opens the wallet.')
  await ctx.redis.set(waitingKey(r.wallet, r.publicKey), JSON.stringify({ publicKey: r.publicKey, credentialId: r.credentialId, at: Date.now() }), 'EX', 40 * 86_400)
  if (!(same && st.recovery!.approvals.includes(guardian))) {
    // The guardian is the transaction's source, so its signature is the approval, and it pays the fee.
    await paymasterInvoke({ ...n, paymaster: n.emailGuardian }, r.wallet, 'approve_recovery', [new Address(guardian).toScVal(), xdr.ScVal.scvBytes(Buffer.from(uncompressed(decodeB64(r.publicKey))))])
    const after = await readAccount(n, r.wallet).catch(() => null)
    const readyAt = after?.recovery?.executableAt || null
    await recoveryStarted(ctx, r.wallet, newKey, readyAt, staff).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'recovery not noted'))
    const hours = Math.round(st.recoveryConfig.timelockSecs / 3600)
    const how = staff ? 'by Klyro support' : 'with your email'
    await event(ctx, { address: r.wallet, kind: 'recovery', title: `Recovery to a new device started ${how}` }).catch(() => {})
    await pushTo(ctx, r.wallet, { title: 'Someone is recovering your wallet', body: `A new device was approved ${how}. Not you? Cancel it now: you have about ${hours} hours.`, url: '/app/security/recovery', tag: 'recovery', ttl: 86_400 }).catch(() => {})
    return { sent: true, readyAt }
  }
  return { sent: false, readyAt: st.recovery?.executableAt || null }
}
