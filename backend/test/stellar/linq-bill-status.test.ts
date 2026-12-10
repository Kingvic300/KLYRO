import { describe, expect, it, vi } from 'vitest'
import type { Ctx } from '../../src/configuration/context'
import { linqBillsProvider } from '../../src/service/stellar/bills'

const withStatus = (status: string, description = '') =>
  ({
    cfg: { LINQ_API_URL: 'https://linq.test', LINQ_API_KEY: 'k' },
    log: { error: vi.fn(), warn: vi.fn() },
    fetch: vi.fn(async () => new Response(JSON.stringify({ status, description }), { status: 200 })),
  }) as unknown as Ctx

describe("reading Linq's bill status", () => {
  it('counts a completed bill as delivered, also once Linq has swept it to its treasury', async () => {
    expect(await linqBillsProvider(withStatus('completed')).status!('o1', 'c1')).toEqual({ state: 'delivered' })
    expect(await linqBillsProvider(withStatus('Settled in treasury', 'Bill payment completed successfully')).status!('o1', 'c1')).toEqual({ state: 'delivered' })
  })
  it('fails only on the terminal failures, and waits on everything else', async () => {
    expect(await linqBillsProvider(withStatus('failed', 'Biller rejected the payment')).status!('o1', 'c1')).toEqual({ state: 'failed', error: 'Biller rejected the payment' })
    expect((await linqBillsProvider(withStatus('timeout: no deposit received')).status!('o1', 'c1')).state).toBe('failed')
    expect((await linqBillsProvider(withStatus('paying bill')).status!('o1', 'c1')).state).toBe('pending')
    expect((await linqBillsProvider(withStatus('refunding')).status!('o1', 'c1')).state).toBe('pending')
  })
})
