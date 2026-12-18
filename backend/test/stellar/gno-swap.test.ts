/** GNOT on Gno to USDC on Solana: honest quotes, a swap that is checked before it is signed, and one result for each send. */
import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { Keypair as StellarKey } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { GNOT_MINT, GNOT_PROGRAM } from '../../src/gateway/gno-bridge-in'
import { SOLANA_USDC } from '../../src/service/solana-swap.service'
import { gnoSwapTick } from '../../src/service/transaction-status.service'
import { CrossChainQuoteService } from '../../src/service/cross-chain-quote.service'
import { CrossChainTransactionService } from '../../src/service/cross-chain-transaction.service'
import { SolanaSwapService } from '../../src/service/solana-swap.service'
import { TransactionStatusService } from '../../src/service/transaction-status.service'

const owner = Keypair.generate().publicKey
const MINE = 'g1hk93xdyud39t7st2j2rg4a8usgusn0927n68z8'
const UGNOT = 100_000_000n
const fresh = () => ({
  paused: false, router: Buffer.from(GNOT_PROGRAM.toBytes()).toString('hex'), route: true, impact: '0.004', gnot: UGNOT, usdc: 5_000_000n, hasUsdc: true, height: 100, slot: 1000,
  /** What the swap does when tried. */
  takes: UGNOT, gives: 3_900_000n, lamports: 15_000, thief: false, fails: false, payer: owner, signers: 1,
  txs: [] as { signature: string; slot: number; gnot: bigint; usdc: bigint; err?: unknown }[],
})
let w = fresh()
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status })
const token = (amount: bigint, by = owner) => {
  const b = Buffer.alloc(165)
  by.toBuffer().copy(b, 32)
  b.writeBigUInt64LE(amount, 64)
  return { lamports: 2_039_280, data: [b.toString('base64'), 'base64'] }
}
function rpc(method: string, params: any[]): unknown {
  if (method === 'getBlockHeight') return w.height
  if (method === 'getMultipleAccounts') return { context: { slot: w.slot }, value: [{ lamports: 50_000_000, data: ['', 'base64'] }, token(w.gnot), w.hasUsdc ? token(w.usdc) : null] }
  if (method === 'simulateTransaction') return { value: { err: w.fails ? { InstructionError: [0, 'x'] } : null, accounts: [{ lamports: 50_000_000 - w.lamports, data: ['', 'base64'] }, token(w.gnot - w.takes), token((w.hasUsdc ? w.usdc : 0n) + w.gives, w.thief ? Keypair.generate().publicKey : owner)] } }
  if (method === 'getSignaturesForAddress') return w.txs.map((t) => ({ signature: t.signature, slot: t.slot, err: t.err ?? null }))
  if (method === 'getTransaction') {
    const t = w.txs.find((x) => x.signature === params[0])!
    const row = (mint: string, n: bigint) => ({ owner: owner.toBase58(), mint, uiTokenAmount: { amount: n.toString() } })
    return { meta: { err: null, preTokenBalances: [row(GNOT_MINT.toBase58(), t.gnot), row(SOLANA_USDC, 7n)], postTokenBalances: [row(GNOT_MINT.toBase58(), 0n), row(SOLANA_USDC, 7n + t.usdc)] } }
  }
  throw new Error(method)
}
const fakeFetch = (async (url: string, init?: { body?: string }) => {
  const body = init?.body ? JSON.parse(init.body) : null
  if (String(url).includes('/quote?')) {
    if (!w.route) return json({ errorCode: 'TOKEN_NOT_TRADABLE' }, 400)
    const q = new URL(url).searchParams
    return json({ inputMint: q.get('inputMint'), outputMint: q.get('outputMint'), inAmount: q.get('amount'), outAmount: '3900000', otherAmountThreshold: '3861000', priceImpactPct: w.impact, routePlan: [{ swapInfo: { label: 'Whirlpool' } }] })
  }
  if (String(url).endsWith('/swap')) {
    const extra = w.signers > 1 ? [Keypair.generate().publicKey] : []
    const ix = SystemProgram.transfer({ fromPubkey: extra[0] ?? w.payer, toPubkey: owner, lamports: 1 })
    const m = new TransactionMessage({ payerKey: w.payer, recentBlockhash: PublicKey.default.toBase58(), instructions: [ix] }).compileToV0Message()
    return json({ swapTransaction: Buffer.from(new VersionedTransaction(m).serialize()).toString('base64'), lastValidBlockHeight: w.height + 150 })
  }
  if (body?.method === 'abci_query') {
    const e = Buffer.from(body.params.data, 'base64').toString()
    const said = e.includes('Paused') ? `(${w.paused} bool)` : e.includes('Router') ? `("${w.router}" string)` : `(${{ Fee: 5_000_000, Minimum: 10_000_000, Maximum: 25_000_000_000 }[/\.(\w+)\(\)/.exec(e)![1]]} int64)`
    return json({ result: { response: { ResponseBase: { Data: Buffer.from(said).toString('base64') } } } })
  }
  return json({ result: rpc(body.method, body.params) })
}) as unknown as typeof fetch

describe('GNOT to USDC on Solana', () => {
  let ctx: Ctx, me: string, n = 0
  let quotes: CrossChainQuoteService, swaps: CrossChainTransactionService, status: TransactionStatusService
  const bridge = {
    record: vi.fn(async (address: string, hash: string) => void (await ctx.db.query(`insert into gno_bridge_transfers (id, address, gno_tx) values ($1, $2, $3) on conflict do nothing`, [`gbr_${hash}`, address, hash]))),
    prepareArrival: vi.fn(async (address: string, i: { sender: string; recipient: string; ugnot: string }) => {
      const id = `gba_${++n}${Date.now()}`
      await ctx.db.query(`insert into gno_bridge_arrivals (id, address, sender, recipient, ugnot, record, last_height) values ($1, $2, $3, $4, $5, $1, 1)`, [id, address, i.sender, i.recipient, i.ugnot])
      return { transfer: { id }, tx: 'AA==', fee: '5000000' }
    }),
  }
  beforeAll(async () => {
    ctx = await testCtx({ GNO_BRIDGE_ENABLED: 'true', GNO_SWAP_ENABLED: 'true' }, { fetch: fakeFetch })
    const sol = new SolanaSwapService(ctx)
    quotes = new CrossChainQuoteService(ctx, sol)
    status = new TransactionStatusService(ctx)
    swaps = new CrossChainTransactionService(ctx, bridge as never, { get: async () => ({ address: MINE }) } as never, sol, status)
  })
  afterAll(async () => {
    if (ctx) await closeCtx(ctx)
  })
  beforeEach(async () => {
    w = fresh()
    await ctx.db.query('delete from gno_swaps')
    me = StellarKey.random().publicKey()
  })
  const only = async () => (await status.list(me)).items[0]
  const state = async () => (await only()).state
  const bridged = async (to = 'arrived') => {
    const hash = `h${++n}-${Date.now()}`
    await swaps.start(me, hash)
    await ctx.db.query(`update gno_bridge_transfers set status = $2, recipient = $3, amount = $4, message_id = 'm' where gno_tx = $1`, [hash, to, owner.toBase58(), UGNOT.toString()])
    return (await status.list(me)).items.find((i) => i.gnoTx === hash)!.id
  }
  const codes = async (u = UGNOT) => (await quotes.quote(u, 100)).blocks.map((b) => b.code)

  it('quotes the live route, with the bridge fee and an expiry', async () => {
    const q = await quotes.quote(UGNOT, 100)
    expect(q).toMatchObject({ ready: true, blocks: [], bridge: { fee: 5_000_000 }, swap: { out: '3900000', minOut: '3861000', priceImpact: 0.004, via: ['Whirlpool'] } })
    expect(Date.parse(q.expiresAt) - Date.now()).toBeLessThanOrEqual(30_000)
  })
  it('says why it cannot run, and shows no price when there is none', async () => {
    Object.assign(w, { paused: true, route: false })
    const q = await quotes.quote(UGNOT, 100)
    expect(q.ready).toBe(false)
    expect(q.swap).toBeNull()
    expect(q.blocks.map((b) => b.code)).toEqual(['bridge_paused', 'no_route'])
    w = { ...fresh(), impact: '0.2' }
    expect(await codes()).toEqual(['low_liquidity'])
    w = { ...fresh(), router: 'ab'.repeat(32) }
    expect(await codes()).toEqual(['bridge_paused'])
    w = fresh()
    expect(await codes(1n)).toEqual(['amount_too_small'])
    expect(await codes(26_000_000_000n)).toEqual(['amount_too_large'])
  })
  it('stays shut until it is switched on', async () => {
    const off = { ...ctx, cfg: { ...ctx.cfg, GNO_SWAP_ENABLED: false } } as Ctx
    expect((await new CrossChainQuoteService(off, new SolanaSwapService(off)).quote(UGNOT, 100)).blocks.map((b) => b.code)).toEqual(['not_switched_on'])
  })
  it('follows the bridge, then the swap, and completes only from Solana', async () => {
    const id = await bridged('sending')
    const to = (s: string) => ctx.db.query(`update gno_bridge_transfers t set status = $2 from gno_swaps s where s.transfer_id = t.id and s.id = $1`, [id, s])
    expect(await state()).toBe('gno_submitted')
    await expect(swaps.prepareSwap(me, id, 100)).rejects.toThrow('not arrived')
    await to('bridging')
    expect(await state()).toBe('bridge_processing')
    await to('arrived')
    expect(await state()).toBe('solana_received')
    expect(await swaps.prepareSwap(me, id, 100)).toMatchObject({ wallet: owner.toBase58(), minOut: '3861000' })
    expect(await state()).toBe('solana_swap_pending')
    await gnoSwapTick(ctx)
    expect(await state()).toBe('solana_swap_pending')
    w.txs = [{ signature: 'sig1', slot: 1001, gnot: UGNOT, usdc: 3_880_000n }]
    await gnoSwapTick(ctx)
    expect(await only()).toMatchObject({ state: 'completed', solanaTx: 'sig1', usdc: '3880000' })
    await expect(swaps.prepareSwap(me, id, 100)).rejects.toThrow('already done')
  })
  it('never gives out a second swap while the first can still land, and lets a lost one be tried again', async () => {
    const id = await bridged()
    await swaps.prepareSwap(me, id, 100)
    await expect(swaps.prepareSwap(me, id, 100)).rejects.toThrow('may still send')
    await expect(swaps.prepareReturn(me, id)).rejects.toThrow('may still send')
    w.height = 251
    await gnoSwapTick(ctx)
    expect(await only()).toMatchObject({ state: 'solana_received', error: expect.stringContaining('was not sent') })
    await swaps.prepareSwap(me, id, 100)
    expect(await state()).toBe('solana_swap_pending')
  })
  it('two taps at once open one swap', async () => {
    const id = await bridged()
    const r = await Promise.allSettled([swaps.prepareSwap(me, id, 100), swaps.prepareSwap(me, id, 100), swaps.prepareReturn(me, id)])
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
  })
  it('ignores failed, older and different transactions, and counts one only once', async () => {
    const a = await bridged()
    await swaps.prepareSwap(me, a, 100)
    w.txs = [{ signature: 'old', slot: 999, gnot: UGNOT, usdc: 1n }, { signature: 'bad', slot: 1001, gnot: UGNOT, usdc: 1n, err: {} }, { signature: 'other', slot: 1001, gnot: 5n, usdc: 1n }, { signature: 'nothing', slot: 1001, gnot: UGNOT, usdc: 0n }]
    await gnoSwapTick(ctx)
    expect(await state()).toBe('solana_swap_pending')
    const b = await bridged()
    await swaps.prepareSwap(me, b, 100)
    w.txs = [{ signature: 'one', slot: 1002, gnot: UGNOT, usdc: 3_880_000n }]
    await gnoSwapTick(ctx)
    expect((await status.list(me)).items.map((i) => i.state).sort()).toEqual(['completed', 'solana_swap_pending'])
  })
  it.each([
    ['takes more GNOT', { takes: UGNOT + 1n, gnot: UGNOT * 2n }],
    ['gives less than the minimum', { gives: 3_860_999n }],
    ['takes too much SOL', { lamports: 10_000_001 }],
    ['hands the USDC account to someone else', { thief: true }],
    ['is paid for by someone else', { payer: Keypair.generate().publicKey }],
    ['needs another signature', { signers: 2 }],
  ])('refuses a swap that %s', async (_n, bad) => {
    const id = await bridged()
    Object.assign(w, bad)
    await expect(swaps.prepareSwap(me, id, 100)).rejects.toMatchObject({ code: 'swap_mismatch' })
    expect(await state()).toBe('solana_received')
  })
  it('opens a USDC account when there is none', async () => {
    w.hasUsdc = false
    await swaps.prepareSwap(me, await bridged(), 100)
  })
  it('keeps the GNOT with its owner when nothing trades it, and can send it back', async () => {
    const id = await bridged()
    w.route = false
    await expect(swaps.prepareSwap(me, id, 100)).rejects.toMatchObject({ code: 'no_route' })
    Object.assign(w, { route: true, fails: true })
    await expect(swaps.prepareSwap(me, id, 100)).rejects.toMatchObject({ code: 'simulation_failed' })
    Object.assign(w, { fails: false, gnot: 1n })
    await expect(swaps.prepareSwap(me, id, 100)).rejects.toMatchObject({ code: 'insufficient_balance' })
    w.gnot = UGNOT
    expect(await swaps.prepareReturn(me, id)).toMatchObject({ recipient: MINE, wallet: owner.toBase58() })
    expect(await state()).toBe('refund_pending')
    await expect(swaps.prepareSwap(me, id, 100)).rejects.toThrow('on its way back')
    const back = (s: string) => ctx.db.query(`update gno_bridge_arrivals a set status = $2 from gno_swaps s where s.return_id = a.id and s.id = $1`, [id, s])
    await back('expired')
    expect(await state()).toBe('solana_received')
    await back('arrived')
    expect(await state()).toBe('refunded')
  })
  it("is nobody else's to touch", async () => {
    const id = await bridged()
    await expect(swaps.prepareSwap(StellarKey.random().publicKey(), id, 100)).rejects.toThrow('No such swap')
  })
})
