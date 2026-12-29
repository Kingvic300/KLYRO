/**
 * service/bridge.service.ts: a bridge paid from the wallet's Base or Monad account. 1Click gives a deposit address there, the wallet
 * sends its own USDC to it (the normal EVM send, with its limits), and a refund goes back to the same EVM wallet.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const oc = vi.fn()
const WALLET = 'CWALLET'
const EVM_HOME = '0x1111111111111111111111111111111111111111'
const DEPOSIT = '0x2222222222222222222222222222222222222222'
vi.mock('../../src/service/stellar/net', () => ({ stellarNet: () => ({ name: 'mainnet' }) }))
vi.mock('../../src/service/identity.service', () => ({ identityOf: async (_c: unknown, a: string) => (a === WALLET ? { id: 'i1', publicKey: Buffer.alloc(33, 2) } : null) }))
vi.mock('../../src/gateway/evm-wallet', () => ({ evmNet: (_c: unknown, id: string) => (['base', 'monad', 'ethereum', 'arbitrum'].includes(id) ? { id } : null), walletAddressOf: () => EVM_HOME }))
vi.mock('../../src/service/stellar/bridge', async (orig) => ({
  ...(await orig<typeof import('../../src/service/stellar/bridge')>()),
  bridgeOff: () => null,
  oc: (...a: unknown[]) => oc(...a),
  catalog: async () => ({
    origin: { XLM: null, USDC: null },
    destinations: [{ assetId: 'nep141:sol-usdc', chain: 'sol', chainName: 'Solana', symbol: 'USDC', decimals: 6 }, { assetId: 'arb-usdc', chain: 'arb', chainName: 'Arbitrum', symbol: 'USDC', decimals: 6 }],
    all: [
      { assetId: 'nep141:base-usdc', blockchain: 'base', symbol: 'USDC', decimals: 6 },
      { assetId: 'nep141:monad-usdc', blockchain: 'monad', symbol: 'USDC', decimals: 6 },
      { assetId: 'eth-eth', blockchain: 'eth', symbol: 'ETH', decimals: 18 },
      { assetId: 'arb-usdc', blockchain: 'arb', symbol: 'USDC', decimals: 6 },
      { assetId: 'op-eth', blockchain: 'op', symbol: 'ETH', decimals: 18 },
      { assetId: 'monad-mon', blockchain: 'monad', symbol: 'MON', decimals: 18 },
    ],
  }),
}))
const { BridgeService } = await import('../../src/service/bridge.service')

const inserts: unknown[][] = []
const ctx = {
  cfg: { STELLAR_NETWORK: 'mainnet', EVM_WALLETS_ENABLED: true },
  redis: { multi: () => ({ incr: () => ({ expire: () => ({ ttl: () => ({ exec: async () => [[null, 1], [null, 1], [null, 100]] }) }) }) }) },
  db: {
    query: async (sql: string, args: unknown[]) => {
      if (/insert into bridge_orders/.test(sql)) {
        inserts.push(args)
        return { rows: [{ id: args[0], address: args[1], origin_chain: 'base', asset: 'USDC', amount_in: args[4], dest_chain: 'sol', dest_symbol: 'USDC', recipient: args[8], deposit_address: DEPOSIT, status: 'awaiting_deposit', amount_out: '4900000', min_amount_out: '4850000', dest_decimals: 6, created_at: new Date(), deadline: new Date() }] }
      }
      return { rows: [{}] }
    },
  },
  log: { warn() {}, error() {} },
} as never
const svc = new BridgeService(ctx)
const body = (v: Record<string, unknown>) => ((schema: { parse(x: unknown): unknown }) => schema.parse(v)) as never
const ask = (over: Record<string, unknown> = {}) => svc.postAccountsByAddressBridge(WALLET, body({ from: 'base', asset: 'USDC', amount: '5', destAsset: 'nep141:sol-usdc', recipient: 'So11111111111111111111111111111111111111112', ...over }))

beforeEach(() => {
  oc.mockReset()
  inserts.length = 0
  oc.mockResolvedValue({ quote: { amountOut: '4900000', minAmountOut: '4850000', depositAddress: DEPOSIT, timeEstimate: 90 } })
})

describe('bridging from the Base and Monad wallet', () => {
  it('asks 1Click to refund to the user EVM wallet and returns what to pay', async () => {
    const r: any = await ask()
    const sent = oc.mock.calls[0]![2].body
    expect(sent).toMatchObject({ originAsset: 'nep141:base-usdc', amount: '5000000', refundTo: EVM_HOME, refundType: 'ORIGIN_CHAIN', depositType: 'ORIGIN_CHAIN' })
    expect(r.pay).toEqual({ chain: 'base', from: EVM_HOME, to: DEPOSIT, asset: 'USDC', amount: '5' })
    expect(r.klyroFee).toBeNull()
  })
  it('works from Monad too, and records the origin chain', async () => {
    await ask({ from: 'monad' })
    expect(oc.mock.calls[0]![2].body.originAsset).toBe('nep141:monad-usdc')
    expect(inserts.length).toBe(1)
    expect(inserts[0]).toContain('monad')
  })
  it('takes MON from Monad, in its own 18 decimals', async () => {
    const r: any = await ask({ from: 'monad', asset: 'MON', amount: '2.5' })
    expect(oc.mock.calls[0]![2].body).toMatchObject({ originAsset: 'monad-mon', amount: '2500000000000000000' })
    expect(r.pay).toMatchObject({ chain: 'monad', asset: 'MON', amount: '2.5' })
  })
  it('takes ETH from Ethereum and USDC from Arbitrum, which 1Click names eth and arb', async () => {
    const r: any = await ask({ from: 'ethereum', asset: 'ETH', amount: '0.01' })
    expect(oc.mock.calls[0]![2].body).toMatchObject({ originAsset: 'eth-eth', amount: '10000000000000000', refundTo: EVM_HOME })
    expect(r.pay).toMatchObject({ chain: 'ethereum', asset: 'ETH', amount: '0.01' })
    await ask({ from: 'arbitrum' })
    expect(oc.mock.calls[1]![2].body.originAsset).toBe('arb-usdc')
    await expect(ask({ from: 'arbitrum', destAsset: 'arb-usdc', recipient: EVM_HOME })).rejects.toThrow(/same chain/)
  })
  it('refuses a network this server has not switched on', async () => {
    await expect(ask({ from: 'optimism', asset: 'ETH', amount: '0.01' })).rejects.toThrow(/Optimism is not on/)
    expect(oc).not.toHaveBeenCalled()
  })
  it('takes only the coin of that network or USDC, and refuses the same chain', async () => {
    await expect(ask({ asset: 'XLM' })).rejects.toThrow()
    await expect(ask({ asset: 'SUI' })).rejects.toThrow(/USDC, ETH from Base/)
    await expect(ask({ asset: 'MON' })).rejects.toThrow(/USDC, ETH from Base/)
    await expect(svc.postAccountsByAddressBridge(WALLET, body({ from: 'base', asset: 'USDC', amount: '5', destAsset: 'nep141:sol-usdc', recipient: 'nope' }))).rejects.toThrow(/Solana address/)
  })
  it('refuses a deposit address that is not an EVM address, and an unknown wallet', async () => {
    oc.mockResolvedValue({ quote: { amountOut: '1', minAmountOut: '1', depositAddress: 'bc1qnotevm', timeEstimate: 1 } })
    await expect(ask()).rejects.toThrow(/cannot pay/)
    await expect(new BridgeService(ctx).postAccountsByAddressBridge('CNOBODY', body({ from: 'base', asset: 'USDC', amount: '5', destAsset: 'nep141:sol-usdc', recipient: 'So11111111111111111111111111111111111111112' }))).rejects.toThrow()
  })
})
