/**
 * Contacts, private to one account and synced across its devices.
 *
 * Sync: every write takes a new server sequence number. GET ?since=<cursor> returns every
 * row changed after it, including deletions (tombstones). ?updatedSince=<ISO time> works too.
 * Concurrency: updates and deletes carry the version the client last saw; a stale version
 * gets 409 edit_conflict with the current row, so no edit is silently overwritten.
 * Names: a contact saved from a .sol name keeps the address it resolved to. If the name later
 * points elsewhere, the contact is flagged (nameOwnerChanged); its address is never changed.
 * Chains: a contact is on one chain (default solana); its address must be valid there.
 */
import { EVM as EVM_NETS, EXTRA_CHAINS, EXTRA_FORMATS } from '../gateway/chains'
import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx, SessionInfo } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { isAddress } from '../utils/encoding'
import { ApiError, bad, notFound } from '../exception/errors'
import { tx } from '../data/db'
import { normalizeName, resolveName } from './names/names'
import { rateLimit } from '../utils/ratelimit'
import { recipientAddress } from './stellar/actions'

const MAX_CONTACTS = 1000
const PAID = `exists (select 1 from activity v where v.account_id = c.account_id and v.kind in ('transfer_sol','transfer_token') and v.detail->>'recipient' = c.address)`
const COLS = `c.id, c.name, c.chain, c.address, c.sol_name, c.note, c.version, c.sync_seq, c.created_at, c.updated_at, c.deleted_at, c.resolved_owner, c.name_owner_changed_to, ${PAID} as paid_before`

interface Row {
  id: string
  name: string
  chain: Chain
  address: string
  sol_name: string | null
  note: string | null
  version: number
  sync_seq: string
  created_at: Date
  updated_at: Date
  deleted_at: Date | null
  resolved_owner: string | null
  name_owner_changed_to: string | null
  paid_before: boolean
}

const view = (r: Row) => ({
  id: r.id,
  name: r.name,
  chain: r.chain,
  address: r.address,
  solName: r.sol_name,
  note: r.note,
  version: r.version,
  paidBefore: r.paid_before,
  nameOwnerChanged: r.name_owner_changed_to ? { savedOwner: r.address, currentOwner: r.name_owner_changed_to } : null,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  deleted: !!r.deleted_at,
  deletedAt: r.deleted_at?.toISOString() ?? null,
})

export const CHAINS = ['solana', 'stellar', 'ethereum', 'base', 'starknet', 'sui', ...EXTRA_CHAINS] as const
type Chain = (typeof CHAINS)[number]
const EVM = /^0x[0-9a-fA-F]{40}$/
/** Whether `a` is a valid address on `chain`. */
export function validOn(chain: Chain, a: string) {
  switch (chain) {
    case 'solana':
      return isAddress(a)
    case 'stellar':
      return recipientAddress.safeParse(a).success
    case 'ethereum':
    case 'base':
      return EVM.test(a)
    case 'sui':
      return /^0x[0-9a-fA-F]{64}$/.test(a)
    case 'starknet':
      return /^0x[0-9a-fA-F]{1,64}$/.test(a)
    default:
      return EXTRA_FORMATS[chain](a)
  }
}
const NAMES: Record<Chain, string> = { solana: 'Solana', stellar: 'Stellar', ethereum: 'Ethereum', base: 'Base', starknet: 'Starknet', sui: 'Sui', bitcoin: 'Bitcoin', tron: 'Tron', aptos: 'Aptos', ...Object.fromEntries(Object.entries(EVM_NETS).map(([k, v]) => [k, v.name])) } as Record<Chain, string>

export const uuid = z.string().uuid()
export const putSchema = z.object({
  name: z.string().trim().min(1).max(80),
  chain: z.enum(CHAINS).default('solana'),
  address: z.string().trim().max(100).optional(),
  solName: z.string().max(70).optional(),
  note: z.string().max(500).optional(),
  /** Version last seen by this device; omit (or 0) to create. */
  version: z.number().int().min(0).optional(),
})

export const listQuery = z.object({ since: z.string().regex(/^\d{1,18}$/).optional(), updatedSince: z.string().datetime({ offset: true }).optional(), checkNames: z.enum(['0', '1']).optional() })

@Injectable()
export class ContactsService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** Re-resolves saved .sol names (1 h cache) and flags owners that changed. */
  async checkNames(accountId: number) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query<{ id: string; sol_name: string; address: string }>(
      'select id, sol_name, address from contacts where account_id = $1 and sol_name is not null and deleted_at is null',
      [accountId],
    )
    for (const c of rows) {
      try {
        const res = await resolveName(ctx, c.sol_name)
        const changed = res.owner !== c.address ? (res.owner ?? 'unregistered') : null
        await ctx.db.query('update contacts set name_owner_changed_to = $3, name_checked_at = now() where account_id = $1 and id = $2', [accountId, c.id, changed])
      } catch {
        /* provider down: keep the previous flag */
      }
    }
  }

  async list(s: SessionInfo, q: z.infer<typeof listQuery>) {
    const ctx = this.ctx
    if (q.checkNames === '1') {
      await rateLimit(ctx.redis, `contacts-names:a${s.accountId}`, 6, 60)
      await this.checkNames(s.accountId)
    }
    const sync = q.since !== undefined || q.updatedSince !== undefined
    const { rows } = await ctx.db.query<Row>(
      `select ${COLS} from contacts c where c.account_id = $1
         and ($2::bigint is null or c.sync_seq > $2) and ($3::timestamptz is null or c.updated_at >= $3)
         and ($4 or c.deleted_at is null)
       order by c.sync_seq`,
      [s.accountId, q.since ?? null, q.updatedSince ?? null, sync],
    )
    const cursor = rows.length ? rows[rows.length - 1].sync_seq : (q.since ?? (await ctx.db.query('select coalesce(max(sync_seq),0) as m from contacts where account_id = $1', [s.accountId])).rows[0].m)
    return { contacts: rows.map(view), cursor: String(cursor) }
  }

  async export(s: SessionInfo) {
    const { rows } = await this.ctx.db.query<Row>(`select ${COLS} from contacts c where c.account_id = $1 and c.deleted_at is null order by c.created_at`, [s.accountId])
    return { exportedAt: new Date().toISOString(), account: s.address, network: s.network, contacts: rows.map(view) }
  }

  /** Creates (201) or updates (200) a contact. */
  async put(s: SessionInfo, rawId: string, b: z.infer<typeof putSchema>) {
    const ctx = this.ctx
    const id = uuid.safeParse(rawId)
    if (!id.success) throw bad('Contact ids are UUIDs.')
    if (b.address && !validOn(b.chain, b.address)) throw bad(`That is not a valid ${NAMES[b.chain]} address.`, 'invalid_address')
    if (b.solName && b.chain !== 'solana') throw bad('.sol names are Solana contacts.', 'invalid_address')
    let address = b.address
    let solName: string | null = null
    let resolvedOwner: string | null = null
    if (b.solName) {
      solName = `${normalizeName(b.solName)}.sol`
      const res = await resolveName(ctx, solName)
      if (!res.owner) throw bad(`${solName} is not registered.`, 'invalid_address')
      resolvedOwner = res.owner
      if (address && address !== res.owner) throw bad(`${solName} now points to ${res.owner}, not ${address}. Confirm the address and save again.`, 'invalid_address', { currentOwner: res.owner })
      address ??= res.owner
    }
    if (!address) throw bad('A contact needs an address or a .sol name.', 'invalid_address')

    const out = await tx(ctx.db, async (q) => {
      const cur = (await q.query<{ version: number; deleted_at: Date | null }>('select version, deleted_at from contacts where account_id = $1 and id = $2 for update', [s.accountId, id.data])).rows[0]
      if (!cur) {
        if (b.version) throw new ApiError(409, 'edit_conflict', 'This contact no longer exists on the server.')
        const n = (await q.query('select count(*)::int as n from contacts where account_id = $1 and deleted_at is null', [s.accountId])).rows[0].n
        if (n >= MAX_CONTACTS) throw bad(`At most ${MAX_CONTACTS} contacts.`)
        await q.query(
          `insert into contacts (account_id, id, name, address, sol_name, note, resolved_owner, chain) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [s.accountId, id.data, b.name, address, solName, b.note ?? null, resolvedOwner, b.chain],
        )
        return 201
      }
      if ((b.version ?? 0) !== cur.version) {
        const now = (await q.query<Row>(`select ${COLS} from contacts c where c.account_id = $1 and c.id = $2`, [s.accountId, id.data])).rows[0]
        throw new ApiError(409, 'edit_conflict', 'This contact was changed on another device. Review the latest version and save again.', { current: view(now) })
      }
      await q.query(
        `update contacts set name = $3, address = $4, sol_name = $5, note = $6, resolved_owner = $7, chain = $8, name_owner_changed_to = null,
                deleted_at = null, version = version + 1, sync_seq = nextval('contacts_sync_seq'), updated_at = now()
          where account_id = $1 and id = $2`,
        [s.accountId, id.data, b.name, address, solName, b.note ?? null, resolvedOwner, b.chain],
      )
      return 200
    })
    const row = (await ctx.db.query<Row>(`select ${COLS} from contacts c where c.account_id = $1 and c.id = $2`, [s.accountId, id.data])).rows[0]
    return { status: out, contact: view(row) }
  }

  async remove(s: SessionInfo, rawId: string, version: string | undefined) {
    const ctx = this.ctx
    const id = uuid.safeParse(rawId)
    if (!id.success) throw bad('Contact ids are UUIDs.')
    const { rows } = await ctx.db.query(
      `update contacts set deleted_at = now(), version = version + 1, sync_seq = nextval('contacts_sync_seq'), updated_at = now()
        where account_id = $1 and id = $2 and deleted_at is null and ($3::int is null or version = $3) returning version`,
      [s.accountId, id.data, version && /^\d+$/.test(version) ? Number(version) : null],
    )
    if (!rows[0]) {
      const exists = await ctx.db.query('select version, deleted_at from contacts where account_id = $1 and id = $2', [s.accountId, id.data])
      if (!exists.rowCount || exists.rows[0].deleted_at) throw notFound('No such contact.')
      throw new ApiError(409, 'edit_conflict', 'This contact was changed on another device.', { currentVersion: exists.rows[0].version })
    }
    return { ok: true, version: rows[0].version }
  }

  /** Deletes every contact (tombstones remain so other devices sync the deletion). */
  async removeAll(s: SessionInfo, confirm: string | undefined) {
    if (confirm !== 'all') throw bad('Pass ?confirm=all to delete every contact.')
    const res = await this.ctx.db.query(
      `update contacts set deleted_at = now(), version = version + 1, sync_seq = nextval('contacts_sync_seq'), updated_at = now() where account_id = $1 and deleted_at is null`,
      [s.accountId],
    )
    return { ok: true, deleted: res.rowCount }
  }
}
