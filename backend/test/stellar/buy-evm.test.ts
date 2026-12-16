/**
 * service/stellar/buy.ts: a naira purchase delivered to the buyer's EVM wallet (Ethereum, Base, Monad) counts as
 * arrived only when that chain's receipt shows the token reaching the recipient.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const client = { getTransactionReceipt: vi.fn(), getTransaction: vi.fn(), getBalance: vi.fn() }
vi.mock('../../src/gateway/evm-wallet', () => ({
  evmNet: (_ctx: unknown, id: string) => (id === 'base' ? { id: 'base', name: 'Base', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', native: { symbol: 'ETH' } } : null),
  evmNets: () => [],
  publicClient: () => client,
  walletAddressOf: () => '0x0000000000000000000000000000000000000001',
}))
const { evmArrived } = await import('../../src/service/stellar/buy')

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const ME = '0x00000000000000000000000000000000000000aa'
const HASH = `0x${'ab'.repeat(32)}`
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const pad = (a: string) => `0x${a.slice(2).padStart(64, '0')}`
const log = (to: string, amount = 5_000_000n, address = USDC) => ({ address, topics: [TRANSFER, pad('0x1234'), pad(to)], data: `0x${amount.toString(16).padStart(64, '0')}` })
const check = evmArrived('base')
const ctx = {} as never

beforeEach(() => Object.values(client).forEach((f) => f.mockReset()))

describe('evmArrived, USDC', () => {
  it('is true when the receipt has a USDC Transfer to the recipient', async () => {
    client.getTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 10n, logs: [log(ME)] })
    expect(await check(ctx, HASH, ME, USDC)).toBe(true)
  })
  it('is false for a transfer to someone else, of another token, of nothing, or in a failed transaction', async () => {
    client.getTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 10n, logs: [log('0x00000000000000000000000000000000000000bb')] })
    expect(await check(ctx, HASH, ME, USDC)).toBe(false)
    client.getTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 10n, logs: [log(ME, 5n, '0x00000000000000000000000000000000000000cc')] })
    expect(await check(ctx, HASH, ME, USDC)).toBe(false)
    client.getTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 10n, logs: [log(ME, 0n)] })
    expect(await check(ctx, HASH, ME, USDC)).toBe(false)
    client.getTransactionReceipt.mockResolvedValue({ status: 'reverted', blockNumber: 10n, logs: [log(ME)] })
    expect(await check(ctx, HASH, ME, USDC)).toBe(false)
  })
})

describe('evmArrived, native coin', () => {
  it('is true when the transaction pays the recipient directly', async () => {
    client.getTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 10n, logs: [] })
    client.getTransaction.mockResolvedValue({ to: ME.toUpperCase().replace('0X', '0x'), value: 1n })
    expect(await check(ctx, HASH, ME, null)).toBe(true)
    expect(client.getBalance).not.toHaveBeenCalled()
  })
  it('falls back to the recipient balance rising in the block when a contract paid', async () => {
    client.getTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 10n, logs: [] })
    client.getTransaction.mockResolvedValue({ to: '0x00000000000000000000000000000000000000dd', value: 0n })
    client.getBalance.mockImplementation(async ({ blockNumber }: { blockNumber: bigint }) => (blockNumber === 10n ? 7n : 3n))
    expect(await check(ctx, HASH, ME, null)).toBe(true)
    client.getBalance.mockImplementation(async () => 3n)
    expect(await check(ctx, HASH, ME, null)).toBe(false)
  })
})

describe('evmArrived, guards', () => {
  it('ignores a malformed hash and a network this deployment does not run', async () => {
    expect(await check(ctx, 'not-a-hash', ME, USDC)).toBe(false)
    expect(await evmArrived('monad')(ctx, HASH, ME, USDC)).toBe(false)
    expect(client.getTransactionReceipt).not.toHaveBeenCalled()
  })
  it('throws while the receipt is not there yet, so the worker tries again', async () => {
    client.getTransactionReceipt.mockRejectedValue(new Error('Transaction receipt not found'))
    await expect(check(ctx, HASH, ME, USDC)).rejects.toThrow('not found')
  })
})
