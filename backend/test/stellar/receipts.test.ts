/** Email receipts for money received: one per payment, only new ones, never dust, never twice. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import type { MemoryProvider } from '../../src/gateway/email'

const N = vi.hoisted(() => ({ name: 'testnet', xlmSac: 'CXLM', usdcSac: 'CUSDC' }))
vi.mock('../../src/service/stellar/net', async (orig) => ({ ...(await orig<object>()), stellarNet: () => N }))
vi.mock('../../src/service/stellar/incoming', () => ({ scanIncoming: async () => {} }))

const { receiptTick } = await import('../../src/service/stellar/receipts')

const ME = Keypair.random().publicKey()
const PAYER = Keypair.random().publicKey()

describe('payment receipts', () => {
  let ctx: Ctx
  const mail = () => ctx.email as unknown as MemoryProvider
  beforeAll(async () => {
    ctx = await testCtx()
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    mail().sent.length = 0
    await ctx.redis.del('st:rcpt:seen')
    for (const t of ['stellar_receipts', 'stellar_incoming', 'stellar_emails', 'stellar_events']) await ctx.db.query(`delete from ${t} where address = $1`, [ME])
  })
  const incoming = (tx: string, amount: string, at = 'now()') => ctx.db.query(`insert into stellar_incoming (address, tx, asset, from_address, amount, at) values ($1,$2,'USDC',$3,$4, ${at})`, [ME, tx, PAYER, amount])
  const verified = (receipts = true) => ctx.db.query(`insert into stellar_emails (address, email, verified_at, receipts, receipts_since) values ($1, 'ada@example.com', now(), $2, now() - interval '1 minute')`, [ME, receipts])
  const mine = () => mail().sent.filter((m) => m.to === 'ada@example.com')

  it('mails one receipt per new payment, once', async () => {
    await verified()
    await incoming('tx-old', '5', "now() - interval '1 day'") // before the email was verified
    await incoming('tx-1', '12.5')
    await incoming('tx-dust', '0.0000001') // spam-sized: no receipt
    await receiptTick(ctx)
    expect(mine().map((m) => m.subject)).toEqual(['You received 12.5 USDC'])
    expect(mine()[0].html).toContain('stellar.expert/explorer/testnet/tx/tx-1')
    await ctx.redis.del('st:rcpt:seen')
    await receiptTick(ctx)
    expect(mine()).toHaveLength(1)
    const { rows } = await ctx.db.query('select tx, status from stellar_receipts where address = $1 order by tx', [ME])
    expect(rows).toEqual([
      { tx: 'tx-1', status: 'sent' },
      { tx: 'tx-dust', status: 'skipped' },
    ])
  })

  it('mails a swap as "Swap successful", not as money received', async () => {
    await verified()
    await ctx.db.query(`insert into stellar_events (address, kind, title, detail, tx_hash) values ($1, 'swap', 'Swap successful: 10 XLM to USDC', $2, 'tx-swap')`, [ME, JSON.stringify({ action: { type: 'swap', from: 'XLM', to: 'USDC', amount: '10', minOut: '2.9' } })])
    await incoming('tx-swap', '2.95')
    await receiptTick(ctx)
    expect(mine().map((m) => m.subject)).toEqual(['Swap successful: 10 XLM to 2.95 USDC'])
    expect(mine()[0].text).toContain('You swapped 10 XLM to 2.95 USDC')
  })

  it('sends nothing when receipts are off or the email is unverified', async () => {
    await verified(false)
    await incoming('tx-2', '3')
    await receiptTick(ctx)
    await ctx.db.query('update stellar_emails set receipts = true, verified_at = null where address = $1', [ME])
    await receiptTick(ctx)
    expect(mine()).toEqual([])
  })
})
