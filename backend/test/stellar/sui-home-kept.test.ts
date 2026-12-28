/** Which Sui address is the wallet's, and whose keys sign for it, as devices come and go. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { suiMultisig } from '@klyro/sdk/verify/sui'
import type { Ctx } from '../../src/configuration/context'
import { VirtualPasskey, closeCtx, testCtx } from '../helpers'

const chain = vi.hoisted(() => ({ passkeys: [] as string[], aliases: {} as Record<string, string[]>, money: {} as Record<string, string> }))
vi.mock('../../src/service/stellar/state', async (orig) => ({ ...(await orig<object>()), walletKeys: async () => ({ passkeys: chain.passkeys, recoveryConfig: null }) }))
vi.mock('../../src/service/stellar/net', async (orig) => ({ ...(await orig<object>()), stellarNet: () => ({}) }))
vi.mock('../../src/gateway/sui-alias', async (orig) => ({ ...(await orig<object>()), aliasesOf: async (_n: unknown, a: string) => chain.aliases[a] ?? null }))
vi.mock('../../src/gateway/sui', async (orig) => ({ ...(await orig<object>()), balances: async (_n: unknown, a: string) => ({ SUI: chain.money[a] ?? '0', USDC: '0' }) }))
const { suiHome, suiHomeView } = await import('../../src/service/sui/home')

const W = StrKey.encodeContract(Keypair.random().rawPublicKey())
const [a, b] = [new VirtualPasskey(), new VirtualPasskey()]
const key = (k: VirtualPasskey) => Buffer.from(k.publicKey).toString('base64')
const [A, AB, B] = [suiMultisig([a.publicKey]).address, suiMultisig([a.publicKey, b.publicKey]).address, suiMultisig([b.publicKey]).address]
const n = { name: 'devnet' } as any
let ctx: Ctx
const keep = (address: string) => ctx.db.query('insert into sui_homes (address, wallet, network) values ($1, $2, $3)', [address, W, 'devnet'])
const clean = async () => {
  for (const t of ['sui_homes', 'sui_accounts', 'sui_code_owners']) await ctx.db.query(`delete from ${t} where wallet = $1`, [W])
}

beforeAll(async () => {
  ctx = await testCtx({ SUI_KEEP_ADDRESS: '1' })
})
beforeEach(async () => {
  await clean()
  Object.assign(chain, { passkeys: [key(a)], aliases: {}, money: { [A]: '5' } })
  await suiHome(ctx, n, W)
  chain.passkeys = [key(a), key(b)]
})
afterAll(async () => {
  if (!ctx) return
  await clean()
  await closeCtx(ctx)
})

describe('the wallet’s Sui address', () => {
  it('offers to keep the old one after a device is added, in two approvals by an old device', async () => {
    const v = (await suiHomeView(ctx, n, W))!
    expect([v.address, v.keep]).toEqual([AB, { address: A, steps: 2, devices: [key(a)] }])
    await keep(A)
    chain.aliases[A] = [A]
    expect((await suiHomeView(ctx, n, W))!.keep).toMatchObject({ address: A, steps: 1 })
  })
  it('does not offer it once people have paid the new one', async () => {
    chain.money[AB] = '1'
    expect((await suiHomeView(ctx, n, W))!.keep).toBeNull()
  })
  it('stays the old one, signed for by both devices, once Sui says so', async () => {
    await keep(A)
    chain.aliases[A] = [AB]
    const h = (await suiHome(ctx, n, W))!
    expect([h.address, h.plan.devices.sort()]).toEqual([A, [key(a), key(b)].sort()])
    expect((await suiHomeView(ctx, n, W))!.keep).toBeNull()
  })
  it('is not the old one while anyone else signs for it too', async () => {
    await keep(A)
    chain.aliases[A] = [AB, B]
    expect((await suiHome(ctx, n, W))!.address).toBe(AB)
  })
  it('stays the wallet’s with its recovery code named there, which a later device change keeps', async () => {
    const code = `0x${'c'.repeat(64)}`
    await ctx.db.query('insert into sui_code_owners (address, wallet) values ($1, $2)', [code, W])
    await keep(A)
    chain.passkeys = [key(a)]
    chain.aliases[A] = [A, code]
    expect(await suiHomeView(ctx, n, W)).toMatchObject({ address: A, code, keep: null })
    chain.passkeys = [key(a), key(b)]
    expect((await suiHomeView(ctx, n, W))!.keep).toMatchObject({ address: A, steps: 1, devices: [key(a)] })
    chain.aliases[A] = [AB, code]
    expect(await suiHomeView(ctx, n, W)).toMatchObject({ address: A, code, keep: null })
  })
  it('says a revoked device still signs there until it is updated, and which keys can move the money', async () => {
    await suiHome(ctx, n, W) // seen with both devices, as it must be before both can sign
    await keep(A)
    chain.aliases[A] = [AB]
    chain.passkeys = [key(b)]
    const v = (await suiHomeView(ctx, n, W))!
    expect([v.address, v.keep?.address, v.keep?.steps]).toEqual([B, A, 1])
    expect(v.earlier.find((e) => e.address === A)).toMatchObject({ mover: 'device', plan: { devices: [key(a), key(b)].sort((x, y) => (Buffer.from(x, 'base64').toString('hex') < Buffer.from(y, 'base64').toString('hex') ? -1 : 1)) } })
  })
  it('signs with the keys Sui knows when a device was added and removed again', async () => {
    await suiHome(ctx, n, W) // seen with both devices, as it must be before both can sign
    await keep(A)
    chain.aliases[A] = [AB]
    chain.passkeys = [key(a)]
    const h = (await suiHome(ctx, n, W))!
    expect([h.address, h.plan.devices.length, h.now.devices.length]).toEqual([A, 2, 1])
    expect((await suiHomeView(ctx, n, W))!.keep).toMatchObject({ address: A, steps: 1 })
  })
})
