/** Backup passkeys on Bitcoin and Gno: who may save a copy, for whom, and who is ever given one. */
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { passkeyVaultMessage } from '../../src/service/passkey-vault.service'
import { uncompressed } from '../../src/service/stellar/core'
import { sha256 } from '../../src/utils/encoding'
import { ORIGIN, VirtualPasskey, closeCtx, testCtx } from '../helpers'

const chain = vi.hoisted(() => ({ passkeys: [] as string[] }))
vi.mock('../../src/service/stellar/state', async (orig) => ({ ...(await orig<object>()), readKeys: async () => ({ passkeys: chain.passkeys, recoveryConfig: null }) }))

const ENV = { STELLAR_NETWORK: 'testnet', STELLAR_FACTORY_ID: 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE', STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), STELLAR_RPC_URL: 'http://127.0.0.1:9' }
const W = StrKey.encodeContract(Keypair.random().rawPublicKey())
const [phone, backup, stranger] = [new VirtualPasskey(), new VirtualPasskey(), new VirtualPasskey()]
const full = (k: VirtualPasskey) => Buffer.from(uncompressed(k.publicKey)).toString('base64')
const short = (k: VirtualPasskey) => Buffer.from(k.publicKey).toString('base64')

let ctx: Ctx
let app: ReturnType<typeof createApp>
const req = (method: string, body?: unknown) =>
  app.request(`/v1/stellar/accounts/${W}/passkey-vaults`, { method, headers: { origin: ORIGIN, 'x-test-ip': '10.9.1.1', 'content-type': 'application/json', authorization: 'Bearer pkvtok' }, body: body ? JSON.stringify(body) : undefined })
const save = (by: VirtualPasskey, forKey: string, over: Record<string, unknown> = {}) => {
  const v = { forKey, ciphertext: 'c'.repeat(40), btc: true, gno: false }
  const at = Date.now()
  return req('PUT', { ...v, at, publicKey: short(by), assertion: by.assert(sha256(passkeyVaultMessage(W, at, v))), ...over })
}
const list = async () => ((await (await req('GET')).json()) as { items: any[] }).items

beforeAll(async () => {
  ctx = await testCtx(ENV)
  app = createApp(ctx)
  await ctx.redis.set('st:tok:' + createHash('sha256').update('pkvtok').digest('hex'), W, 'EX', 600)
})
beforeEach(async () => {
  chain.passkeys = [full(phone), full(backup)]
  await ctx.db.query('delete from passkey_vaults where wallet = $1', [W])
})
afterAll(async () => {
  if (!ctx) return
  await ctx.db.query('delete from passkey_vaults where wallet = $1', [W])
  await app.close()
  await closeCtx(ctx)
})

describe('backup passkey copies', () => {
  it('keeps a copy for another passkey of the wallet, whichever form its key comes in', async () => {
    const r = await save(phone, short(backup))
    expect(r.status).toBe(200)
    expect(await list()).toMatchObject([{ publicKey: full(backup), savedBy: full(phone), btc: true, gno: false }])
  })

  it('refuses a passkey that is not the wallet’s, to save or to save for', async () => {
    expect((await save(stranger, short(backup))).status).toBe(403)
    expect((await save(phone, short(stranger))).status).toBe(400)
    expect(await list()).toEqual([])
  })

  it('refuses a signature over anything else, or an old one', async () => {
    expect((await save(phone, short(backup), { ciphertext: 'x'.repeat(40) })).status).toBe(401)
    expect((await save(phone, short(backup), { gno: true })).status).toBe(401)
    expect((await save(phone, short(backup), { at: Date.now() - 600_000 })).status).toBe(400)
    expect(await list()).toEqual([])
  })

  it('gives nothing out for a removed passkey, and drops its copy at the next save', async () => {
    await save(phone, short(backup))
    chain.passkeys = [full(phone), full(stranger)]
    expect(await list()).toEqual([])
    expect((await save(phone, short(stranger))).status).toBe(200)
    expect((await ctx.db.query('select public_key from passkey_vaults where wallet = $1', [W])).rows).toEqual([{ public_key: full(stranger) }])
  })
})
