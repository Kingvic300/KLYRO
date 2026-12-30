/** USDT on a Klyro ID: listed with its contract where the wallet holds it, never on a network without it, and what the bridge delivers can be told apart. */
import { describe, expect, it } from 'vitest'
import { EVM_USDT } from '@klyro/sdk/verify/evm'
import { SOL_USDT } from '../../src/gateway/solana-wallet'
import { idNetworks } from '../../src/service/ids/networks'
import { catalog } from '../../src/service/stellar/bridge'

const OLD_OPTIMISM = '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58'
const ctx = {
  cfg: { STELLAR_NETWORK: 'mainnet', ONECLICK_URL: 'http://oneclick.test', EVM_WALLETS_ENABLED: true, EVM_RELAYER_KEY: `0x${'11'.repeat(32)}`, EVM_PAYMASTER_OWNER: `0x${'22'.repeat(20)}`, EVM_WALLET_NETWORKS: 'base,monad,optimism,injective', SOL_WALLETS_ENABLED: true, BTC_WALLETS_ENABLED: true },
  log: { warn() {}, error() {}, info() {} },
  fetch: async () =>
    new Response(JSON.stringify([
      { assetId: 'op-usdt', blockchain: 'op', symbol: 'USDT', decimals: 6, price: 1, contractAddress: OLD_OPTIMISM },
      { assetId: 'sol-usdt', blockchain: 'sol', symbol: 'USDT', decimals: 6, price: 1, contractAddress: SOL_USDT },
    ])),
} as never
const on = (id: string) => idNetworks(ctx).find((n) => n.id === id)!

describe('a Klyro ID and USDT', () => {
  it('takes it on Base, Monad and Solana, naming the contract', () => {
    expect(on('base')).toMatchObject({ assets: ['USDC', 'USDT', 'ETH'], tokens: { USDT: EVM_USDT[8453] } })
    expect(on('monad')).toMatchObject({ assets: ['USDC', 'USDT', 'MON'], tokens: { USDT: EVM_USDT[143] } })
    expect(on('solana')).toMatchObject({ assets: ['USDC', 'USDT', 'SOL'], tokens: { USDT: SOL_USDT } })
  })
  it('does not on Injective, where the wallet has none', () => {
    expect(on('injective').assets).toEqual(['USDC', 'INJ'])
    expect(on('injective').tokens).not.toHaveProperty('USDT')
  })
  it('every token but the network’s own coin has a contract on an EVM network', () => {
    for (const n of idNetworks(ctx).filter((x) => x.chainId)) expect(n.assets.filter((a) => !n.tokens![a])).toHaveLength(1)
  })
  it('the bridge says which USDT it delivers: Optimism’s is not the one a wallet holds', async () => {
    const { destinations } = await catalog(ctx)
    expect(destinations.find((d) => d.chain === 'op')!.token).toBe(OLD_OPTIMISM)
    expect(on('optimism').tokens!.USDT!.toLowerCase()).not.toBe(OLD_OPTIMISM)
    expect(destinations.find((d) => d.chain === 'sol')!.token).toBe(on('solana').tokens!.USDT)
  })
})
