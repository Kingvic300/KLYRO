/**
 * For someone who lost their device and their email: Klyro, as a guardian of their account, approves their new phone.
 * The phone asks and gets a code; the owner of Klyro types that code in the console and confirms with their own passkey,
 * over that one account and that one phone. The contract still makes the wait and the account's owner can cancel it, and
 * they are told at once on every device and by email.
 *
 * A stolen console sign-in is not enough: which passkeys may do this is set on the server (STAFF_RECOVERY_PASSKEYS), so
 * the console cannot add one. Nothing here can move an account that did not make Klyro its guardian.
 */
import { randomInt } from 'node:crypto'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, notFound, unauthorized } from '../../exception/errors'
import { b64url, decodeB64, randomToken, sha256 } from '../../utils/encoding'
import { verifyAssertion } from '../auth/webauthn'
import { mails } from '../email/messages'
import { approveDevice, assertNotBlocked, guardianNet, keyB64 } from '../stellar/email-recovery'
import { readAccount } from '../stellar/state'
import { normEmail } from './admin'
import type { Role } from './roles'

/** How long the code on the new phone works, and how long a confirmation may take. */
const CODE_SECS = 3 * 86_400
const CONFIRM_SECS = 300
/** Staff alone never start a shorter wait than this: the owner needs the time to say no. */
const MIN_WAIT_SECS = 48 * 3600
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const codeKey = (code: string) => `rch:${code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`

interface Device { wallet: string; publicKey: string; credentialId: string }
interface Pending extends Device { staff: string; reason: string; challenge: string }
export interface Staff { email: string; role: Role }

/** The passkey the server lets this person approve with: `email:credentialId:publicKey` in the setting. */
export function staffPasskey(ctx: Ctx, email: string) {
  for (const line of ctx.cfg.STAFF_RECOVERY_PASSKEYS) {
    const [who, credentialId, publicKey] = line.split(':')
    if (who && credentialId && publicKey && normEmail(who) === normEmail(email)) return { credentialId, publicKey }
  }
  return null
}

async function guardedState(ctx: Ctx, wallet: string) {
  const n = guardianNet(ctx)
  const st = await readAccount(n, wallet)
  const cfg = st.recoveryConfig
  if (!cfg?.guardians.includes(n.emailGuardian.publicKey())) throw new ApiError(409, 'not_guarded', 'Klyro is not a guardian of this account, so Klyro cannot bring it back.')
  return { n, st, cfg }
}

/** The new phone asks for help and gets the code its owner reads out to Klyro. Starts nothing. */
export async function askForHelp(ctx: Ctx, ip: string, i: Device) {
  await assertNotBlocked(ctx, ip)
  const { st } = await guardedState(ctx, i.wallet)
  if (st.passkeys.includes(keyB64(i.publicKey))) throw bad('This device already opens that account.', 'already_added')
  const code = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('')
  await ctx.redis.set(codeKey(code), JSON.stringify({ wallet: i.wallet, publicKey: i.publicKey, credentialId: i.credentialId }), 'EX', CODE_SECS)
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresIn: CODE_SECS }
}

/** What the owner of Klyro is about to approve, and the challenge their passkey signs for exactly that. */
export async function startApproval(ctx: Ctx, staff: Staff, wallet: string, i: { code: string; reason: string }) {
  if (staff.role !== 'owner') throw new ApiError(403, 'forbidden', 'Only an owner can approve a new phone.')
  const key = staffPasskey(ctx, staff.email)
  if (!key) throw new ApiError(409, 'no_staff_passkey', 'Your passkey is not set up on the server for this yet.')
  const raw = await ctx.redis.get(codeKey(i.code))
  const d = raw ? (JSON.parse(raw) as Device) : null
  if (!d || d.wallet !== wallet) throw notFound('No phone is asking for this account with that code. Check it, or ask them to start again.')
  const { st, cfg } = await guardedState(ctx, wallet)
  const newKey = keyB64(d.publicKey)
  if (cfg.threshold === 1 && cfg.timelockSecs < MIN_WAIT_SECS) throw new ApiError(409, 'wait_too_short', 'This account waits less than 48 hours, too little for its owner to stop a mistake. Klyro does not approve it from here.')
  if (st.recovery?.executableAt && st.recovery.newKey !== newKey) throw new ApiError(409, 'recovery_pending', 'Another device is already recovering this account.')
  const id = randomToken(16)
  const challenge = b64url(sha256(['klyro/staff-recovery/v1', normEmail(staff.email), wallet, newKey, id].join('\n')))
  const p: Pending = { ...d, staff: normEmail(staff.email), reason: i.reason, challenge }
  await ctx.redis.set(`rch:ok:${id}`, JSON.stringify(p), 'EX', CONFIRM_SECS)
  return { id, challenge, credentialId: key.credentialId, waitHours: Math.round(cfg.timelockSecs / 3600), threshold: cfg.threshold, deviceKey: Buffer.from(decodeB64(newKey)).toString('hex') }
}

export interface StaffAssertion { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string }

export async function finishApproval(ctx: Ctx, staff: Staff, wallet: string, i: { id: string; assertion: StaffAssertion }) {
  const raw = await ctx.redis.getdel(`rch:ok:${i.id}`)
  const p = raw ? (JSON.parse(raw) as Pending) : null
  if (!p || p.wallet !== wallet || p.staff !== normEmail(staff.email)) throw bad('That took too long. Start again.', 'expired')
  const key = staffPasskey(ctx, staff.email)
  if (staff.role !== 'owner' || !key || i.assertion.credentialId !== key.credentialId) throw unauthorized('That is not the passkey set up for you.')
  const a = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
  const good = ctx.cfg.ADMIN_ORIGINS.some((o) => verifyAssertion(a, { publicKey: decodeB64(key.publicKey), challenge: decodeB64(p.challenge), origins: [o], rpId: new URL(o).hostname, storedSignCount: 0 }).ok)
  if (!good) throw unauthorized('Your passkey did not confirm this.')

  // Written down first: an approval whose answer never came back must still show who sent it.
  await ctx.db.query('insert into staff_notes (address, note, author) values ($1, $2, $3)', [wallet, `Approved a new phone as guardian: ${p.reason}`, p.staff])
  const { cfg } = await guardedState(ctx, wallet)
  const { sent, readyAt } = await approveDevice(ctx, p, { by: p.staff, reason: p.reason })
  if (sent) {
    const hours = Math.round(cfg.timelockSecs / 3600)
    const { rows } = await ctx.db.query<{ email: string }>('select email from email_guardians where wallet = $1 union select email from stellar_emails where address = $1 and verified_at is not null', [wallet])
    for (const r of rows) await ctx.email!.send({ to: r.email, ...mails.staffRecovery(ctx.cfg.APP_URL, hours) }).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'staff recovery: owner not emailed'))
    ctx.log.warn({ wallet, staff: p.staff }, 'staff recovery: a new phone was approved')
  }
  return { ok: true, readyAt }
}
