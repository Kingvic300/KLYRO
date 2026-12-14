import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Ctx } from '../../src/configuration/context'
import { closeCtx, testCtx } from '../helpers'

const sends: string[] = []
vi.mock('../../src/service/stellar/net', async (real) => ({
  ...(await real<typeof import('../../src/service/stellar/net')>()),
  stellarNet: () => ({ name: 'testnet', usdcSac: 'USDCSAC', xlmSac: 'XLMSAC', paymaster: { publicKey: () => 'GPAY' } }),
  tokens: () => ({ USDC: { contract: 'USDCSAC' } }),
}))
vi.mock('../../src/service/stellar/deposits', () => ({
  refundToWallet: async (_c: unknown, _n: unknown, _s: unknown, to: string, _a: unknown, onSigned: (h: string, t: number) => Promise<void>) => {
    await onSigned('resent', 1)
    sends.push(to)
    return { hash: 'resent' }
  },
}))
const { healTick, neverPaid, track } = await import('../../src/service/stellar/payouts')

/** What Horizon says about each hash, and how far it has read. */
let chain: Record<string, boolean> = {}
let readTo = new Date()
const horizon = (async (url: string) => {
  const hash = url.split('/transactions/')[1]
  if (!hash) return Response.json({ history_latest_ledger_closed_at: readTo.toISOString() })
  return hash in chain ? Response.json({ successful: chain[hash] }) : new Response('', { status: 404 })
}) as unknown as typeof fetch

let ctx: Ctx
beforeAll(async () => {
  ctx = await testCtx({}, { fetch: horizon })
})
afterAll(() => closeCtx(ctx))
beforeEach(async () => {
  await ctx.db.query('delete from payouts')
  chain = {}
  readTo = new Date()
  sends.length = 0
})

const past = () => Math.floor(Date.now() / 1000) - 600
const later = () => Math.floor(Date.now() / 1000) + 600
const age = () => ctx.db.query(`update payouts set updated_at = now() - interval '10 minutes'`)

async function failedBill(hash: string | null, maxTime: number) {
  const id = `bill_${randomUUID()}`
  await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, status, expires_at) values ($1,'testnet','G','USDC','0.14','paid', now())`, [id])
  await ctx.db.query(`insert into bill_orders (id, address, request_id, category, product_id, product_name, customer_id, amount_ngn, amount_usdc, status) values ($1,'CWALLET',$1,'airtime','p','Airtel airtime','08000000000',200,'0.14','failed')`, [id])
  const signed = await track(ctx, `bill-refund:${id}`)
  if (hash) await signed(hash, maxTime)
  await age()
  return id
}
const bill = async (id: string) => (await ctx.db.query('select status, refund_tx from bill_orders where id = $1', [id])).rows[0]

describe('healing payouts', () => {
  it('finishes a refund that did happen, without sending it again', async () => {
    const id = await failedBill('h1', past())
    chain.h1 = true
    await healTick(ctx)
    expect(await bill(id)).toEqual({ status: 'refunded', refund_tx: 'h1' })
    expect(sends).toEqual([])
  })
  it('sends again once, when the first try can never happen', async () => {
    const id = await failedBill('h2', past())
    await healTick(ctx)
    await age()
    await healTick(ctx)
    expect(await bill(id)).toEqual({ status: 'refunded', refund_tx: 'resent' })
    expect(sends).toEqual(['CWALLET'])
  })
  it('waits while the transaction could still be included, or Horizon is behind', async () => {
    const open = await failedBill('h3', later())
    await healTick(ctx)
    const behind = await failedBill('h4', past())
    readTo = new Date((past() - 100) * 1000)
    await healTick(ctx)
    expect((await bill(open)).refund_tx).toBeNull()
    expect((await bill(behind)).refund_tx).toBeNull()
    expect(sends).toEqual([])
  })
  it('refuses a slow first sender after a newer attempt took over', async () => {
    const first = await track(ctx, 'onramp:x')
    await track(ctx, 'onramp:x')
    await expect(first('late', later())).rejects.toThrow('taken over')
  })
  it('refunds after a failed send only when the money certainly did not move', async () => {
    await track(ctx, 'bridge-deposit:unsigned')
    expect(await neverPaid(ctx, 'bridge-deposit:unsigned')).toBe(true)
    await (await track(ctx, 'bridge-deposit:open'))('o1', later())
    expect(await neverPaid(ctx, 'bridge-deposit:open')).toBe(false)
    chain.o1 = true
    expect(await neverPaid(ctx, 'bridge-deposit:open')).toBe(false)
    // No record at all says nothing, so it is not safe either.
    expect(await neverPaid(ctx, 'bridge-deposit:none')).toBe(false)
  })

  it('finishes or frees a wallet move that was left mid-send', async () => {
    const make = async (hash: string) => {
      const id = `mv_${randomUUID()}`
      await ctx.db.query(
        `insert into wallet_moves (id, wallet, from_network, to_network, asset, amount_in, amount_out, min_amount_out, pay_to, deposit_address, recipient, deadline, status, forward_tx) values ($1,'C','starknet','stellar','USDC','5','4.9','4.8','M','G','G', now(), 'forwarding', 'sending')`,
        [id],
      )
      await (await track(ctx, `move-forward:${id}`))(hash, past())
      return id
    }
    const went = await make('w1')
    const lost = await make('w2')
    chain.w1 = true
    await age()
    await healTick(ctx)
    const row = async (id: string) => (await ctx.db.query('select status, forward_tx from wallet_moves where id = $1', [id])).rows[0]
    expect(await row(went)).toEqual({ status: 'success', forward_tx: 'w1' })
    expect(await row(lost)).toEqual({ status: 'forwarding', forward_tx: null })
  })
})
