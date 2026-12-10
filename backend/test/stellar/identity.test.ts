/**
 * M-2: one identity per person, and its chain accounts (migrations 052, 053; service/identity.service.ts).
 * Runs on its own database (klyro_identity_test) so it can stop the migrations at 051, write data the
 * way the app did before, and check the backfill.
 */
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { loadConfig } from '../../src/configuration/config'
import { buildCtx } from '../../src/configuration/bootstrap'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { migrate } from '../../src/data/migrate'
import { suiAddress } from '../../src/gateway/sui'
import { smartWalletAddress } from '../../src/gateway/evm'
import { provision } from '../../src/service/identity.service'
import { VirtualPasskey } from '../virtual-passkey'

const BASE = process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test'
const DB = 'klyro_identity_test'
const URL_ = BASE.replace(/\/[^/]*$/, `/${DB}`)
const MIGRATIONS = join(import.meta.dirname, '../../migrations')

const key = () => Buffer.from(new VirtualPasskey().publicKey) // 65-byte uncompressed P-256
const addr = (c: string) => 'C' + c.repeat(55)

describe('identities and chain accounts', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  const oldKey = key()
  const evmCalls: string[] = []
  const deployedEvm = new Set<string>()
  const oldKey2 = key()

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: BASE })
    await admin.connect()
    await admin.query(`drop database if exists ${DB}`)
    await admin.query(`create database ${DB}`)
    await admin.end()

    // The schema as it was before M-2, with an account, two devices and a deployed Starknet account.
    const c = new pg.Client({ connectionString: URL_ })
    await c.connect()
    await c.query('create table schema_migrations (name text primary key, applied_at timestamptz not null default now())')
    for (const f of (await readdir(MIGRATIONS)).filter((f) => /^\d+_.*\.sql$/.test(f)).sort()) {
      if (f >= '052') break
      await c.query(await readFile(join(MIGRATIONS, f), 'utf8'))
      await c.query('insert into schema_migrations (name) values ($1)', [f])
    }
    await c.query(`insert into stellar_accounts (address, network, public_key, credential_id, created_at) values ($1, 'testnet', $2, 'cred-1', '2026-11-01T00:00:00Z')`, [addr('A'), oldKey])
    await c.query(`insert into stellar_devices (address, public_key, credential_id, label) values ($1, $2, 'cred-1', 'Phone'), ($1, $3, 'cred-2', 'Old laptop')`, [addr('A'), oldKey, oldKey2])
    await c.query(`update stellar_devices set removed_at = now() where public_key = $1`, [oldKey2])
    await c.query(`insert into starknet_accounts (address, network, wallet, public_key, rp_id, deployed_at) values ('0xabc', 'sepolia', $1, $2, 'klyro.app', now())`, [addr('A'), oldKey])
    await c.end()

    const cfg = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6391/12', WORKERS: '0', PAYMASTER_SIGNER: 'none', GUARDIAN_SIGNER: 'none', SUI_SPONSOR_SECRET: Ed25519Keypair.generate().getSecretKey(), SUI_NETWORK: 'testnet', DATABASE_URL: URL_ } as NodeJS.ProcessEnv)
    // EVM reads go to this stub, not a public RPC: no code anywhere until a test deploys one.
    const evmFetch = (async (_url: string, init?: { body?: string }) => {
      const b = JSON.parse(init?.body ?? '{}') as { method: string; params: [string] }
      evmCalls.push(b.method)
      const result = b.method === 'eth_getCode' ? (deployedEvm.has(b.params[0]) ? '0x6001' : '0x') : '0x0'
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }))
    }) as unknown as typeof fetch
    ctx = await buildCtx(cfg, { email: null, fetch: evmFetch })
    await migrate(ctx.db)
    app = createApp(ctx)
  })
  afterAll(async () => {
    await Promise.allSettled([ctx?.db.end(), ctx?.redis.quit()])
  })

  const q = async <T extends pg.QueryResultRow>(sql: string, args: unknown[] = []) => (await ctx.db.query<T>(sql, args)).rows

  it('backfills one identity per existing account, with its passkeys and chain accounts', async () => {
    const [a] = await q<{ identity_id: string }>('select identity_id from stellar_accounts where address = $1', [addr('A')])
    expect(a.identity_id).toMatch(/^[0-9a-f-]{36}$/)
    const [i] = await q<{ created_at: Date }>('select created_at from identities where id = $1', [a.identity_id])
    expect(i.created_at.toISOString()).toBe(new Date('2026-11-01T00:00:00Z').toISOString())
    const pks = await q<{ label: string; status: string; alg: number }>('select label, status, alg from identity_passkeys where identity_id = $1 order by label', [a.identity_id])
    expect(pks).toEqual([
      { label: 'Old laptop', status: 'revoked', alg: -7 },
      { label: 'Phone', status: 'active', alg: -7 },
    ])
    const chains = await q<{ chain: string; status: string; controller: string }>('select chain, status, controller from chain_accounts where identity_id = $1 order by chain', [a.identity_id])
    expect(chains).toEqual([
      { chain: 'starknet', status: 'active', controller: 'programmable_passkey' },
      { chain: 'stellar', status: 'registered', controller: 'programmable_passkey' },
    ])
    const keys = await q<{ chain: string; status: string }>(
      'select c.chain, k.status from chain_account_keys k join chain_accounts c on c.id = k.chain_account_id where c.identity_id = $1 order by c.chain, k.status',
      [a.identity_id],
    )
    expect(keys).toEqual([
      { chain: 'starknet', status: 'active' },
      { chain: 'stellar', status: 'active' },
      { chain: 'stellar', status: 'revoked' },
    ])
  })

  it('a sign-up makes exactly one identity, even when the insert is retried', async () => {
    const k = key()
    const insert = () => ctx.db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', $2, 'c') on conflict (address) do nothing`, [addr('B'), k])
    const before = (await q<{ n: number }>('select count(*)::int as n from identities'))[0].n
    await insert()
    await insert()
    expect((await q<{ n: number }>('select count(*)::int as n from identities'))[0].n).toBe(before + 1)
    const [c] = await q<{ status: string; address: string }>(`select c.status, c.address from chain_accounts c join stellar_accounts a on a.identity_id = c.identity_id where a.address = $1 and c.chain = 'stellar'`, [addr('B')])
    expect(c).toEqual({ status: 'registered', address: addr('B') })
  })

  it('device changes reach the passkey list and the Stellar account keys', async () => {
    const k2 = key()
    await ctx.db.query(`insert into stellar_devices (address, public_key, credential_id, label) values ($1, $2, 'c2', 'Laptop')`, [addr('B'), k2])
    const status = async () =>
      q<{ p: string; k: string }>(
        `select p.status as p, ck.status as k from identity_passkeys p
           join stellar_accounts a on a.identity_id = p.identity_id
           join chain_accounts c on c.identity_id = p.identity_id and c.chain = 'stellar'
           join chain_account_keys ck on ck.chain_account_id = c.id and ck.public_key = p.public_key
          where a.address = $1 and p.public_key = $2`,
        [addr('B'), k2],
      )
    expect(await status()).toEqual([{ p: 'active', k: 'active' }])
    await ctx.db.query('update stellar_devices set removed_at = now() where address = $1 and public_key = $2', [addr('B'), k2])
    expect(await status()).toEqual([{ p: 'revoked', k: 'revoked' }])
    // Re-added (the app's on-conflict update) comes back.
    await ctx.db.query(`insert into stellar_devices (address, public_key, credential_id, label) values ($1, $2, 'c2', 'Laptop again') on conflict (address, public_key) do update set label = excluded.label, removed_at = null`, [addr('B'), k2])
    expect(await status()).toEqual([{ p: 'active', k: 'active' }])
  })

  it('a Starknet account is registered, then active once deployed', async () => {
    await ctx.db.query(`insert into starknet_accounts (address, network, wallet, public_key, rp_id) values ('0xdef', 'sepolia', $1, $2, 'klyro.app')`, [addr('B'), key()])
    const row = async () => (await q<{ status: string }>(`select status from chain_accounts where chain = 'starknet' and address = '0xdef'`))[0]?.status
    expect(await row()).toBe('registered')
    await ctx.db.query(`update starknet_accounts set deployed_at = now() where address = '0xdef'`)
    expect(await row()).toBe('active')
  })

  it('provisions the Sui account from the creating passkey, once', async () => {
    const [a] = await q<{ public_key: Buffer }>('select public_key from stellar_accounts where address = $1', [addr('B')])
    await provision(ctx, addr('B'))
    await provision(ctx, addr('B'))
    const sui = await q<{ address: string; status: string; controller: string; network: string }>(
      `select c.address, c.status, c.controller, c.network from chain_accounts c join stellar_accounts a on a.identity_id = c.identity_id where a.address = $1 and c.chain = 'sui'`,
      [addr('B')],
    )
    expect(sui).toEqual([{ address: suiAddress(new Uint8Array(a.public_key)), status: 'active', controller: 'native_passkey', network: 'testnet' }])
  })

  it('GET /v1/me/accounts lists the identity and every chain account, for its owner only', async () => {
    const token = 'tok-' + 'x'.repeat(40)
    await ctx.redis.set(`st:tok:${createHash('sha256').update(token).digest('hex')}`, addr('B'), 'EX', 300)
    const r = await app.request('/v1/me/accounts', { headers: { authorization: `Bearer ${token}`, 'x-test-ip': '10.1.2.3' } })
    expect(r.status).toBe(200)
    const j = (await r.json()) as { identity: { id: string }; passkeys: { status: string; publicKey: string }[]; accounts: { chain: string; status: string; available: boolean; keys: { active: number } }[] }
    expect(j.identity.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(j.passkeys.every((p) => Buffer.from(p.publicKey, 'base64').length === 33)).toBe(true)
    expect(j.accounts.map((a) => [a.chain, a.status, a.available]).sort()).toEqual([
      ['evm', 'derived', true],
      ['evm', 'derived', true],
      ['starknet', 'active', false],
      ['stellar', 'registered', false],
      ['sui', 'active', true],
    ])
    expect(j.accounts.find((a) => a.chain === 'stellar')!.keys.active).toBe(2)
    expect((await app.request('/v1/me/accounts', { headers: { 'x-test-ip': '10.1.2.3' } })).status).toBe(401)
  })

  it('derives the EVM account offline and marks it active once code is deployed there', async () => {
    const [a] = await q<{ public_key: Buffer; identity_id: string }>('select public_key, identity_id from stellar_accounts where address = $1', [addr('B')])
    const rows = async () => q<{ network: string; address: string; status: string }>(`select network, address, status from chain_accounts where identity_id = $1 and chain = 'evm' order by network`, [a.identity_id])
    const evm = smartWalletAddress(new Uint8Array(a.public_key))
    expect(await rows()).toEqual([
      { network: 'base', address: evm, status: 'derived' },
      { network: 'base-sepolia', address: evm, status: 'derived' },
    ])
    expect(evmCalls.filter((m) => m === 'eth_getCode').length).toBe(2)
    // Checked at most once a minute: a second read asks nothing.
    const token = 'tok2-' + 'y'.repeat(40)
    await ctx.redis.set(`st:tok:${createHash('sha256').update(token).digest('hex')}`, addr('B'), 'EX', 300)
    await app.request('/v1/me/accounts', { headers: { authorization: `Bearer ${token}`, 'x-test-ip': '10.1.2.4' } })
    expect(evmCalls.filter((m) => m === 'eth_getCode').length).toBe(2)
    deployedEvm.add(evm)
    await ctx.db.query(`update chain_accounts set checked_at = now() - interval '2 minutes' where identity_id = $1 and chain = 'evm' and network = 'base'`, [a.identity_id])
    await app.request('/v1/me/accounts', { headers: { authorization: `Bearer ${token}`, 'x-test-ip': '10.1.2.4' } })
    expect((await rows()).map((r) => r.status)).toEqual(['active', 'derived'])
  })

  it('a paused chain shows as unavailable to its owner', async () => {
    await ctx.db.query(`insert into chains (chain, network, enabled, reason) values ('sui', 'testnet', false, 'incident')`)
    const { forgetSwitches } = await import('../../src/chains/switches')
    forgetSwitches()
    const token = 'tok3-' + 'z'.repeat(40)
    await ctx.redis.set(`st:tok:${createHash('sha256').update(token).digest('hex')}`, addr('B'), 'EX', 300)
    const j = (await (await app.request('/v1/me/accounts', { headers: { authorization: `Bearer ${token}`, 'x-test-ip': '10.1.2.5' } })).json()) as { accounts: { chain: string; available: boolean }[] }
    expect(j.accounts.find((a) => a.chain === 'sui')!.available).toBe(false)
    await ctx.db.query(`delete from chains`)
    forgetSwitches()
  })

  it('deleting the account deletes the identity and everything under it', async () => {
    const [a] = await q<{ identity_id: string }>('select identity_id from stellar_accounts where address = $1', [addr('B')])
    const c = await ctx.db.connect()
    try {
      // The order close.service uses.
      await c.query('begin')
      for (const sql of ['delete from starknet_accounts where wallet = $1', 'delete from stellar_devices where address = $1', 'delete from stellar_accounts where address = $1']) await c.query(sql, [addr('B')])
      await c.query('commit')
    } finally {
      c.release()
    }
    for (const t of ['identities where id', 'identity_passkeys where identity_id', 'chain_accounts where identity_id']) expect((await q(`select 1 from ${t} = $1`, [a.identity_id])).length).toBe(0)
    expect((await q('select 1 from chain_account_keys k left join chain_accounts c on c.id = k.chain_account_id where c.id is null')).length).toBe(0)
    // The other identity is untouched.
    expect((await q('select 1 from stellar_accounts where address = $1 and identity_id is not null', [addr('A')])).length).toBe(1)
  })
})
