/** Payday: what is ready for the bank, how each payment was shared, and that the shares never pass 100%. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Api, closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'

const held = vi.hoisted(() => ({ USDC: '10000000000' }))
vi.mock('../../src/service/stellar/state', async (orig) => ({ ...(await orig<object>()), balancesOf: async () => held }))
vi.mock('../../src/service/stellar/incoming', async (orig) => ({ ...(await orig<object>()), scanIncoming: async () => {} }))
const { cancelPayday, payday, setPayday } = await import('../../src/service/stellar/payday')

const KLYRO = Keypair.random()
const net = { paymaster: KLYRO } as never
const OWNER = Keypair.random().publicKey()
const CLIENT = Keypair.random().publicKey()
const MUM = Keypair.random().publicKey()
// Rows stay after a run, so ids must differ each time.
const [R1, R2] = [`pd-1-${OWNER.slice(-8)}`, `pd-2-${OWNER.slice(-8)}`]

describe('payday', () => {
  let ctx: Ctx
  beforeAll(async () => {
    ctx = await testCtx()
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  const paid = (tx: string, amount: string, from = CLIENT, ago = '5 minutes') =>
    ctx.db.query(`insert into stellar_incoming (address, tx, asset, from_address, amount, at) values ($1,$2,'USDC',$3,$4, now() - $5::interval)`, [OWNER, tx, from, amount, ago])
  const rule = (id: string, percent: number) =>
    ctx.db.query(`insert into automation_rules (id, address, kind, asset, to_address, label, percent, session_public, session_secret_enc, ends_at) values ($1,$2,'split_incoming','USDC',$3,'Mum',$4,'G','s', now() + interval '1 day')`, [id, OWNER, MUM, percent])
  const cashout = (id: string, usdc: string, fee: string, status: string) =>
    ctx.db.query(
      `insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, fee_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, status, deposit_tx) values ($1,$2,'testnet','1',$3,$4,'1','1','Bank','1234','A','G',now(),$5,'t')`,
      [`${id}-${OWNER.slice(-8)}`, OWNER, usdc, fee, status],
    )

  it('counts the bank share of payments since it was set, less what was cashed out', async () => {
    await paid('old', '500', CLIENT, '2 days')
    await setPayday(ctx, OWNER, 30)
    await ctx.db.query(`update payday_plans set since = now() - interval '1 day' where address = $1`, [OWNER])
    await paid('salary', '100')
    await paid('refund', '40', KLYRO.publicKey())
    let p = await payday(ctx, net, OWNER)
    expect(p.payments.map((x) => [x.tx, x.bank, x.keep])).toEqual([['salary', '30', '70'], ['old', '0', '500']])
    expect(p.ready).toBe('30')
    await cashout('done', '9.9', '0.1', 'success')
    await cashout('back', '15', '0.1', 'refunded')
    p = await payday(ctx, net, OWNER)
    expect(p.ready).toBe('20')
  })

  it('never says more is ready than the account holds', async () => {
    held.USDC = '50000000'
    expect((await payday(ctx, net, OWNER)).ready).toBe('5')
    held.USDC = '10000000000'
  })

  it('shows each person’s share of a payment, and a failed one stays with the owner', async () => {
    await rule(R1, 20)
    await rule(R2, 10)
    await ctx.db.query(`insert into automation_runs (rule_id, trigger_ref, amount, status, tx_hash) values ($1,'salary','20','sent','h1'), ($2,'salary','10','failed',null)`, [R1, R2])
    const [first] = (await payday(ctx, net, OWNER)).payments
    expect(first!.parts.map((x) => [x.amount, x.status])).toEqual([['20', 'sent'], ['10', 'failed']])
    expect(first!.keep).toBe('50')
  })

  it('refuses a bank share that does not fit beside the people', async () => {
    await expect(setPayday(ctx, OWNER, 71)).rejects.toThrow(/already take 30%.*70% at most/)
    await setPayday(ctx, OWNER, 70)
  })

  it('cancelling ends every share and wipes the keys', async () => {
    expect(await cancelPayday(ctx, OWNER)).toEqual({ ok: true, stopped: 2 })
    const p = await payday(ctx, net, OWNER)
    expect([p.bank, p.people, p.ready]).toEqual([null, [], '0'])
    const { rows } = await ctx.db.query(`select distinct session_secret_enc from automation_rules where address = $1`, [OWNER])
    expect(rows).toEqual([{ session_secret_enc: '' }])
  })

  it('needs a signed-in wallet', async () => {
    const api = new Api(createApp(ctx))
    for (const m of ['GET', 'PUT', 'DELETE'] as const) expect((await api.req(m, `/v1/stellar/accounts/${OWNER}/payday`, m === 'PUT' ? { bankPercent: 10 } : undefined)).status, m).toBe(401)
  })
})
