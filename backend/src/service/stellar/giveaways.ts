/**
 * Giveaways: one link, many people, an equal share each. The giver's wallet approves a session key for exactly the total until an end
 * date, so the contract never lets more than that leave, whatever this code does. The money stays in the giver's wallet until someone
 * claims, and each Klyro wallet gets one share.
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../../exception/errors'
import { randomToken } from '../../utils/encoding'
import { assertChainEnabled } from '../../chains/switches'
import { live } from '../ids/registry'
import { amount, fromUnits, toUnits, tokenOf } from './actions'
import { assertNotLocked } from './locks'
import { stellarNet, type StellarDeployment } from './net'
import { fate } from './payouts'
import { pushTo } from './push'
import { sendWithSession } from './recurring'
import { encryptSecret } from './secrets'
import { readSession } from './state'
import { changeFeesOwed, event, explainChainError } from './wallet'

const MIN_SHARE = toUnits('0.01')

export const giveawayInput = z.object({
  asset: z.enum(['XLM', 'USDC']),
  share: amount,
  shares: z.number().int().min(2).max(100),
  note: z.string().trim().max(80).optional(),
  sessionSecret: z.string().regex(/^S[A-Z2-7]{55}$/),
})

interface Row {
  id: string
  address: string
  asset: 'XLM' | 'USDC'
  share: string
  shares: number
  note: string | null
  session_public: string
  session_secret_enc: string
  active: boolean
  ends_at: Date
  created_at: Date
}
interface Claim {
  id: string
  wallet: string
  status: 'sending' | 'sent'
  hash: string | null
  max_time: string | null
  at: Date
}

function netOf(ctx: Ctx) {
  const n = stellarNet(ctx)
  if (!n) throw unavailable('Stellar is not configured.')
  return n
}
const find = async (ctx: Ctx, id: string) => (await ctx.db.query<Row>('select * from giveaways where id = $1', [id])).rows[0] ?? null
const taken = async (ctx: Ctx, id: string) => Number((await ctx.db.query<{ n: string }>('select count(*) as n from giveaway_claims where giveaway_id = $1', [id])).rows[0]!.n)

/** Stores a giveaway once its key really is on the wallet, for exactly this total and nothing more. */
export async function createGiveaway(ctx: Ctx, address: string, i: z.infer<typeof giveawayInput>, ipHash?: string) {
  const n = netOf(ctx)
  const units = toUnits(i.share)
  if (units < MIN_SHARE) throw bad(`Each person must get at least 0.01 ${i.asset}.`)
  const kp = Keypair.fromSecret(i.sessionSecret)
  const s = await readSession(n, address, kp.rawPublicKey())
  if (!s) throw bad('Approve the giveaway in your wallet first.')
  if (s.token !== tokenOf(n, i.asset).contract || s.recipient) throw bad('That approval is for something else.')
  if (BigInt(s.limit) !== units * BigInt(i.shares) || BigInt(s.spent) !== 0n) throw bad('That approval is for another amount.')
  const id = randomToken(12)
  // The same key again is a repeat of the same request (a lost answer): give back the giveaway it made.
  const { rows } = await ctx.db.query<{ id: string; address: string }>(
    `insert into giveaways (id, address, asset, share, shares, note, session_public, session_secret_enc, ends_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (session_public) do update set session_public = excluded.session_public returning id, address`,
    [id, address, i.asset, i.share, i.shares, i.note || null, kp.publicKey(), encryptSecret(ctx, i.sessionSecret), new Date(s.expiresAt * 1000)],
  )
  if (rows[0]!.address !== address) throw bad('That approval is for something else.')
  if (rows[0]!.id === id) await event(ctx, { address, kind: 'session', title: `Giveaway made: ${i.shares} people, ${i.share} ${i.asset} each`, detail: { giveawayId: id, sessionKey: kp.publicKey() }, ipHash })
  return { id: rows[0]!.id, endsAt: new Date(s.expiresAt * 1000).toISOString() }
}

/** For whoever opens the link. */
export async function publicGiveaway(ctx: Ctx, id: string) {
  const g = await find(ctx, id)
  if (!g) throw notFound('This giveaway link is not valid.')
  const used = await taken(ctx, id)
  const name = (await ctx.db.query<{ name: string }>(`select name from stellar_usernames where address = $1 and ${live()} limit 1`, [g.address])).rows[0]?.name
  return {
    state: used >= g.shares ? ('claimed' as const) : !g.active ? ('cancelled' as const) : g.ends_at <= new Date() ? ('expired' as const) : ('open' as const),
    asset: g.asset,
    amount: g.share,
    shares: g.shares,
    left: Math.max(0, g.shares - used),
    note: g.note,
    from: name ? `${name}@klyro` : null,
    expiresAt: Math.floor(g.ends_at.getTime() / 1000),
  }
}

/** Marks a share as paid and writes it in the giver's history with its fee, once, whoever finds out first. */
async function paid(ctx: Ctx, claim: string, hash: string) {
  const { rows } = await ctx.db.query<{ giveaway_id: string; wallet: string }>(`update giveaway_claims set status = 'sent', hash = $2 where id = $1 and status = 'sending' returning giveaway_id, wallet`, [claim, hash])
  if (!rows[0]) return
  const g = (await find(ctx, rows[0].giveaway_id))!
  const action = { type: 'transfer' as const, asset: g.asset, to: rows[0].wallet, amount: g.share }
  await event(ctx, { address: g.address, kind: 'transfer', title: `Sent ${g.share} ${g.asset} (giveaway)`, detail: { action, counterparties: [rows[0].wallet], giveawayId: g.id, feeMode: 'later', feeUsdc: String(ctx.cfg.RUN_FEE_USDC) }, txHash: hash })
  await changeFeesOwed(ctx, g.address, toUnits(String(ctx.cfg.RUN_FEE_USDC)))
  const used = await taken(ctx, g.id)
  if (used === 1 || used === g.shares)
    await pushTo(ctx, g.address, { title: used === 1 ? 'First share claimed' : 'Your giveaway is finished', body: `${used} of ${g.shares} shares taken.`, url: '/app/pay?mode=link', tag: `giveaway-${g.id}`, ttl: 86_400 }).catch(() => {})
}

/** Finds out what became of a share whose answer was lost: paid, never paid (the share is free again), or not known yet. */
async function resolve(ctx: Ctx, n: StellarDeployment, c: Claim): Promise<'sent' | 'free' | 'unknown'> {
  if (c.status === 'sent') return 'sent'
  // Not signed yet: either another request is on it right now, or that one died before sending anything.
  if (!c.hash && Date.now() - c.at.getTime() < 180_000) return 'unknown'
  const f = await fate(ctx, n.name, { hash: c.hash, max_time: c.max_time })
  if (f === 'sent') await paid(ctx, c.id, c.hash!)
  if (f === 'dead') await ctx.db.query(`delete from giveaway_claims where id = $1 and status = 'sending' and hash is not distinct from $2`, [c.id, c.hash])
  return f === 'dead' ? 'free' : f
}

/** Every 5 minutes: settles shares whose answer was lost, so a share that was never paid is free again even if its person doesn't come back. */
export async function giveawayTick(ctx: Ctx) {
  const n = stellarNet(ctx)
  if (!n) return null
  const { rows } = await ctx.db.query<Claim>(`select * from giveaway_claims where status = 'sending' and at < now() - interval '5 minutes' order by at limit 50`)
  let settled = 0
  for (const c of rows) if ((await resolve(ctx, n, c).catch(() => 'unknown')) !== 'unknown') settled++
  return { settled }
}

const GONE = () => new ApiError(409, 'claimed', 'Every share of this giveaway is already taken.')
const WAIT = () => new ApiError(409, 'claim_pending', 'Your share is on its way. Check again in a minute.')

/** Pays one share to a Klyro wallet that is signed in. Asking again gives the same answer, never a second share. */
export async function claimGiveaway(ctx: Ctx, id: string, wallet: string) {
  const n = netOf(ctx)
  const g = await find(ctx, id)
  if (!g) throw notFound('This giveaway link is not valid.')
  if (g.address === wallet) throw bad('This is your own giveaway. Share the link with other people.', 'own_link')
  const answer = (hash: string | null) => ({ amount: g.share, asset: g.asset, hash })

  const mine = (await ctx.db.query<Claim>('select * from giveaway_claims where giveaway_id = $1 and wallet = $2', [id, wallet])).rows[0]
  if (mine) {
    const r = await resolve(ctx, n, mine)
    if (r === 'sent') return answer(mine.hash)
    if (r === 'unknown') throw WAIT()
  }
  if (!g.active) throw new ApiError(410, 'cancelled', 'The sender cancelled this giveaway.')
  if (g.ends_at <= new Date()) throw new ApiError(410, 'expired', 'This giveaway has ended.')
  await assertChainEnabled(ctx, 'stellar', n.name)
  await assertNotLocked(ctx, g.address)

  // The giveaway's row is locked while shares are counted, so the last share goes to one person.
  const db = await ctx.db.connect()
  let claim: string
  try {
    await db.query('begin')
    const open = await db.query('select 1 from giveaways where id = $1 and active for update', [id])
    if (!open.rowCount) throw new ApiError(410, 'cancelled', 'The sender cancelled this giveaway.')
    const { rows } = await db.query<{ id: string }>(
      `insert into giveaway_claims (giveaway_id, wallet) select $1, $2 where (select count(*) from giveaway_claims where giveaway_id = $1) < $3 on conflict (giveaway_id, wallet) do nothing returning id`,
      [id, wallet, g.shares],
    )
    if (!rows[0]) throw (await db.query('select 1 from giveaway_claims where giveaway_id = $1 and wallet = $2', [id, wallet])).rowCount ? WAIT() : GONE()
    claim = rows[0].id
    await db.query('commit')
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  } finally {
    db.release()
  }

  const action = { type: 'transfer' as const, asset: g.asset, to: wallet, amount: g.share }
  let hash: string
  try {
    // The hash is kept before the payment goes out, so a lost answer can be looked up.
    const sent = await sendWithSession(ctx, n, g.address, g.session_secret_enc, action, async (h, maxTime) => {
      await ctx.db.query('update giveaway_claims set hash = $2, max_time = $3 where id = $1', [claim, h, maxTime])
    })
    hash = sent.hash
  } catch (e) {
    const row = (await ctx.db.query<Claim>('select * from giveaway_claims where id = $1', [claim])).rows[0]!
    ctx.log.warn({ giveaway: id, hash: row.hash, err: (e as Error).message }, 'giveaway share failed')
    if (row.hash) {
      const r = await resolve(ctx, n, row)
      if (r === 'unknown') throw WAIT()
      if (r === 'sent') return answer(row.hash)
    } else await ctx.db.query('delete from giveaway_claims where id = $1', [claim])
    if (/balance/i.test(explainChainError((e as Error).message))) throw new ApiError(409, 'giver_short', 'The sender does not have enough left for this right now. Ask them to top up, then try again.')
    throw new ApiError(422, 'refused', 'The payment did not go through. Nothing was used up: try again.')
  }
  await paid(ctx, claim, hash)
  return answer(hash)
}

/** The wallet's own giveaways, newest first. */
export async function listGiveaways(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query<Row & { used: string }>(`select g.*, (select count(*) from giveaway_claims c where c.giveaway_id = g.id) as used from giveaways g where address = $1 order by created_at desc limit 20`, [address])
  return {
    items: rows.map((g) => {
      const used = Number(g.used)
      return {
        id: g.id,
        asset: g.asset,
        share: g.share,
        shares: g.shares,
        claimed: used,
        total: fromUnits(toUnits(g.share) * BigInt(g.shares)),
        note: g.note,
        sessionKey: g.session_public,
        state: used >= g.shares ? ('claimed' as const) : !g.active ? ('cancelled' as const) : g.ends_at <= new Date() ? ('expired' as const) : ('open' as const),
        endsAt: g.ends_at.toISOString(),
        at: g.created_at.toISOString(),
      }
    }),
  }
}

/** Stops a giveaway at once and forgets its key. The wallet then revokes the key on Stellar too. */
export async function stopGiveaway(ctx: Ctx, address: string, id: string, ipHash?: string) {
  const { rows } = await ctx.db.query<Row & { was: boolean }>(
    `update giveaways g set active = false, session_secret_enc = '' from (select id, active as was from giveaways where id = $1 for update) o where g.id = o.id and g.address = $2 returning g.*, o.was`,
    [id, address],
  )
  if (!rows[0]) return null
  if (rows[0].was) await event(ctx, { address, kind: 'session', title: 'Giveaway cancelled', detail: { giveawayId: id }, ipHash })
  const s = await readSession(netOf(ctx), address, StrKey.decodeEd25519PublicKey(rows[0].session_public)).catch(() => null)
  return { ok: true as const, sessionKey: rows[0].session_public, onChain: !!s }
}
