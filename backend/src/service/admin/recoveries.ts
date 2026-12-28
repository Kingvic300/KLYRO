/**
 * Staff helping someone back into their account on a new phone. Staff find the account and send its owner a link; they
 * never see or choose the email it goes to, and never see the code. So a convincing story told to support cannot move an
 * account. Someone who lost that email too needs an owner of Klyro, with their own passkey: staff-recovery.ts.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, notFound } from '../../exception/errors'
import { mails } from '../email/messages'
import { findName } from '../ids/registry'
import { mask } from '../stellar/email-recovery'
import { stellarNet } from '../stellar/net'
import { readAccount } from '../stellar/state'

const AGAIN_SECS = 600
const WALLET = /^C[A-Z2-7]{55}$/

interface Row { wallet: string; link_sent_at: Date | null; link_sent_by: string | null; new_key: string | null; started_at: Date | null; ready_at: Date | null; ended_at: Date | null; outcome: string | null; approved_by: string | null }

const klyroNet = (ctx: Ctx) => {
  const n = stellarNet(ctx)
  return n?.emailGuardian && ctx.email ? { ...n, emailGuardian: n.emailGuardian } : null
}
const progress = (r?: Row) => (r ? { linkSentAt: r.link_sent_at, linkSentBy: r.link_sent_by, startedAt: r.started_at, readyAt: r.ready_at, endedAt: r.ended_at, outcome: r.outcome, approvedBy: r.approved_by } : null)

/** The accounts behind an email, a Klyro ID or an address, and whether Klyro can help each one back in. */
export async function findAccounts(ctx: Ctx, typed: string) {
  const q = typed.trim().toLowerCase()
  let wallets: string[]
  if (WALLET.test(q.toUpperCase())) wallets = [q.toUpperCase()]
  else if (/^\S+@\S+\.\S+$/.test(q)) {
    const { rows } = await ctx.db.query<{ wallet: string }>(
      `select wallet from email_guardians where email = $1 union select address from stellar_emails where email = $1 and verified_at is not null limit 20`, [q])
    wallets = rows.map((r) => r.wallet)
  } else {
    const hit = await findName(ctx.db, q.replace(/@klyro$/, '').replace(/^@/, ''))
    wallets = hit ? [hit.address] : []
  }
  if (!wallets.length) return { enabled: !!klyroNet(ctx), items: [] }
  const n = klyroNet(ctx)
  const { rows } = await ctx.db.query<Row & { address: string; created_at: Date; name: string | null; email: string | null; locked: boolean; has_code: boolean; halves: boolean; has_btc: boolean | null; has_gno: boolean | null; has_sui: boolean }>(
    `select a.address, a.created_at, v.wallet is not null as has_code, v.klyro_half is not null as halves, v.has_btc, v.has_gno, v.sui_owner is not null as has_sui, (select u.name from stellar_usernames u where u.address = a.address limit 1) as name, g.email,
            exists (select 1 from wallet_locks l where l.address = a.address) as locked, r.*
       from stellar_accounts a left join email_guardians g on g.wallet = a.address left join account_recoveries r on r.wallet = a.address left join recovery_vaults v on v.wallet = a.address
      where a.address = any($1) order by a.created_at`, [wallets])
  const items = await Promise.all(rows.map(async (r) => {
    const st = n ? await readAccount(n, r.address).catch(() => null) : null
    const cfg = st?.recoveryConfig
    const guardian = !!n && !!cfg?.guardians.includes(n.emailGuardian.publicKey())
    const guarded = guardian && !!r.email
    return {
      wallet: r.address, name: r.name, createdAt: r.created_at, locked: r.locked,
      /** null: the network did not answer, so nothing is known. */
      guarded: n && !st ? null : guarded,
      /** Klyro is on-chain a guardian, with or without an email to send a code to. */
      guardian,
      email: guarded ? mask(r.email!) : null,
      /** What their recovery code opens besides Stellar. Null: they have none, so those networks stay lost. */
      code: r.has_code ? { halves: r.halves, btc: !!r.has_btc, gno: !!r.has_gno, sui: r.has_sui } : null,
      guardians: cfg?.guardians.length ?? 0, threshold: cfg?.threshold ?? 0, waitHours: cfg ? Math.round(cfg.timelockSecs / 3600) : null,
      pending: st?.recovery ? { approvals: st.recovery.approvals.length, readyAt: st.recovery.executableAt ? new Date(st.recovery.executableAt * 1000) : null } : null,
      recovery: progress(r.wallet ? r : undefined),
    }
  }))
  return { enabled: !!n, items }
}

/** The latest ones, for the list under the search. */
export async function recentRecoveries(ctx: Ctx) {
  const { rows } = await ctx.db.query<Row & { name: string | null }>(
    `select r.*, (select u.name from stellar_usernames u where u.address = r.wallet limit 1) as name from account_recoveries r order by r.updated_at desc limit 50`)
  return { enabled: !!klyroNet(ctx), items: rows.map((r) => ({ wallet: r.wallet, name: r.name, ...progress(r)! })) }
}

/** Emails the owner a link that starts the recovery on whichever phone opens it. Always to the email fixed on the account. */
export async function sendRecoveryLink(ctx: Ctx, wallet: string, staff: string) {
  const n = klyroNet(ctx)
  if (!n) throw bad('Email recovery is not switched on for this server.', 'not_configured')
  if (!WALLET.test(wallet)) throw notFound('No Klyro account with that address.')
  const bound = (await ctx.db.query<{ email: string }>('select email from email_guardians where wallet = $1', [wallet])).rows[0]
  const st = await readAccount(n, wallet)
  if (!bound || !st.recoveryConfig?.guardians.includes(n.emailGuardian.publicKey())) throw new ApiError(409, 'not_guarded', 'Klyro is not a guardian of this account, so it cannot be recovered this way. Their own guardians or their recovery code can still help.')
  // Taken before sending, so two staff members do not send two.
  const took = await ctx.db.query(
    `insert into account_recoveries (wallet, link_sent_at, link_sent_by) values ($1, now(), $2)
     on conflict (wallet) do update set link_sent_at = now(), link_sent_by = $2, updated_at = now()
      where account_recoveries.link_sent_at is null or account_recoveries.link_sent_at < now() - make_interval(secs => $3)`, [wallet, staff, AGAIN_SECS])
  if (!took.rowCount) throw new ApiError(429, 'sent_already', 'A link was sent less than 10 minutes ago. Ask them to check spam before sending another.')
  try {
    // After the #, so neither the address nor the email reaches a server log.
    const link = `${ctx.cfg.APP_URL.replace(/\/$/, '')}/recover-wallet#${new URLSearchParams({ w: wallet, e: bound.email })}`
    await ctx.email!.send({ to: bound.email, ...mails.recoveryLink(ctx.cfg.APP_URL, link, Math.round(st.recoveryConfig.timelockSecs / 3600)) })
  } catch (e) {
    await ctx.db.query('update account_recoveries set link_sent_at = null, updated_at = now() where wallet = $1', [wallet])
    ctx.log.warn({ err: (e as Error).message }, 'recovery link not sent')
    throw new ApiError(502, 'email_failed', 'The email could not be sent. Try again in a moment.')
  }
  await ctx.db.query('insert into staff_notes (address, note, author) values ($1, $2, $3)', [wallet, 'Sent a recovery link to the email on the account', staff])
  return { ok: true, to: mask(bound.email) }
}

/** A new device was approved, by an email code or by staff: remember when the wait ends, so the owner can be told. */
export async function recoveryStarted(ctx: Ctx, wallet: string, newKey: string, readyAt: number | null, staff?: { by: string; reason: string }) {
  await ctx.db.query(
    `insert into account_recoveries (wallet, new_key, started_at, ready_at, approved_by, approved_reason) values ($1, $2, now(), to_timestamp($3), $4, $5)
     on conflict (wallet) do update set new_key = $2, started_at = now(), ready_at = to_timestamp($3), ready_told_at = null, ended_at = null, outcome = null, approved_by = $4, approved_reason = $5, updated_at = now()`, [wallet, newKey, readyAt, staff?.by ?? null, staff?.reason ?? null])
}

/** Follows the open ones: tells the owner when the wait is over, and notes how each one ended. Moves nothing. */
export async function recoveriesTick(ctx: Ctx) {
  const n = klyroNet(ctx)
  if (!n) return
  const { rows } = await ctx.db.query<Row & { ready_told_at: Date | null; email: string | null }>(
    `select r.*, g.email from account_recoveries r left join email_guardians g on g.wallet = r.wallet
      where r.started_at is not null and r.ended_at is null order by r.updated_at limit 50`)
  for (const r of rows) {
    const st = await readAccount(n, r.wallet).catch(() => null)
    if (!st) continue
    const pending = st.recovery?.newKey === r.new_key ? st.recovery : null
    if (!pending) {
      // The new key on the account means it worked; anything else means the owner stopped it.
      const outcome = st.passkeys.includes(r.new_key!) ? 'recovered' : 'cancelled'
      await ctx.db.query('update account_recoveries set ended_at = now(), outcome = $2, updated_at = now() where wallet = $1 and new_key = $3', [r.wallet, outcome, r.new_key])
      continue
    }
    const ready = pending.executableAt ? new Date(pending.executableAt * 1000) : null
    await ctx.db.query('update account_recoveries set ready_at = $2, updated_at = now() where wallet = $1', [r.wallet, ready])
    if (!ready || ready.getTime() > Date.now() || r.ready_told_at || !r.email || !ctx.email) continue
    const mine = await ctx.db.query('update account_recoveries set ready_told_at = now() where wallet = $1 and ready_told_at is null', [r.wallet])
    if (!mine.rowCount) continue
    await ctx.email.send({ to: r.email, ...mails.recoveryReady(ctx.cfg.APP_URL) }).catch(async (e) => {
      ctx.log.warn({ err: (e as Error).message }, 'recovery ready email not sent')
      await ctx.db.query('update account_recoveries set ready_told_at = null where wallet = $1', [r.wallet])
    })
  }
}
