/**
 * A new wallet is created on Stellar only with its first payment. Until then its accounts on Sui and the EVM networks come
 * from the passkey it was made with, on the server and on the device alike; a wallet that was ever on Stellar never does.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { p256 } from '@noble/curves/nist.js'
import { StrKey } from '@stellar/stellar-sdk'
import { checkSuiAccount, suiMultisig, walletPasskeysOnChain } from '@klyro/sdk/verify/sui'
import { createDb } from '../../src/data/db'
import type { Ctx } from '../../src/configuration/context'

const getContractInstance = vi.fn()
vi.mock('../../src/service/stellar/core', async (orig) => ({ ...(await orig<object>()), server: () => ({ getContractInstance }) }))
vi.mock('../../src/service/stellar/net', async (orig) => ({ ...(await orig<object>()), stellarNet: () => ({ name: 'testnet' }) }))
const { walletKeys } = await import('../../src/service/stellar/state')
const { walletPlan } = await import('../../src/service/sui/home')

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test', 2)
const ctx = { db } as unknown as Ctx
const n = { name: 'testnet' } as never
const W = StrKey.encodeContract(Buffer.alloc(32, 77))
const key = () => p256.getPublicKey(p256.utils.randomSecretKey(), false)
const mine = key()
const clear = async () => {
  await db.query('delete from stellar_events where address = $1', [W])
  await db.query('delete from stellar_accounts where address = $1', [W])
}
const device = (k: Uint8Array) => db.query(`insert into stellar_devices (address, public_key, credential_id, label) values ($1, $2, 'c', 'Phone')`, [W, Buffer.from(k)])

beforeAll(clear)
beforeEach(async () => {
  await clear()
  getContractInstance.mockReset().mockRejectedValue({ code: 404 })
  await db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', $2, 'c')`, [W, Buffer.from(mine)])
  await device(mine)
})
afterAll(async () => {
  await clear()
  await db.end()
})

describe('a wallet that is not on Stellar yet', () => {
  it('is controlled by the passkey it was made with', async () => {
    expect((await walletKeys(ctx, n, W)).passkeys).toEqual([Buffer.from(mine).toString('base64')])
  })
  it('has the same Sui address on the server and on the device', async () => {
    const none = (async () => ({ json: async () => ({ result: { entries: [] } }) })) as unknown as typeof fetch
    const onDevice = await checkSuiAccount({ wallet: W, myPublicKey: mine, rpcs: ['x'], fetcher: none })
    expect((await walletPlan(ctx, W))!.address).toBe(onDevice)
    expect(onDevice).toBe(suiMultisig([mine]).address)
    expect(await walletPasskeysOnChain(W, ['x'], none, mine)).toEqual([mine])
    expect(await walletPasskeysOnChain(W, ['x'], none)).toEqual([])
  })
  it('is not assumed when a node does not answer', async () => {
    const down = (async () => { throw new Error('down') }) as unknown as typeof fetch
    await expect(walletPasskeysOnChain(W, ['x'], down, mine)).rejects.toThrow(/could not read/)
    getContractInstance.mockRejectedValue(new Error('busy'))
    await expect(walletKeys(ctx, n, W)).rejects.toThrow(/busy/)
  })
})

describe('a wallet that has been on Stellar', () => {
  it('never falls back to its first passkey', async () => {
    await db.query(`insert into stellar_events (address, kind, title, tx_hash) values ($1, 'account', 'Account activated on Stellar', 'h')`, [W])
    expect((await walletKeys(ctx, n, W)).passkeys).toEqual([])
  })
  it('nor when its passkeys changed', async () => {
    await device(key())
    expect((await walletKeys(ctx, n, W)).passkeys).toEqual([])
  })
})
