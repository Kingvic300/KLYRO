/** A bridge 1Click calls a success before naming its delivery transaction still gets that transaction, so a purchase can complete. */
import { describe, expect, it } from 'vitest'
const { refresh } = await import('../../src/service/stellar/bridge')

describe('a success without a delivery transaction', () => {
  const make = (hash: string | null) => {
    const updates: unknown[][] = []
    const ctx = {
      cfg: { ONECLICK_URL: 'https://1click.test' },
      fetch: (async () => new Response(JSON.stringify({ status: 'SUCCESS', swapDetails: { destinationChainTxHashes: hash ? [{ hash }] : [] } }))) as typeof fetch,
      db: { query: async (sql: string, args: unknown[]) => (updates.push([sql, ...args]), { rows: [{ id: args[0], status: 'success', dest_tx: args[1] }] }) },
      log: { warn() {} },
    } as never
    return { ctx, updates }
  }
  const order = { id: 'brg_1', status: 'success', dest_tx: null, deposit_address: 'GDEPOSIT', deposit_memo: '1' }

  it('asks again and saves the transaction once 1Click names it', async () => {
    const { ctx, updates } = make('0xabc')
    const o = await refresh(ctx, order)
    expect(o.dest_tx).toBe('0xabc')
    expect(String(updates[0]![0])).toMatch(/set dest_tx = \$2.*dest_tx is null/s)
  })

  it('changes nothing while 1Click has no transaction yet', async () => {
    const { ctx, updates } = make(null)
    expect(await refresh(ctx, order)).toBe(order)
    expect(updates).toHaveLength(0)
  })

  it('leaves a finished order with its transaction alone', async () => {
    const { ctx, updates } = make('0xother')
    const done = { ...order, dest_tx: '0xabc' }
    expect(await refresh(ctx, done)).toBe(done)
    expect(updates).toHaveLength(0)
  })
})

describe('what a finished bridge paid out', () => {
  const run = async (app: boolean, amountOut: unknown) => {
    let row: Record<string, unknown> = { id: 'brg_1', address: 'C', asset: 'USDC', amount_in: '1', amount_out: '20907318', dest_symbol: 'SOL', dest_chain: 'sol', status: 'deposited', deposit_address: 'GDEPOSIT', deposit_memo: '1' }
    const ctx = {
      cfg: { ONECLICK_URL: 'https://1click.test' },
      fetch: (async () => new Response(JSON.stringify({ status: 'SUCCESS', swapDetails: { amountOut, destinationChainTxHashes: [{ hash: 'x' }] } }))) as typeof fetch,
      db: {
        query: async (sql: string, args: unknown[]) => {
          if (/from onramp_orders/.test(sql)) return { rows: [], rowCount: app ? 1 : 0 }
          if (/set status = \$2/.test(sql)) row = { ...row, status: args[1], dest_tx: args[2] }
          else if (/set amount_out = \$2/.test(sql)) row = { ...row, amount_out: args[1] }
          else return { rows: [], rowCount: 0 }
          return { rows: [row], rowCount: 1 }
        },
      },
      log: { warn() {}, info() {}, error() {} },
    } as never
    return (await refresh(ctx, row)).amount_out
  }
  it('replaces the quote with what arrived', async () => expect(await run(false, '20871505')).toBe('20871505'))
  it('keeps the quote for a Connect app, and when 1Click gives no amount', async () => {
    expect(await run(true, '20871505')).toBe('20907318')
    for (const x of [undefined, null, '0', '1.5']) expect(await run(false, x)).toBe('20907318')
  })
})
