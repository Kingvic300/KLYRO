/**
 * Who holds which Klyro ID. Every way a name changes hands goes through here (claim, change, buy, give up, account
 * deletion), under a lock on the name, and writes one line to the append-only username_events.
 *
 * A name that is changed or given up is held for HOLD_DAYS: nobody else can take it, so money sent to it by someone
 * who remembers it cannot land with a stranger. A changed name keeps paying its owner during that time.
 */
import type { Pool, PoolClient } from 'pg'
import type { Ctx } from '../../configuration/context'
import { ApiError } from '../../exception/errors'
import { event } from '../stellar/events'
import { fullId, look, type Tier } from './names'

export const GRACE_DAYS = 7
export const HOLD_DAYS = 90
/** Free claims and changes one wallet may make in 30 days: the first name, and one change of mind. */
export const CLAIMS_PER_30_DAYS = 2

/** SQL for "answers to payments": not suspended, and not past its end plus the grace period. `t` is the table's alias. */
export const live = (t = '') => {
  const p = t ? `${t}.` : ''
  return `(${p}status = 'active' and ${p}expires_at + interval '${GRACE_DAYS} days' > now())`
}

type Db = Pick<Pool, 'query'> | PoolClient
const LOOK = (col: string) => `translate(${col}, '01_', 'ol')`

/** The wallet a name pays now. `was`: the name typed is an earlier one of that wallet's. */
export async function findName(db: Db, name: string): Promise<{ name: string; address: string; was?: string } | null> {
  const row = (await db.query(`select name, address from stellar_usernames where name = $1 and ${live()}`, [name])).rows[0]
  if (row) return { name: row.name, address: row.address }
  const moved = (
    await db.query(`select u.name, u.address from username_holds h join stellar_usernames u on u.address = h.address and ${live('u')} where h.name = $1 and h.forwards and h.until > now()`, [name])
  ).rows[0]
  return moved ? { name: moved.name, address: moved.address, was: name } : null
}

/** Why `address` cannot have `name`, or null when it can. */
export async function blocked(db: Db, name: string, address: string): Promise<string | null> {
  const { rows } = await db.query(
    `select name, status, expires_at + interval '${GRACE_DAYS} days' > now() as current from stellar_usernames where ${LOOK('name')} = $1 and address <> $2`,
    [look(name), address],
  )
  if (rows.some((r) => r.name === name && (r.current || r.status === 'suspended'))) return 'Someone already has that ID.'
  if (rows.some((r) => r.name !== name && r.current)) return 'That is too close to someone else’s ID. Pick one that can’t be mixed up with it.'
  const held = await db.query(`select 1 from username_holds where ${LOOK('name')} = $1 and until > now() and address is distinct from $2`, [look(name), address])
  if (held.rowCount) return 'That ID was used recently, so it is held for now to protect payments to its last owner.'
  const paying = await db.query(
    `select 1 from username_orders o join payment_requests p on p.id = o.request_id
      where ${LOOK('o.name')} = $1 and o.address <> $2 and o.status = 'awaiting_payment' and p.status in ('open', 'pending') and p.expires_at > now()`,
    [look(name), address],
  )
  if (paying.rowCount) return 'Someone is buying that ID right now. Try again in half an hour.'
  return null
}

export interface Assign {
  address: string
  name: string
  tier: Tier
  /** Null: never runs out. */
  months: number | null
  renewalUsdc: string | null
  networks?: string[]
  action: 'claimed' | 'changed' | 'bought'
  ipHash?: string
}

/** Runs `fn` in a transaction. */
export async function tx<T>(ctx: Ctx, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await ctx.db.connect()
  try {
    await db.query('begin')
    const r = await fn(db)
    await db.query('commit')
    return r
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  } finally {
    db.release()
  }
}

/** One change at a time for a wallet, then for a name (and its look-alikes). Always in this order. */
export async function lock(db: PoolClient, address: string, name?: string) {
  await db.query(`select pg_advisory_xact_lock(hashtext('id:w:' || $1))`, [address])
  if (name) await db.query(`select pg_advisory_xact_lock(hashtext('id:n:' || $1))`, [look(name)])
}

const log = (db: Db, e: { address: string; name: string; action: string; detail?: unknown; staff?: string; ipHash?: string }) =>
  db.query('insert into username_events (address, name, action, detail, by_staff, ip_hash) values ($1, $2, $3, $4, $5, $6)', [e.address, e.name, e.action, e.detail === undefined ? null : JSON.stringify(e.detail), e.staff ?? null, e.ipHash ?? null])
export { log as logName }

const hold = (db: Db, name: string, address: string, forwards: boolean) =>
  db.query(
    `insert into username_holds (name, address, forwards, until) values ($1, $2, $3, now() + interval '${HOLD_DAYS} days')
     on conflict (name) do update set address = excluded.address, forwards = excluded.forwards, until = excluded.until, created_at = now()`,
    [name, address, forwards],
  )

/** Gives `name` to a wallet, in place of the one it has. Call inside tx() after lock(). Throws 409 when it can't have it. */
export async function assign(db: PoolClient, a: Assign) {
  const why = await blocked(db, a.name, a.address)
  if (why) throw new ApiError(409, 'username_taken', why)
  const prev = (await db.query<{ id: string; name: string; networks: string[]; link_open: boolean; status: string; live: boolean }>(`select id, name, networks, link_open, status, ${live()} as live from stellar_usernames where address = $1 for update`, [a.address])).rows[0]
  if (prev?.status === 'suspended') throw new ApiError(403, 'id_suspended', 'Your Klyro ID is suspended. Write to support to sort it out.')
  await db.query('delete from stellar_usernames where address = $1 or name = $2', [a.address, a.name])
  if (prev?.live && prev.name !== a.name) await hold(db, prev.name, a.address, true)
  await db.query('delete from username_holds where name = $1', [a.name])
  await db.query(
    `insert into stellar_usernames (name, address, tier, renewal_usdc, networks, expires_at, id, link_open)
     values ($1, $2, $3, $4, $5, case when $6::int is null then 'infinity'::timestamptz else now() + make_interval(months => $6::int) end, coalesce($7::uuid, gen_random_uuid()), $8)`,
    [a.name, a.address, a.tier, a.renewalUsdc, a.networks ?? prev?.networks ?? ['stellar'], a.months, prev?.id ?? null, prev?.link_open ?? false],
  )
  await log(db, { address: a.address, name: a.name, action: a.action, detail: { from: prev?.name ?? null, tier: a.tier, months: a.months }, ipHash: a.ipHash })
  return { previous: prev && prev.name !== a.name ? prev.name : null }
}

/** Free claims and changes this wallet can still make in the last 30 days' window. */
export async function claimsLeft(db: Db, address: string) {
  const n = (await db.query<{ n: number }>(`select count(*)::int as n from username_events where address = $1 and action in ('claimed', 'changed') and at > now() - interval '30 days'`, [address])).rows[0]!.n
  return Math.max(0, CLAIMS_PER_30_DAYS - n)
}

/** Takes a standard ID, or changes to one. */
export async function claim(ctx: Ctx, a: { address: string; name: string; networks?: string[]; ipHash?: string }) {
  const r = await tx(ctx, async (db) => {
    await lock(db, a.address, a.name)
    const mine = (await db.query<{ name: string }>('select name from stellar_usernames where address = $1', [a.address])).rows[0]
    if (mine?.name === a.name) throw new ApiError(409, 'already_yours', `${fullId(a.name)} is already yours.`)
    if (!(await claimsLeft(db, a.address))) throw new ApiError(429, 'too_many_changes', 'You have already picked an ID twice in the last 30 days. Try again later.')
    return assign(db, { ...a, tier: 'standard', months: null, renewalUsdc: null, action: mine ? 'changed' : 'claimed' })
  })
  await event(ctx, { address: a.address, kind: 'username', title: r.previous ? `ID changed from ${fullId(r.previous)} to ${fullId(a.name)}` : `${fullId(a.name)} is your Klyro ID`, ipHash: a.ipHash })
  return r
}

/** Gives the name up. It stops paying at once and is held, for its last owner only. */
export async function release(ctx: Ctx, address: string, ipHash?: string) {
  const name = await tx(ctx, async (db) => {
    await lock(db, address)
    const row = (await db.query<{ name: string }>(`delete from stellar_usernames where address = $1 and status = 'active' returning name`, [address])).rows[0]
    // Earlier names stop forwarding too: there is no name left for them to stand for.
    await db.query('update username_holds set forwards = false where address = $1', [address])
    if (!row) return null
    await hold(db, row.name, address, false)
    await log(db, { address, name: row.name, action: 'released', ipHash })
    return row.name
  })
  if (name) await event(ctx, { address, kind: 'username', title: `You gave up ${fullId(name)}`, ipHash })
  return name
}

/** Part of deleting an account: the name goes, and stays held with nobody's address on it. A suspension outlives the account. */
export async function closeName(db: PoolClient, address: string) {
  const row = (await db.query<{ name: string }>(`delete from stellar_usernames where address = $1 and status = 'active' returning name`, [address])).rows[0]
  if (row) await hold(db, row.name, address, false)
  await db.query('update username_holds set address = null, forwards = false where address = $1', [address])
}
