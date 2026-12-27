/** The treasury page lists the wallet behind Circle transfers on every network that is switched on, INJ included. */
import { expect, it, vi } from 'vitest'
import type { Ctx } from '../../src/configuration/context'

vi.mock('../../src/gateway/base', async (orig) => ({
  ...(await orig<object>()),
  evmWallet: (_c: unknown, chain: string) => ({
    address: '0x3333333333333333333333333333333333333333',
    ethBalance: async () => {
      if (chain === 'polygon') throw new Error('node is down')
      return 299_000_000_000_000_000n
    },
    usdcBalance: async () => 1_500_000n,
  }),
}))
vi.mock('../../src/service/stellar/net', async (orig) => ({ ...(await orig<object>()), stellarNet: () => null }))
vi.mock('../../src/gateway/sui', async (orig) => ({ ...(await orig<object>()), suiNet: () => null }))
vi.mock('../../src/service/starknet/net', async (orig) => ({ ...(await orig<object>()), starknetNet: () => null }))
vi.mock('../../src/gateway/evm-wallet', async (orig) => ({ ...(await orig<object>()), sponsor: () => null, evmNets: () => [] }))
const { holdings } = await import('../../src/service/admin/treasury')

it('shows INJ and USDC held on Injective, and says when a network cannot be read', async () => {
  const ctx = (on: boolean) => ({ cfg: { CCTP_ENABLED: on, CCTP_CHAINS: 'polygon,injective' } }) as unknown as Ctx
  const { items } = await holdings(ctx(true), [])
  expect(items.find((i) => i.chain === 'injective')).toMatchObject({ wallet: 'Circle relayer', assets: [{ asset: 'INJ', amount: '0.299' }, { asset: 'USDC', amount: '1.5' }] })
  expect(items.find((i) => i.chain === 'polygon')).toMatchObject({ assets: [], error: 'node is down' })
  expect((await holdings(ctx(false), [])).items).toEqual([])
})
