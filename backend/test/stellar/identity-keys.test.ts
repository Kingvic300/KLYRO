/**
 * M-5 device fan-out: each live chain account's key record follows the keys the account trusts
 * on-chain (service/identity.service.ts syncKeys). The on-chain read is mocked; the database is real.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { closeCtx, testCtx, VirtualPasskey } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { migrate } from '../../src/data/migrate'

const onchain = { keys: [] as Buffer[], exists: true, fail: false, reads: 0 }
vi.mock('../../src/service/stellar/state', async (orig) => ({
  ...(await orig<typeof import('../../src/service/stellar/state')>()),
  readAccount: async () => {
    onchain.reads++
    if (onchain.fail) throw new Error('rpc down')
    return { exists: onchain.exists, passkeys: onchain.keys.map((k) => k.toString('base64')) }
  },
}))
const { IdentityService } = await import('../../src/service/identity.service')
/** EVM reads (the derived Base rows) get an empty answer instead of going to a public RPC. */
const noNetwork = (async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' }))) as unknown as typeof fetch

describe('chain account keys follow the chain', () => {
  let ctx: Ctx
  let svc: InstanceType<typeof IdentityService>
  const address = 'C' + 'K'.repeat(55)
  const first = Buffer.from(new VirtualPasskey().publicKey)
  const second = Buffer.from(new VirtualPasskey().publicKey)
  const keys = async () => {
    const stale = await ctx.redis.keys('ck:*')
    if (stale.length) await ctx.redis.del(...stale)
    const r = await svc.accounts(address)
    return r.accounts.find((a) => a.chain === 'stellar')!.keys
  }

  beforeAll(async () => {
    ctx = await testCtx({ STELLAR_NETWORK: 'testnet', STELLAR_FACTORY_ID: 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q', STELLAR_PAYMASTER_SECRET: Keypair.random().secret() }, { fetch: noNetwork })
    await migrate(ctx.db)
    await ctx.db.query('delete from stellar_accounts where address = $1', [address])
    await ctx.db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', $2, 'c1')`, [address, first])
    // Live already: the deployment check is not what this tests.
    await ctx.db.query(`update chain_accounts set status = 'active' where address = $1`, [address])
    svc = new IdentityService(ctx)
  })
  afterAll(async () => {
    if (ctx) {
      await ctx.db.query('delete from stellar_accounts where address = $1', [address]).catch(() => {})
      await closeCtx(ctx)
    }
  })

  it('a key added on-chain counts; one removed on-chain is revoked; re-added comes back', async () => {
    onchain.keys = [first]
    expect(await keys()).toEqual({ active: 1, revoked: 0 })
    onchain.keys = [first, second]
    expect(await keys()).toEqual({ active: 2, revoked: 0 })
    onchain.keys = [second]
    expect(await keys()).toEqual({ active: 1, revoked: 1 })
    onchain.keys = [first, second]
    expect(await keys()).toEqual({ active: 2, revoked: 0 })
  })

  it('reads the chain at most once a minute per account', async () => {
    await keys()
    const before = onchain.reads
    await svc.accounts(address)
    await svc.accounts(address)
    expect(onchain.reads).toBe(before)
  })

  it('a failed read, or an account not on-chain, leaves the record as it was', async () => {
    onchain.keys = [first]
    onchain.fail = true
    expect(await keys()).toEqual({ active: 2, revoked: 0 })
    onchain.fail = false
    onchain.exists = false
    await keys()
    // Read back from the database: the answer above was counted before the sync ran.
    const { rows } = await ctx.db.query<{ status: string }>(`select k.status from chain_account_keys k join chain_accounts c on c.id = k.chain_account_id where c.address = $1`, [address])
    expect(rows.map((r) => r.status).sort()).toEqual(['active', 'active'])
    onchain.exists = true
  })
})
