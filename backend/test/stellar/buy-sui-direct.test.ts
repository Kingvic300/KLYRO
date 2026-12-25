/**
 * service/sui/buy-direct.ts: USDC on Sui bought with naira. Linq pays an address made for the order; Klyro forwards it less
 * its fee, once, and only after the money is there.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'

const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
const client = { getBalance: vi.fn(), getTransaction: vi.fn(), executeTransaction: vi.fn() }
const net = { name: 'mainnet', client, sponsor: new Ed25519Keypair(), usdc: USDC }
const buildTransfer = vi.fn()
vi.mock('../../src/gateway/sui', async (orig) => ({ ...(await orig<typeof import('../../src/gateway/sui')>()), suiNet: () => net, buildTransfer: (...a: unknown[]) => buildTransfer(...a) }))
vi.mock('@mysten/sui/transactions', async (orig) => ({ ...(await orig<typeof import('@mysten/sui/transactions')>()), Transaction: { from: () => ({ getDigest: async () => 'digest1' }) } }))
const { deliverSui, orderKey, suiDirect } = await import('../../src/service/sui/buy-direct')

const ME = `0x${'ab'.repeat(32)}`
let row: Record<string, any>
let log: string[]
/** A stand-in for the one order row: applies the assignments the code makes. */
const ctx = {
  cfg: { BUY_SUI_DIRECT: true },
  db: {
    query: async (sql: string, args: unknown[]) => {
      if (/and delivered_tx is null/.test(sql) && row.delivered_tx) return { rows: [] }
      for (const m of sql.split(' where ')[0]!.replace(/^update onramp_orders set /, '').matchAll(/(\w+) = ('[^']*'|\$\d+|null|now\(\)|\w+)/g)) {
        const [, k, v] = m as unknown as [string, string, string]
        row[k] = v === 'null' ? null : v === 'now()' ? new Date() : v[0] === '$' ? args[Number(v.slice(1)) - 1] : v[0] === "'" ? v.slice(1, -1) : row[v]
      }
      log.push(sql)
      return { rows: [{ ...row }] }
    },
  },
  log: { error: vi.fn(), warn: vi.fn() },
} as never

beforeEach(() => {
  vi.clearAllMocks()
  log = []
  row = { id: 'onr_1', status: 'received', amount_usdc: '10', deliver_usdc: '9.98', dest_recipient: ME, settle_address: orderKey(net as never, 'onr_1').toSuiAddress(), settle_tx: null, delivered_tx: null, received_tx: null, error: null, updated_at: new Date() }
  buildTransfer.mockResolvedValue(new Uint8Array([1, 2, 3]))
  client.getBalance.mockResolvedValue({ balance: { balance: '10000000' } })
  client.getTransaction.mockRejectedValue(new Error('not found'))
  client.executeTransaction.mockResolvedValue({ $kind: 'Transaction', Transaction: { status: { success: true } } })
})

describe('USDC on Sui bought with naira', () => {
  it('takes this route only for USDC on Sui, and only when switched on', () => {
    expect(suiDirect(ctx, { chain: 'sui', token: USDC }, 1000)).toBe(net)
    // Linq refuses more than $1000 on Sui: those keep the bridge.
    expect(suiDirect(ctx, { chain: 'sui', token: USDC }, 1000.01)).toBeNull()
    expect(suiDirect(ctx, { chain: 'sui', token: '0x2::sui::SUI' }, 10)).toBeNull()
    expect(suiDirect(ctx, { chain: 'base', token: USDC }, 10)).toBeNull()
    expect(suiDirect({ cfg: { BUY_SUI_DIRECT: false } } as never, { chain: 'sui', token: USDC }, 10)).toBeNull()
  })
  it('gives every order its own address, the same one every time', () => {
    const a = (id: string) => orderKey(net as never, id).toSuiAddress()
    expect(a('onr_1')).toBe(a('onr_1'))
    expect(a('onr_1')).not.toBe(a('onr_2'))
    expect(a('onr_1')).not.toBe(net.sponsor.toSuiAddress())
    expect(a('onr_1')).toMatch(/^0x[0-9a-f]{64}$/)
  })
  it('forwards the amount less the fee, and saves the digest before sending', async () => {
    client.executeTransaction.mockImplementation(async () => {
      expect(row.settle_tx).toBe('digest1')
      return { $kind: 'Transaction', Transaction: { status: { success: true } } }
    })
    const r = await deliverSui(ctx, { ...row })
    expect(buildTransfer).toHaveBeenCalledWith(net, row.settle_address, ME, 'USDC', 9_980_000n, { fee: { to: net.sponsor.toSuiAddress(), amount: 20_000n } })
    expect(r).toMatchObject({ status: 'delivered', delivered_tx: 'digest1', delivered_amount: '9.98', error: null })
  })
  it('sends nothing until the whole amount is at the address', async () => {
    client.getBalance.mockResolvedValue({ balance: { balance: '9999999' } })
    expect((await deliverSui(ctx, { ...row })).status).toBe('received')
    expect(buildTransfer).not.toHaveBeenCalled()
  })
  it('after a lost answer, finds the first transfer on the chain and never builds a second', async () => {
    client.executeTransaction.mockRejectedValue(new Error('timeout'))
    const r = await deliverSui(ctx, { ...row })
    expect(r).toMatchObject({ status: 'received', delivered_tx: null, settle_tx: 'digest1' })
    // Not visible yet: wait.
    await deliverSui(ctx, { ...row })
    expect(buildTransfer).toHaveBeenCalledTimes(1)
    client.getTransaction.mockResolvedValue({ $kind: 'Transaction', Transaction: { status: { success: true } } })
    expect(await deliverSui(ctx, { ...row })).toMatchObject({ status: 'delivered', delivered_tx: 'digest1' })
    expect(client.executeTransaction).toHaveBeenCalledTimes(1)
  })
  it('refuses when the Sui key changed since the order was opened', async () => {
    row.settle_address = `0x${'cd'.repeat(32)}`
    expect((await deliverSui(ctx, { ...row })).status).toBe('received')
    expect(buildTransfer).not.toHaveBeenCalled()
  })
})
