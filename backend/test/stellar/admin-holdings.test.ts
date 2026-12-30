/** A person's page in admin lists every network Klyro runs, with their address on each, and no test networks. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { smartWalletAddress } from '../../src/gateway/evm'
import { walletBalances } from '../../src/service/admin/wallet-balances'
import { uncompressed } from '../../src/service/stellar/core'
import type { Ctx } from '../../src/configuration/context'
import { VirtualPasskey, closeCtx, testCtx } from '../helpers'

vi.mock('../../src/gateway/evm-wallet', async (orig) => ({ ...(await orig<object>()), balancesOn: async () => ({ native: 2n * 10n ** 18n, usdc: 3_500_000n, usdt: 1_250_000n }) }))
vi.mock('../../src/service/stellar/state', async (orig) => ({ ...(await orig<object>()), balancesOf: async () => ({ XLM: '10000000', USDC: '0' }) }))
vi.mock('../../src/gateway/chains', async (orig) => ({ ...(await orig<object>()), extraBalances: async () => [{ symbol: 'BTC', amount: 0.5, coingeckoId: 'bitcoin' }] }))
vi.mock('../../src/gateway/gno-transfer', async (orig) => ({ ...(await orig<object>()), ugnotOf: async () => 7_000_000n }))

const key = new VirtualPasskey()
const W = StrKey.encodeContract(Keypair.random().rawPublicKey())
const BTC = `bc1q${'q'.repeat(30)}${Date.now().toString().slice(-8).replace(/1/g, '2')}`
let ctx: Ctx
beforeAll(async () => {
  ctx = await testCtx({ STELLAR_NETWORK: 'mainnet', STELLAR_FACTORY_ID: 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE', STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), EVM_WALLET_NETWORKS: 'base,monad,injective' })
  await ctx.db.query('insert into stellar_accounts (address, network, public_key, credential_id) values ($1, $2, $3, $4)', [W, 'mainnet', Buffer.from(uncompressed(key.publicKey)), key.credentialId])
})
afterAll(async () => {
  for (const t of ['btc_wallets', 'gno_wallets']) await ctx.db.query(`delete from ${t} where identity_id = (select identity_id from stellar_accounts where address = $1)`, [W])
  await closeCtx(ctx)
})

it('shows Base, Monad and Injective at one address, and Bitcoin and Gno once their phone made them', async () => {
  const before = await walletBalances(ctx, W)
  const at = (rows: typeof before, name: string) => rows.find((r) => r.name === name)
  const evm = smartWalletAddress(key.publicKey)
  for (const [name, coin] of [['Base', 'ETH'], ['Monad', 'MON'], ['Injective', 'INJ']] as const) expect(at(before, name)).toMatchObject({ address: evm, assets: [{ asset: coin, amount: '2' }, { asset: 'USDC', amount: '3.5' }, ...(name === 'Injective' ? [] : [{ asset: 'USDT', amount: '1.25' }])] })
  expect(before.some((r) => /sepolia/i.test(r.name))).toBe(false)
  expect([at(before, 'Bitcoin')!.address, at(before, 'Gno.land')!.address]).toEqual([null, null])
  await ctx.db.query('insert into btc_wallets (identity_id, address) select identity_id, $2 from stellar_accounts where address = $1', [W, BTC])
  await ctx.db.query('insert into gno_wallets (identity_id, address) select identity_id, $2 from stellar_accounts where address = $1', [W, `g1${'q'.repeat(38)}`])
  const after = await walletBalances(ctx, W)
  expect(at(after, 'Bitcoin')).toMatchObject({ address: BTC, assets: [{ asset: 'BTC', amount: '0.5' }] })
  expect(at(after, 'Gno.land')!.assets).toEqual([{ asset: 'GNOT', amount: '7' }])
})
