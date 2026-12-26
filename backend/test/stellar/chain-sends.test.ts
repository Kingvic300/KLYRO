/** Sends from the wallet's Base, Monad and Sui accounts reach its history, once each. */
import { afterAll, beforeAll, expect, it } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { chainEvent, sendsOf } from '../../src/service/chain-events'

const ME = 'CSENDSTEST'
const TO = '0xf6CCb09565DF5cd35e986Ab85d7d106b9Ea24015'
const DEPOSIT = '0x1111111111111111111111111111111111111111'
let ctx: Ctx
const clear = async () => {
  await ctx.db.query('delete from chain_events where wallet = any($1)', [[ME, 'COTHER']])
  await ctx.db.query('delete from bridge_orders where address = $1', [ME])
}
beforeAll(async () => {
  ctx = await testCtx()
  await clear()
})
afterAll(async () => {
  await clear()
  await closeCtx(ctx)
})

it('lists sends to people, and leaves out swap deposits, moves with no recipient and other wallets', async () => {
  await ctx.db.query(`insert into bridge_orders (id, address, network, asset, amount_in, dest_asset, dest_chain, dest_symbol, recipient, deposit_address, deposit_memo, pay_to, amount_out, min_amount_out, dest_decimals, deadline, status) values ('brg_sends', $1, 'testnet', 'USDC', '1', 'x', 'monad', 'MON', '0x1', $2, '', 'd', '1', '1', 18, now(), 'deposited')`, [ME, DEPOSIT.toUpperCase().replace('0X', '0x')])
  const e = { chain: 'monad', network: 'monad', wallet: ME, asset: 'MON', amount: '20', status: 'confirmed' as const }
  await chainEvent(ctx, { ...e, to: TO, txHash: '0xaa' })
  await chainEvent(ctx, { ...e, to: DEPOSIT, txHash: '0xbb' })
  await chainEvent(ctx, { ...e, txHash: '0xcc' })
  await chainEvent(ctx, { ...e, wallet: 'COTHER', to: TO, txHash: '0xdd' })
  await chainEvent(ctx, { chain: 'sui', network: 'mainnet', wallet: ME, from: '0x2', to: '0x3', asset: 'SUI', amount: '1', txHash: 'dig', status: 'confirmed' })
  const { items } = await sendsOf(ctx, ME)
  expect(items.map((i) => [i.network, i.to, i.amount, i.asset, i.tx, i.status])).toEqual([
    ['Sui', '0x3', '1', 'SUI', 'dig', 'confirmed'],
    [expect.stringMatching(/monad/i), TO, '20', 'MON', '0xaa', 'confirmed'],
  ])
  expect(items[0]!.explorer).toBe('https://suiscan.xyz/mainnet/tx/dig')
})
