/**
 * service/stellar/buy.ts: which tokens a buyer can choose in "buy with naira". Catalog entries are real 1Click
 * tokens (fetched 2026-12-15). Ethereum, Base and Monad offer the native coin and USDC only: the two things
 * Klyro's EVM wallet can send.
 */
import { describe, expect, it, vi } from 'vitest'

const ME = '0x00000000000000000000000000000000000000aa'
const nets = [
  { id: 'ethereum', name: 'Ethereum', usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', native: { symbol: 'ETH' } },
  { id: 'base', name: 'Base', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', native: { symbol: 'ETH' } },
  { id: 'monad', name: 'Monad', usdc: '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', native: { symbol: 'MON' } },
]
const tok = (blockchain: string, symbol: string, contractAddress?: string, decimals = 18) => ({ assetId: `${blockchain}:${symbol}:${contractAddress ?? 'native'}`, blockchain, symbol, decimals, contractAddress, price: 1 })
const all = [
  tok('eth', 'ETH'),
  tok('eth', 'USDC', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 6),
  tok('eth', 'PEPE', '0x6982508145454ce325ddbe47a25d4ec3d2311933'),
  tok('base', 'ETH'),
  tok('base', 'USDC', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 6),
  tok('base', 'DEGEN', '0x4ed4e862860bed51a9570b96d89af5e1b0efefed'),
  tok('monad', 'MON'),
  tok('monad', 'USDC', '0x754704bc059f8c67012fed69bc8a327a5aafb603', 6),
  // A look-alike: the right symbol, a different contract.
  tok('monad', 'USDC', '0x0000000000000000000000000000000000000bad', 6),
  tok('arb', 'ETH'),
  tok('sol', 'SOL', undefined, 9),
  tok('sol', 'USDC', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 6),
  tok('sol', 'USDT', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 6),
]

vi.mock('../../src/service/stellar/bridge', async (orig) => ({ ...(await orig<typeof import('../../src/service/stellar/bridge')>()), bridgeOff: () => null, catalog: async () => ({ all }) }))
vi.mock('../../src/service/identity.service', () => ({ identityOf: async () => ({ id: 'i', publicKey: Buffer.alloc(33, 2) }) }))
vi.mock('../../src/gateway/sui', () => ({ suiNet: () => null }))
vi.mock('../../src/chains/adapters', () => ({ adapters: () => [] }))
vi.mock('../../src/gateway/evm-wallet', () => ({ evmNets: () => nets, evmNet: () => null, publicClient: () => ({}), walletAddressOf: () => ME }))
const { buyDestinations, routeCapNgn } = await import('../../src/service/stellar/buy')

let solana: string | null = null
const ctx = (cfg: Record<string, unknown> = {}) => ({ cfg: { EVM_WALLETS_ENABLED: true, STELLAR_NETWORK: 'mainnet', ...cfg }, db: { query: async (sql: string) => ({ rows: /sol_wallets/.test(sql) && solana ? [{ address: solana }] : [] }) }, log: { warn: () => {} } }) as never
const list = async (c = ctx()) => (await buyDestinations(c, 'GADDR')).map((d) => `${d.symbol} on ${d.chainName}`)

describe('buyDestinations on EVM', () => {
  it('offers the native coin and USDC on Ethereum, Base and Monad, to the wallet address', async () => {
    const d = await buyDestinations(ctx(), 'GADDR')
    expect(d.map((x) => `${x.symbol} on ${x.chainName}`)).toEqual(['ETH on Base', 'USDC on Base', 'ETH on Ethereum', 'USDC on Ethereum', 'MON on Monad', 'USDC on Monad'])
    expect(d.every((x) => x.recipient === ME)).toBe(true)
    expect(d.find((x) => x.symbol === 'MON')?.token).toBeNull()
    expect(d.find((x) => x.symbol === 'USDC' && x.chain === 'monad')?.token).toBe('0x754704bc059f8c67012fed69bc8a327a5aafb603')
  })
  it('leaves out tokens the wallet cannot send, look-alike USDC, and chains the wallet is not on', async () => {
    const l = await list()
    expect(l).not.toContain('PEPE on Ethereum')
    expect(l).not.toContain('DEGEN on Base')
    expect(l.filter((x) => x === 'USDC on Monad')).toHaveLength(1)
    expect(l.some((x) => x.includes('Arbitrum'))).toBe(false)
  })
  it('offers nothing on EVM when EVM wallets are off or the deployment is not mainnet', async () => {
    expect(await list(ctx({ EVM_WALLETS_ENABLED: false }))).toEqual([])
    expect(await list(ctx({ STELLAR_NETWORK: 'testnet' }))).toEqual([])
  })
})

describe('buyDestinations on Solana', () => {
  const on = { EVM_WALLETS_ENABLED: false, SOL_WALLETS_ENABLED: true, BTC_WALLETS_ENABLED: true }
  it('offers SOL and USDC, to the address made on the phone, and nothing its wallet cannot send', async () => {
    solana = 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS'
    const d = await buyDestinations(ctx(on), 'GADDR')
    expect(d.map((x) => [x.symbol, x.chain, x.token, x.recipient])).toEqual([['SOL', 'sol', null, solana], ['USDC', 'sol', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', solana]])
    // A new road in the app, so it is capped; what Connect apps settle in on Solana is not.
    const capped = ctx({ ...on, BUY_NEW_ROUTE_MAX_NGN: 100_000 })
    expect(routeCapNgn(capped, d[0]!)).toBe(100_000)
    expect(routeCapNgn(capped, { assetId: d[0]!.assetId, chain: 'sol' })).toBeNull()
    expect(await list(ctx({ ...on, SOL_WALLETS_ENABLED: false }))).toEqual([])
    solana = null
    expect(await list(ctx(on))).toEqual([])
  })
})
