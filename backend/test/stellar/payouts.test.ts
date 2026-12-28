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
  it('tells the app when it finishes a purchase or a cash-out refund', async () => {
    const [app, buy, out] = [`app_${randomUUID()}`, `onr_${randomUUID()}`, `cso_${randomUUID()}`]
    await ctx.db.query(`insert into dev_apps (id, owner, name, origins, key_hash, key_prefix, webhook_secret, webhook_url) values ($1,'GOWNER','Heal test','{}',$1,'k','whsec_h','https://heal.example/hook')`, [app])
    await ctx.db.query(
      `insert into onramp_orders (id, address, network, customer_ref, linq_order_id, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, status, app_id, app_customer_ref, delivered_tx)
       values ($1,'GOWNER','testnet','r',$1,'2','0.01','1.99','3000','1500','B','1','N', now(), 'received', $2, 'user_1', 'sending')`,
      [buy, app],
    )
    await ctx.db.query(
      `insert into cashout_orders (id, address, network, amount_usdc, amount_ngn, rate, bank_name, bank_code, account_last4, account_name, pay_to, status, deadline, app_id, app_customer_ref, refund_amount, refund_tx)
       values ($1,'GPAYER','testnet','2','3000','1500','B','1','0001','N','GPAYTO','refunding', now(), $2, 'user_1', '2', 'sending')`,
      [out, app],
    )
    for (const [key, hash] of [[`onramp:${buy}`, 'hb'], [`cashout-refund:${out}`, 'hr']] as const) {
      await (await track(ctx, key))(hash, past())
      chain[hash] = true
    }
    await age()
    await healTick(ctx)
    await healTick(ctx)
    const { rows } = await ctx.db.query('select payload from webhook_deliveries where app_id = $1', [app])
    const told = rows.map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload)).map((x) => [x.event, x.data.id, x.data.status])
    expect(told.sort()).toEqual([['naira.order.delivered', buy, 'delivered'], ['naira.payout.refunded', out, 'refunded']])
    for (const t of ['webhook_deliveries', 'onramp_orders', 'cashout_orders']) await ctx.db.query(`delete from ${t} where app_id = $1`, [app])
    await ctx.db.query('delete from dev_apps where id = $1', [app])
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
  it('refunds an activation that never happened, once', async () => {
    const id = `act_${randomUUID()}`
    await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, status, expires_at, paid_by) values ($1,'testnet','G','XLM','2','paid', now(), 'CPAYER')`, [id])
    await ctx.db.query(`insert into account_activations (id, address, network, recipient, amount, request_id, status, expires_at) values ($1,'C','testnet','G','2',$1,'unknown', now())`, [id])
    await (await track(ctx, `activation:${id}`))('a1', past())
    await age()
    await healTick(ctx)
    await age()
    await healTick(ctx)
    expect((await ctx.db.query('select status, refund_tx from account_activations where id = $1', [id])).rows[0]).toEqual({ status: 'refunded', refund_tx: 'resent' })
    expect(sends).toEqual(['CPAYER'])
  })

  it('fails a lost Sui rescue only when Sui has clearly never seen it', async () => {
    const { healRescues } = await import('../../src/service/sui/rescue')
    const answer = (msg: string) => ({ client: { getTransaction: async () => Promise.reject(new Error(msg)) } }) as never
    await ctx.db.query(`insert into sui_accounts (address, wallet, network, devices, threshold) values ('0xa','C','testnet','{k}',1) on conflict do nothing`)
    await ctx.db.query(`insert into sui_rescues (id, ward, from_address, to_address, asset, amount, tx_bytes, challenge, status, digest, created_at, expires_at) values ('r1','C','0xa','0xb','SUI','1','x','y','sending','d', now() - interval '2 days', now()) on conflict (id) do update set status = 'sending'`)
    const status = async () => (await ctx.db.query(`select status from sui_rescues where id = 'r1'`)).rows[0].status
    await healRescues(ctx, answer('fetch failed'))
    expect(await status()).toBe('sending')
    await healRescues(ctx, answer('Transaction not found'))
    expect(await status()).toBe('failed')
  })
  it('revokes a send it gave up on, so a queued sender cannot pay later', async () => {
    const queued = await track(ctx, 'onramp:queued')
    await age()
    await healTick(ctx)
    await expect(queued('late', later())).rejects.toThrow('taken over')
  })
})
