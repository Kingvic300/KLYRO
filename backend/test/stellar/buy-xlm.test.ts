/**
 * service/stellar/buy.ts: buying XLM with naira. Linq's USDC is at the paymaster; Klyro swaps it for XLM on Soroswap and
 * sends the XLM. No route: the buyer gets USDC. Swapped but the send failed: nothing is retried, a person is told.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const core = { read: vi.fn(), paymasterInvoke: vi.fn(), paymasterTransfer: vi.fn() }
vi.mock('../../src/service/stellar/core', () => core)
vi.mock('../../src/service/stellar/payouts', () => ({ track: async () => async () => {} }))
vi.mock('../../src/service/stellar/bridge', async (orig) => ({ ...(await orig<typeof import('../../src/service/stellar/bridge')>()), bridgeOff: () => null }))
const { bridgeOut, XLM_ASSET, assertRouteCap, publicBuy } = await import('../../src/service/stellar/buy')
const { Keypair } = await import('@stellar/stellar-sdk')

const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const XLM = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'
const ROUTER = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH'
const net = { paymaster: Keypair.random(), usdcSac: USDC, xlmSac: XLM, swapRouter: ROUTER } as never

const updates: unknown[][] = []
const ctx = {
  cfg: { STELLAR_SWAP_FEE_BPS: 0, BUY_BRIDGE_FEE_USDC: 0, BUY_BRIDGE_FEE_APP_USDC: 0, STELLAR_BRIDGE_FEE_BPS: 0 },
  db: {
    query: async (sql: string, args: unknown[]) => {
      if (/set delivered_tx = 'bridging'/.test(sql)) return { rows: [{ id: 'onr_1' }] }
      updates.push([sql, args])
      return { rows: [{ id: 'onr_1', status: /status = 'delivered'/.test(sql) ? 'delivered' : 'received', delivered_tx: args[1] ?? null, error: null }] }
    },
  },
  log: { warn: () => {}, error: () => {} },
} as never
const order = { id: 'onr_1', address: 'CBUYER', deliver_usdc: '10', dest_asset: XLM_ASSET, dest_chain: 'stellar', dest_symbol: 'XLM', dest_recipient: 'CBUYER' }

beforeEach(() => {
  vi.clearAllMocks()
  updates.length = 0
  core.read.mockResolvedValue([100_000_000n, 250_000_000n])
})

describe('buying XLM', () => {
  it('swaps on Soroswap for at least 99% of the quote, then sends exactly what the swap returned', async () => {
    core.paymasterInvoke.mockResolvedValue({ hash: 'swaphash', returnValue: [100_000_000n, 248_000_000n] })
    core.paymasterTransfer.mockResolvedValue({ hash: 'sendhash' })
    const r = await bridgeOut(ctx, net, order)
    expect(core.paymasterInvoke).toHaveBeenCalledTimes(1)
    expect(core.paymasterInvoke.mock.calls[0]![1]).toBe(ROUTER)
    expect(core.paymasterInvoke.mock.calls[0]![2]).toBe('swap_exact_tokens_for_tokens')
    expect(core.paymasterTransfer).toHaveBeenCalledWith(net, XLM, 'CBUYER', 248_000_000n, expect.anything())
    expect(r.status).toBe('delivered')
    expect(r.delivered_tx).toBe('sendhash')
    // The amount the swap gave is recorded, so the buyer's screen can show it: 24.8 XLM, not blank.
    expect(updates.at(-1)![1]).toContain('24.8')
  })
  it('shows the XLM amount received, and shows USDC when the order fell back to USDC', () => {
    const base = { ...order, status: 'delivered', amount_ngn: 20000, error: null, created_at: 'x' }
    expect(publicBuy({ ...base, delivered_amount: '24.8' }, null)).toMatchObject({ expectedOut: '24.8', to: { symbol: 'XLM' } })
    expect(publicBuy({ ...base, delivered_amount: null, error: 'delivered as USDC' }, null)).toMatchObject({ expectedOut: '10', to: { symbol: 'USDC' } })
    expect(publicBuy({ ...base, status: 'received', delivered_amount: null }, null)).toMatchObject({ expectedOut: null, to: { symbol: 'XLM' } })
  })
  it('delivers USDC instead when the swap cannot run, and sends no XLM', async () => {
    core.paymasterInvoke.mockRejectedValue(new Error('slippage'))
    core.paymasterTransfer.mockResolvedValue({ hash: 'usdchash' })
    const r = await bridgeOut(ctx, net, order)
    expect(core.paymasterTransfer).toHaveBeenCalledTimes(1)
    expect(core.paymasterTransfer).toHaveBeenCalledWith(net, USDC, 'CBUYER', 100_000_000n, expect.anything())
    expect(r.status).toBe('delivered')
  })
  it('delivers USDC instead when Soroswap has no price', async () => {
    core.read.mockRejectedValue(new Error('no pool'))
    core.paymasterTransfer.mockResolvedValue({ hash: 'usdchash' })
    await bridgeOut(ctx, net, order)
    expect(core.paymasterInvoke).not.toHaveBeenCalled()
    expect(core.paymasterTransfer).toHaveBeenCalledWith(net, USDC, 'CBUYER', 100_000_000n, expect.anything())
  })
  it('after a swap, a failed XLM send is recorded and never falls back to USDC', async () => {
    core.paymasterInvoke.mockResolvedValue({ hash: 'swaphash', returnValue: [100_000_000n, 248_000_000n] })
    core.paymasterTransfer.mockRejectedValue(new Error('rpc down'))
    const r = await bridgeOut(ctx, net, order)
    expect(core.paymasterTransfer).toHaveBeenCalledTimes(1)
    expect(core.paymasterTransfer.mock.calls[0]![1]).toBe(XLM)
    expect(r.status).not.toBe('delivered')
    expect(updates.some(([, a]) => String((a as string[])[1]).includes('swaphash'))).toBe(true)
  })
})

describe('the limit on new routes', () => {
  const c = (max: number) => ({ cfg: { BUY_NEW_ROUTE_MAX_NGN: max } }) as never
  it('refuses a big XLM or Bitcoin purchase, allows a small one, and leaves other tokens alone', () => {
    expect(() => assertRouteCap(c(100_000), { assetId: XLM_ASSET, chain: 'stellar' }, 100_001)).toThrow(/at most/)
    expect(() => assertRouteCap(c(100_000), { assetId: 'btc:BTC', chain: 'btc' }, 500_000)).toThrow(/at most/)
    expect(() => assertRouteCap(c(100_000), { assetId: XLM_ASSET, chain: 'stellar' }, 100_000)).not.toThrow()
    expect(() => assertRouteCap(c(100_000), { assetId: 'base:ETH', chain: 'base' }, 5_000_000)).not.toThrow()
  })
  it('is off when set to 0', () => {
    expect(() => assertRouteCap(c(0), { assetId: XLM_ASSET, chain: 'stellar' }, 9_000_000)).not.toThrow()
  })
})
