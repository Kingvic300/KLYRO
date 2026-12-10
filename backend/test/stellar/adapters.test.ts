/**
 * M-3: chain adapters, offline derivation and kill switches (src/chains, migration 054).
 *   EVM_LIVE=1 also checks the offline addresses against the live factories (Base, Base Sepolia, Stellar mainnet).
 */
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { p256 } from '@noble/curves/nist.js'
import { Account, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, rpc as srpc, scValToNative } from '@stellar/stellar-sdk'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { migrate } from '../../src/data/migrate'
import { adapters } from '../../src/chains/adapters'
import { forgetSwitches } from '../../src/chains/switches'
import { CB_FACTORY, getAddressCalldata, smartWalletAddress } from '../../src/gateway/evm'
import { accountAddressOffline, rpIdHash, type StellarNet } from '../../src/service/stellar/core'

const live = process.env.EVM_LIVE === '1'
// A fixed key: private scalar 7.
const sk = new Uint8Array(32)
sk[31] = 7
const PUB = p256.getPublicKey(sk, false)
/** Klyro's Stellar factory on mainnet. */
const FACTORY = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
const stellarMainnet = { passphrase: Networks.PUBLIC, factoryId: FACTORY, rpcUrl: 'https://mainnet.sorobanrpc.com' } as StellarNet

describe('offline derivation', () => {
  it('EVM: the Coinbase Smart Wallet address, as the factory computes it', () => {
    // Read from factory.getAddress on Base and Base Sepolia, 2026-12-10.
    expect(smartWalletAddress(PUB)).toBe('0xe2dcc0da583340dc84aae0d3d8c35d8becc2579e')
    // A compressed key gives the same address.
    expect(smartWalletAddress(p256.getPublicKey(sk, true))).toBe('0xe2dcc0da583340dc84aae0d3d8c35d8becc2579e')
  })

  it('Stellar: the account address, as the factory computes it', () => {
    // Read from address_of on the mainnet factory, 2026-12-10.
    expect(accountAddressOffline(stellarMainnet, PUB, 'klyro.app')).toBe('CDALWVRGQR4OKBKS7TJE6NGZRJ2ZVZJEF7EJ6M6BAKFGTYPKOQ6YPIDB')
    expect(accountAddressOffline(stellarMainnet, PUB, 'other.app')).not.toBe('CDALWVRGQR4OKBKS7TJE6NGZRJ2ZVZJEF7EJ6M6BAKFGTYPKOQ6YPIDB')
    expect(accountAddressOffline({ ...stellarMainnet, passphrase: Networks.TESTNET }, PUB, 'klyro.app')).not.toBe('CDALWVRGQR4OKBKS7TJE6NGZRJ2ZVZJEF7EJ6M6BAKFGTYPKOQ6YPIDB')
  })

  it.skipIf(!live)('matches the live factories for random keys', async () => {
    for (let i = 0; i < 3; i++) {
      const key = p256.getPublicKey(p256.utils.randomSecretKey(), false)
      for (const url of ['https://base-rpc.publicnode.com', 'https://sepolia.base.org']) {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: CB_FACTORY, data: getAddressCalldata(key) }, 'latest'] }) })
        expect('0x' + ((await r.json()) as { result: string }).result.slice(-40)).toBe(smartWalletAddress(key))
      }
      const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: '100', networkPassphrase: Networks.PUBLIC })
        .addOperation(new Contract(FACTORY).call('address_of', nativeToScVal(Buffer.from(key)), nativeToScVal(Buffer.from(rpIdHash('klyro.app')))))
        .setTimeout(60)
        .build()
      const sim = await new srpc.Server(stellarMainnet.rpcUrl).simulateTransaction(tx)
      if (srpc.Api.isSimulationError(sim)) throw new Error(sim.error)
      expect(scValToNative(sim.result!.retval)).toBe(accountAddressOffline(stellarMainnet, key, 'klyro.app'))
    }
  }, 60_000)
})

describe('adapters and kill switches', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  const staffToken = 'staff-' + 'k'.repeat(40)
  const call = async (method: string, path: string, body?: unknown, auth?: string) => {
    const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-test-ip': '10.9.9.9', ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json().catch(() => null)) as Record<string, any> }
  }

  beforeAll(async () => {
    ctx = await testCtx({ SUI_SPONSOR_SECRET: Ed25519Keypair.generate().getSecretKey(), SUI_NETWORK: 'testnet', STAFF_EMAILS: 'ops@example.com', STELLAR_NETWORK: 'testnet', STELLAR_FACTORY_ID: FACTORY, STELLAR_PAYMASTER_SECRET: Keypair.random().secret() })
    await migrate(ctx.db)
    app = createApp(ctx)
    await ctx.db.query('delete from chains')
    forgetSwitches()
    await ctx.redis.set(`adm:sess:${createHash('sha256').update(staffToken).digest('hex')}`, 'ops@example.com', 'EX', 300)
  })
  afterAll(async () => {
    if (ctx) {
      await ctx.db.query('delete from chains').catch(() => {})
      await closeCtx(ctx)
    }
  })

  it('profiles say what each chain can do today, and where it is enforced', () => {
    const all = adapters(ctx)
    const by = (chain: string) => all.filter((a) => a.chain === chain)
    expect(by('sui')).toHaveLength(1)
    expect(by('evm').map((a) => a.network)).toEqual(['base', 'base-sepolia'])
    expect(by('stellar').map((a) => a.network)).toEqual(['testnet'])
    expect(by('starknet')).toHaveLength(0) // not configured in tests
    const sui = by('sui')[0]!.profile
    expect(sui.controller).toBe('native_passkey')
    expect([sui.capabilities.multi_device, sui.capabilities.recovery, sui.capabilities.limits]).toEqual(['none', 'none', 'none'])
    for (const e of by('evm')) expect(e.profile.capabilities.send).toBe('none')
    for (const a of all.filter((x) => x.profile.controller === 'watch_only')) {
      expect(a.derive).toBeUndefined()
      expect(Object.keys(a.profile.capabilities)).toEqual(['tokens'])
    }
    for (const a of all) {
      expect(a.profile.pqSigning).toBe('none')
      // Nothing is claimed as tested where it is not available.
      for (const [cap, v] of Object.entries(a.profile.verified)) expect(a.profile.capabilities[cap as keyof typeof a.profile.capabilities], `${a.chain} ${cap} ${v}`).not.toBe('none')
    }
  })

  it('GET /v1/chains lists every chain, enabled', async () => {
    const r = await call('GET', '/v1/chains')
    expect(r.status).toBe(200)
    const sui = r.json.chains.find((c: { chain: string }) => c.chain === 'sui')
    expect(sui).toMatchObject({ network: 'testnet', controller: 'native_passkey', enabled: true, pausedReason: null })
    expect(r.json.chains.some((c: { chain: string }) => c.chain === 'bitcoin')).toBe(true)
  })

  it('only staff can pause a chain', async () => {
    expect((await call('POST', '/v1/admin/chains/sui/testnet', { enabled: false })).status).toBe(401)
    expect((await call('POST', '/v1/admin/chains/nope/testnet', { enabled: false }, staffToken)).status).toBe(404)
  })

  it('a paused chain refuses to prepare and submit; other chains carry on; resuming restores it', async () => {
    const pk = Buffer.from(p256.getPublicKey(p256.utils.randomSecretKey(), true)).toString('base64')
    const before = (await ctx.db.query<{ n: number }>(`select count(*)::int as n from audit_log where action like 'admin POST /v1/admin/chains%'`)).rows[0]!.n
    const off = await call('POST', '/v1/admin/chains/sui/testnet', { enabled: false, reason: 'RPC incident' }, staffToken)
    expect(off.status).toBe(200)
    expect(off.json).toMatchObject({ chain: 'sui', enabled: false, pausedReason: 'RPC incident' })

    const prep = await call('POST', '/v1/sui/prepare', { publicKey: pk, to: '0x' + '1'.repeat(64), asset: 'SUI', amount: '0.1' })
    expect(prep.status).toBe(503)
    expect(prep.json.error?.code ?? prep.json.code).toBe('chain_paused')
    const sub = await call('POST', '/v1/sui/submit', { id: 'x', publicKey: pk, assertion: { credentialId: 'c', authenticatorData: 'AA', clientDataJSON: 'AA', signature: 'AA' } })
    expect(sub.status).toBe(503)
    // Reading still works.
    expect((await call('GET', '/v1/chains')).json.chains.find((c: { chain: string }) => c.chain === 'sui').enabled).toBe(false)
    // The switch is in the audit log, with the reason.
    // Written just after the response (the interceptor's tap): wait for it briefly.
    let audits = { rows: [] as { actor: string; detail: Record<string, unknown> }[] }
    for (let t = 0; t < 40 && audits.rows.length <= before; t++) {
      audits = await ctx.db.query(`select actor, detail from audit_log where action like 'admin POST /v1/admin/chains%' order by id desc`)
      if (audits.rows.length <= before) await new Promise((r) => setTimeout(r, 50))
    }
    expect(audits.rows.length).toBe(before + 1)
    expect(audits.rows[0]).toMatchObject({ actor: 'staff:ops@example.com', detail: { enabled: false, reason: 'RPC incident' } })

    const on = await call('POST', '/v1/admin/chains/sui/testnet', { enabled: true }, staffToken)
    expect(on.json).toMatchObject({ enabled: true, pausedReason: null })
    const again = await call('POST', '/v1/sui/prepare', { publicKey: pk, to: '0x' + '1'.repeat(64), asset: 'SUI', amount: '0.1' })
    expect(again.json?.error?.code ?? again.json?.code).not.toBe('chain_paused')
  })

  it('a joint confirmation is refused whole, and kept, when one of its chains is paused', async () => {
    await ctx.redis.set('jn:jt1', JSON.stringify({ parts: [{ network: 'stellar', id: 'p1' }, { network: 'starknet', id: 'p2' }], hashes: ['AA', 'AA'], payload: 'AA' }), 'EX', 60)
    await call('POST', '/v1/admin/chains/stellar/testnet', { enabled: false }, staffToken)
    const r = await call('POST', '/v1/wallet/joint/submit', { id: 'jt1', publicKey: 'A'.repeat(44), assertion: { credentialId: 'c', authenticatorData: 'AA', clientDataJSON: 'AA', signature: 'AA' } })
    expect(r.status).toBe(503)
    expect(await ctx.redis.exists('jn:jt1')).toBe(1)
    await call('POST', '/v1/admin/chains/stellar/testnet', { enabled: true }, staffToken)
  })
})
