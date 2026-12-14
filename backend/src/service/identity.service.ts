/**
 * The Klyro identity and its chain accounts (docs/MULTICHAIN_PLAN.md §2 and §4, milestone M-2).
 *
 * Migrations 052 and 053 keep identities, passkeys, and the Stellar and Starknet chain accounts in step
 * with the tables the app already writes (by triggers). This service adds what SQL cannot do:
 *
 *   provision   derives chain accounts that need code to compute (Sui: blake2b of the passkey; EVM: CREATE2), one chain
 *               at a time, so one chain's failure never blocks another;
 *   refresh     checks on-chain whether a registered or derived account is deployed yet, throttled;
 *   accounts    the identity, its passkeys and every chain account, for GET /v1/me/accounts.
 *
 * Every chain is independent: an error is logged and recorded on that chain's row, never thrown to the
 * caller, so a Sui or RPC outage cannot fail sign-up or the account list.
 */
import { Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'
import { adapter, adapters } from '../chains/adapters'
import { switches } from '../chains/switches'

/** How often an account that is not yet live is checked on-chain, at most. */
const RECHECK_MS = 60_000

interface ChainRow {
  id: string
  chain: string
  network: string
  address: string
  controller: string
  status: string
  deployed_at: Date | null
  last_error: string | null
  checked_at: Date | null
  created_at: Date
  keys_active: number
  keys_revoked: number
}

/** The identity of a Stellar account (the address every existing API takes), or null. */
export async function identityOf(ctx: Ctx, address: string): Promise<{ id: string; publicKey: Buffer } | null> {
  const r = (await ctx.db.query<{ identity_id: string | null; public_key: Buffer }>('select identity_id, public_key from stellar_accounts where address = $1', [address])).rows[0]
  return r?.identity_id ? { id: r.identity_id, publicKey: r.public_key } : null
}

/**
 * Chains whose accounts Klyro derives in code (the others are recorded by triggers, migrations 052, 053).
 * Sui: the passkey the wallet was created with controls a native address (one key per address, T-2), so it
 * is live at once. EVM: the Coinbase Smart Wallet address, counterfactual until something deploys it.
 */
const DERIVED: Record<string, { status: 'active' | 'derived' }> = { sui: { status: 'active' }, evm: { status: 'derived' } }

/** Records the derived chain accounts for every chain this deployment runs. Idempotent; each chain on its own. */
export async function provision(ctx: Ctx, address: string): Promise<void> {
  const who = await identityOf(ctx, address)
  if (!who) return
  for (const a of adapters(ctx)) {
    const d = DERIVED[a.chain]
    if (!d || !a.derive) continue
    try {
      const addr = a.derive(new Uint8Array(who.publicKey), ctx.cfg.WEBAUTHN_RP_ID)
      const { rows } = await ctx.db.query<{ id: string }>(
        `insert into chain_accounts (identity_id, chain, network, address, controller, status, checked_at)
         values ($1, $2, $3, $4, $5, $6, case when $6 = 'active' then now() end)
         on conflict (identity_id, chain, network) do update set last_error = null, updated_at = now()
           where chain_accounts.last_error is not null
         returning id`,
        [who.id, a.chain, a.network, addr, a.profile.controller, d.status],
      )
      if (rows[0]) await ctx.db.query('insert into chain_account_keys (chain_account_id, public_key) values ($1, $2) on conflict do nothing', [rows[0].id, who.publicKey])
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message, address, chain: a.chain, network: a.network }, 'chain account not provisioned')
    }
  }
}

/** Checks accounts that are not live yet on-chain and marks deployed ones active. Errors leave the row as it was. */
async function refresh(ctx: Ctx, rows: ChainRow[]) {
  await Promise.all(
    rows.map(async (r) => {
      if (r.status !== 'registered' && r.status !== 'derived') return
      if (r.checked_at && Date.now() - r.checked_at.getTime() < RECHECK_MS) return
      const a = adapter(ctx, r.chain, r.network)
      if (!a?.deployed) return
      try {
        const live = await a.deployed(r.address)
        const { rows: out } = await ctx.db.query<{ status: string; deployed_at: Date | null; checked_at: Date }>(
          `update chain_accounts set checked_at = now(), status = case when $2 then 'active' else status end,
                  deployed_at = case when $2 then coalesce(deployed_at, now()) else deployed_at end, updated_at = now()
            where id = $1 and status in ('registered', 'derived') returning status, deployed_at, checked_at`,
          [r.id, live],
        )
        if (out[0]) Object.assign(r, out[0])
      } catch (e) {
        ctx.log.warn({ err: (e as Error).message, address: r.address }, 'deployment check failed')
      }
    }),
  )
}

/**
 * Records which passkeys each live account trusts, read from the chain itself (device fan-out, §2.2):
 * a device added on Stellar but not yet on Starknet shows as a different key count. At most once a
 * minute per account. A read error leaves the record as it was.
 */
async function syncKeys(ctx: Ctx, rows: ChainRow[]) {
  await Promise.all(
    rows.map(async (r) => {
      if (r.status !== 'active') return
      const a = adapter(ctx, r.chain, r.network)
      if (!a?.keys) return
      if ((await ctx.redis.set(`ck:${r.id}`, '1', 'EX', 60, 'NX')) !== 'OK') return
      try {
        const keys = await a.keys(r.address)
        if (!keys) return
        await ctx.db.query(
          `with onchain as (select unnest($2::bytea[]) as public_key),
                added as (insert into chain_account_keys (chain_account_id, public_key, status, updated_at)
                          select $1, public_key, 'active', now() from onchain
                          on conflict (chain_account_id, public_key) do update set status = 'active', updated_at = now()
                            where chain_account_keys.status <> 'active')
           update chain_account_keys set status = 'revoked', updated_at = now()
            where chain_account_id = $1 and status = 'active' and public_key <> all($2::bytea[])`,
          [r.id, keys],
        )
        const { rows: c } = await ctx.db.query<{ a: number; r: number }>(`select count(*) filter (where status = 'active')::int as a, count(*) filter (where status = 'revoked')::int as r from chain_account_keys where chain_account_id = $1`, [r.id])
        r.keys_active = c[0]!.a
        r.keys_revoked = c[0]!.r
      } catch (e) {
        ctx.log.warn({ err: (e as Error).message, address: r.address }, 'key check failed')
      }
    }),
  )
}

const b64 = (b: Buffer) => b.toString('base64')
/** The app keeps passkeys as compressed P-256 points (33 bytes). */
const compressed = (k: Buffer) => (k.length === 65 ? Buffer.concat([Buffer.from([k[64] & 1 ? 3 : 2]), k.subarray(1, 33)]) : k)

@Injectable()
export class IdentityService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** GET /v1/me/accounts: the signed-in identity, its passkeys and every chain account. */
  async accounts(address: string) {
    const ctx = this.ctx
    await provision(ctx, address)
    const who = await identityOf(ctx, address)
    if (!who) throw notFound('No Klyro identity for this account.')
    const [{ rows: [identity] }, { rows: passkeys }, { rows: chains }] = await Promise.all([
      ctx.db.query<{ id: string; status: string; created_at: Date }>('select id, status, created_at from identities where id = $1', [who.id]),
      ctx.db.query<{ public_key: Buffer; alg: number; credential_id: string | null; label: string; status: string; added_at: Date; revoked_at: Date | null; last_used_at: Date | null }>(
        'select public_key, alg, credential_id, label, status, added_at, revoked_at, last_used_at from identity_passkeys where identity_id = $1 order by added_at',
        [who.id],
      ),
      ctx.db.query<ChainRow>(
        `select c.id, c.chain, c.network, c.address, c.controller, c.status, c.deployed_at, c.last_error, c.checked_at, c.created_at,
                count(*) filter (where k.status = 'active')::int as keys_active, count(*) filter (where k.status = 'revoked')::int as keys_revoked
           from chain_accounts c left join chain_account_keys k on k.chain_account_id = c.id
          where c.identity_id = $1 group by c.id order by c.created_at, c.chain`,
        [who.id],
      ),
    ])
    await refresh(ctx, chains)
    await syncKeys(ctx, chains)
    const sw = await switches(ctx)
    const running = new Set(adapters(ctx).map((a) => `${a.chain}:${a.network}`))
    const enabled = (chain: string, network: string) => running.has(`${chain}:${network}`) && sw.get(`${chain}:${network}`)?.enabled !== false
    return {
      identity: { id: identity.id, status: identity.status, createdAt: identity.created_at },
      passkeys: passkeys.map((p) => ({ publicKey: b64(compressed(p.public_key)), alg: p.alg, credentialId: p.credential_id, label: p.label, status: p.status, addedAt: p.added_at, revokedAt: p.revoked_at, lastUsedAt: p.last_used_at })),
      accounts: chains.map((c) => ({
        chain: c.chain,
        network: c.network,
        address: c.address,
        controller: c.controller,
        status: c.status,
        deployedAt: c.deployed_at,
        keys: { active: c.keys_active, revoked: c.keys_revoked },
        /** False when this deployment does not run the chain now, or staff paused it: the address stays the user's. */
        available: enabled(c.chain, c.network),
        lastError: c.last_error,
      })),
    }
  }
}
