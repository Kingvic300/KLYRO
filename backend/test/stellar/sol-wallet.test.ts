/**
 * The wallet's own Solana account: the key and the transaction made on the phone (frontend/src/lib/sol.ts, solTx.ts), checked with
 * Solana's own library, and the server that keeps the address and passes payments on.
 */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { describe, expect, it, vi } from 'vitest'
import { solArrived, solPaymentId, solBalance, solSendInfo, solStatus, SOL_USDC, SOL_USDT, tokenAccountOf, validSolAddress } from '../../src/gateway/solana-wallet'
import { forgetSwitches } from '../../src/chains/switches'

vi.mock('../../src/service/identity.service', () => ({ identityOf: async () => ({ id: 'i1', publicKey: Buffer.alloc(33, 2) }) }))
vi.mock('../../src/service/stellar/buy', () => ({ btcAddressOf: async (c: { btc?: string }) => c.btc ?? null }))
vi.mock('../../src/service/stellar/locks', () => ({ assertNotLocked: async () => {} }))
vi.mock('../../src/utils/ratelimit', () => ({ rateLimit: async () => {} }))
const T = await import('../../../frontend/src/lib/solTx')
const { SolWalletService } = await import('../../src/service/sol-wallet.service')

const seed = new Uint8Array(32).fill(7)
const me = Keypair.fromSeed(seed).publicKey
const them = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey
const klyro = Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey
const USDC = new PublicKey(T.SOL_USDC)
const USDT = new PublicKey(T.SOL_USDT)
const usdcAccountOf = (owner: string) => tokenAccountOf(owner, SOL_USDC)
const BLOCK = '14X9gUsKsAhkSGAugfANMeuJzEKFUofCBUGqLBr7EzhP'
const info = (over: object = {}) => ({ address: me.toBase58(), lamports: '50000000', usdc: '9000000', usdt: '4000000', blockhash: BLOCK, lastValidBlockHeight: 100, rent: { account: 329_600, token: 754_475 }, to: { address: them.toBase58(), exists: true, plain: true, usdcAccount: true, usdtAccount: true }, klyroFee: null, ...over })
const send = (i: ReturnType<typeof info>, asset: 'SOL' | 'USDC' | 'USDT', units: bigint | null) => T.buildSol(seed, i, T.planSol(i, asset, units), them.toBase58())
const bytes = (b64: string) => Transaction.from(Buffer.from(b64, 'base64'))
const budget = (units: number) => [ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 })]
const same = (tx: string, want: Transaction) => {
  want.feePayer = me
  want.recentBlockhash = BLOCK
  const got = bytes(tx)
  expect(got.verifySignatures()).toBe(true)
  const flat = (t: Transaction) => t.instructions.map((x) => ({ p: x.programId.toBase58(), d: Buffer.from(x.data).toString('hex'), k: x.keys.map((k) => k.pubkey.toBase58()) }))
  expect(flat(got)).toEqual(flat(want))
  // Who signs and what may change, for each account.
  const roles = (t: Transaction) => { const m = t.compileMessage(); return Object.fromEntries(m.accountKeys.map((k, i) => [k.toBase58(), [m.isAccountSigner(i), m.isAccountWritable(i)]])) }
  expect(roles(got)).toEqual(roles(want))
}

describe('the transaction the phone signs', () => {
  it('is what Solana’s own library builds for SOL, with Klyro’s fee', () => {
    const i = info({ klyroFee: { address: klyro.toBase58(), lamports: '70000' } })
    same(send(i, 'SOL', 1_000_000n).tx, new Transaction().add(...budget(2_000), SystemProgram.transfer({ fromPubkey: me, toPubkey: them, lamports: 1_000_000 }), SystemProgram.transfer({ fromPubkey: me, toPubkey: klyro, lamports: 70_000 })))
  })
  it('and for USDC, opening the recipient’s account when there is none', () => {
    const [mine, theirs] = [getAssociatedTokenAddressSync(USDC, me), getAssociatedTokenAddressSync(USDC, them)]
    expect(T.tokenAccount(them.toBase58(), 'USDC')).toBe(theirs.toBase58())
    expect(usdcAccountOf(me.toBase58())).toBe(mine.toBase58())
    same(send(info(), 'USDC', 2_500_000n).tx, new Transaction().add(...budget(90_000), createAssociatedTokenAccountIdempotentInstruction(me, theirs, them, USDC), createTransferCheckedInstruction(mine, USDC, theirs, me, 2_500_000n, 6)))
  })
  it('and for USDT, moving Tether’s token and no other', () => {
    const [mine, theirs] = [getAssociatedTokenAddressSync(USDT, me), getAssociatedTokenAddressSync(USDT, them)]
    expect(SOL_USDT).toBe(T.SOL_USDT)
    expect(T.tokenAccount(them.toBase58(), 'USDT')).toBe(theirs.toBase58())
    expect(tokenAccountOf(me.toBase58(), SOL_USDT)).toBe(mine.toBase58())
    same(send(info(), 'USDT', 2_500_000n).tx, new Transaction().add(...budget(90_000), createAssociatedTokenAccountIdempotentInstruction(me, theirs, them, USDT), createTransferCheckedInstruction(mine, USDT, theirs, me, 2_500_000n, 6)))
  })
  it('refuses another wallet’s key, a swapped recipient, a program and a token account', () => {
    const i = info()
    const plan = T.planSol(i, 'SOL', 1_000_000n)
    expect(() => T.buildSol(new Uint8Array(32).fill(8), i, plan, them.toBase58())).toThrow(/does not open/)
    expect(() => T.buildSol(seed, i, plan, klyro.toBase58())).toThrow(/address changed/)
    expect(() => T.buildSol(seed, info({ to: { address: them.toBase58(), exists: true, plain: false, usdcAccount: false } }), plan, them.toBase58())).toThrow(/token account/)
    expect(T.parseSolAddress(usdcAccountOf(them.toBase58()))).toBeNull()
    expect(validSolAddress(usdcAccountOf(them.toBase58()))).toBe(false)
    expect(validSolAddress('11111111111111111111111111111111')).toBe(false)
  })
})

describe('what a send costs and leaves', () => {
  it('sends everything down to nothing, but never strands an account below Solana’s least', () => {
    const p = T.planSol(info(), 'SOL', null)
    expect(p.units + p.network).toBe(50_000_000n)
    expect(() => T.planSol(info(), 'SOL', 50_000_000n - T.networkFee('SOL') - 1n)).toThrow(/keep/)
    expect(() => T.planSol(info(), 'SOL', 50_000_000n)).toThrow(/Not enough/)
  })
  it('a new address must get enough to exist', () => {
    const fresh = info({ to: { address: them.toBase58(), exists: false, plain: true, usdcAccount: false } })
    expect(() => T.planSol(fresh, 'SOL', 1_000n)).toThrow(/new/)
    expect(T.planSol(fresh, 'USDC', 1n).opening).toBe(754_475n)
  })
  it('counts USDT apart from USDC: its balance, and whether the recipient can take it', () => {
    expect(() => T.planSol(info(), 'USDT', 4_000_001n)).toThrow(/that much USDT/)
    expect(T.planSol(info(), 'USDT', null).units).toBe(4_000_000n)
    const noUsdt = info({ to: { address: them.toBase58(), exists: true, plain: true, usdcAccount: true, usdtAccount: false } })
    expect(T.planSol(noUsdt, 'USDT', 1n).opening).toBe(754_475n)
    expect(T.planSol(noUsdt, 'USDC', 1n).opening).toBe(0n)
    // A server from before USDT says nothing of it: nothing to send, never a guess.
    expect(() => T.planSol(info({ usdt: undefined }), 'USDT', 1n)).toThrow(/that much USDT/)
  })
  it('USDC needs SOL for the fee, and a fee above the cap is never signed', () => {
    expect(() => T.planSol(info({ lamports: '1000' }), 'USDC', 1n)).toThrow(/paid in SOL/)
    expect(() => T.planSol(info({ klyroFee: { address: klyro.toBase58(), lamports: '1000001' } }), 'SOL', 1n)).toThrow(/fee/)
  })
  it('reads typed amounts exactly', () => {
    expect(T.toSolUnits('0.000000001', 'SOL')).toBe(1n)
    expect(T.toSolUnits('1.0000001', 'USDC')).toBeNull()
    expect(T.toSolUnits('0', 'SOL')).toBeNull()
    expect(T.solText(1_050_000_000n)).toBe('1.05')
  })
})

/** Solana, answering with what a test says. */
function setup(over: { answer?: (method: string) => unknown; btc?: string; stored?: string | null } = {}) {
  forgetSwitches()
  let stored = over.stored ?? null
  const asked: string[] = []
  const ctx = {
    btc: over.btc,
    cfg: { SOL_WALLETS_ENABLED: true, BTC_WALLETS_ENABLED: true, STELLAR_NETWORK: 'mainnet', SOLANA_WALLET_RPC_URL: 'https://sol.test', EVM_FEE_MIN_USD: 0.01 },
    log: { error() {}, warn() {} },
    db: { query: async (sql: string, args: unknown[] = []) => (/insert into sol_wallets/.test(sql) ? ((stored ??= args[1] as string), { rows: [{ address: stored }] }) : /from sol_wallets/.test(sql) ? { rows: stored ? [{ address: stored }] : [] } : { rows: [] }) },
    fetch: async (_u: string, o: { body: string }) => {
      const { method } = JSON.parse(o.body)
      asked.push(method)
      const a = over.answer?.(method)
      if (a === undefined) throw new Error('down')
      return { ok: true, json: async () => a }
    },
  }
  return { svc: new SolWalletService(ctx as never), ctx: ctx as never, asked }
}

describe('the server', () => {
  it('keeps one address, only after the Bitcoin one, and never another', async () => {
    await expect(setup().svc.register('C', me.toBase58())).rejects.toMatchObject({ code: 'no_btc_wallet' })
    const { svc } = setup({ btc: 'bc1q' })
    expect(await svc.register('C', me.toBase58())).toMatchObject({ address: me.toBase58(), balanceKnown: false })
    await expect(svc.register('C', them.toBase58())).rejects.toMatchObject({ code: 'sol_address_set' })
  })
  it('reads each token from its own account, for the wallet and for the recipient', async () => {
    const token = (mint: string, amount: string) => ({ lamports: 1, owner: 'T', data: { parsed: { info: { mint, tokenAmount: { amount } } } } })
    const wallet = { lamports: 7, owner: '11111111111111111111111111111111', data: [] }
    const answer = (value: unknown[]) => (m: string) => ({ result: m === 'getMultipleAccounts' ? { value } : m === 'getLatestBlockhash' ? { value: { blockhash: BLOCK, lastValidBlockHeight: 9 } } : 5 })
    expect(await solBalance(setup({ answer: answer([wallet, token(SOL_USDC, '11'), token(SOL_USDT, '22')]) }).ctx, me.toBase58())).toEqual({ lamports: '7', usdc: '11', usdt: '22' })
    // A token of another mint is never counted.
    expect(await solBalance(setup({ answer: answer([wallet, null, token(SOL_USDC, '22')]) }).ctx, me.toBase58())).toEqual({ lamports: '7', usdc: '0', usdt: '0' })
    const i = await solSendInfo(setup({ answer: answer([wallet, token(SOL_USDC, '11'), token(SOL_USDT, '22'), wallet, null, token(SOL_USDT, '0')]) }).ctx, me.toBase58(), them.toBase58())
    expect(i).toMatchObject({ usdc: '11', usdt: '22', to: { exists: true, plain: true, usdcAccount: false, usdtAccount: true } })
  })
  it('passes on only a payment signed by this wallet', async () => {
    const tx = send(info(), 'SOL', 1_000_000n)
    expect(solPaymentId(tx.tx, me.toBase58())).toBe(tx.id)
    expect(solPaymentId(tx.tx, them.toBase58())).toBeNull()
    const broken = Buffer.from(tx.tx, 'base64')
    broken[broken.length - 1]! ^= 1
    expect(solPaymentId(broken.toString('base64'), me.toBase58())).toBeNull()
    const other = setup({ stored: them.toBase58(), answer: () => ({ result: 'x' }) })
    await expect(other.svc.broadcast('C', tx.tx)).rejects.toMatchObject({ code: 'sol_not_yours' })
    expect(other.asked).toEqual([])
  })
  it('tells a refusal from no answer', async () => {
    const { tx, id } = send(info(), 'SOL', 1_000_000n)
    const on = (answer?: (m: string) => unknown) => setup({ stored: me.toBase58(), answer }).svc.broadcast('C', tx)
    expect(await on(() => ({ result: id }))).toEqual({ id })
    expect(await on(() => ({ error: { code: -32002, message: 'This transaction has already been processed' } }))).toEqual({ id })
    await expect(on(() => ({ error: { code: -32002, message: 'insufficient lamports' } }))).rejects.toMatchObject({ code: 'sol_rejected', status: 422 })
    await expect(on()).rejects.toMatchObject({ code: 'solana_unavailable' })
  })
  it('calls a payment expired only when it can never land', async () => {
    const at = (status: unknown, height: number) => solStatus(setup({ answer: (m) => (m === 'getBlockHeight' ? { result: height } : { result: { value: [status] } }) }).ctx, 'x', 100)
    expect(await at(null, 100)).toBe('pending')
    expect(await at(null, 101)).toBe('expired')
    expect(await at({ err: null, confirmationStatus: 'confirmed' }, 500)).toBe('done')
    expect(await at({ err: null, confirmationStatus: 'processed' }, 500)).toBe('pending')
    expect(await at({ err: { x: 1 }, confirmationStatus: 'confirmed' }, 1)).toBe('failed')
  })
})

describe('bought with naira: did it reach the wallet?', () => {
  const [mine, solver] = [me.toBase58(), them.toBase58()]
  const id = '5'.repeat(88)
  const tx = (over: object = {}) => ({ result: { meta: { err: null, preBalances: [9, 0], postBalances: [4, 5], ...over }, transaction: { message: { accountKeys: [{ pubkey: solver }, { pubkey: mine }] } } } })
  const ask = (answer: unknown, mint: string | null = null, tid = id) => solArrived(setup({ answer: () => answer }).ctx, tid, mine, mint)
  const held = (amount: string, mint = T.SOL_USDC, owner = mine) => [{ accountIndex: 1, mint, owner, uiTokenAmount: { amount } }]
  it('SOL: only when the balance rose in a transaction that worked', async () => {
    expect(await ask(tx())).toBe(true)
    expect(await ask(tx({ postBalances: [9, 0] }))).toBe(false)
    expect(await ask(tx({ err: {} }))).toBe(false)
    expect(await ask(tx(), null, '0xabc')).toBe(false)
    // Not shown yet is not a no: it is asked again.
    await expect(ask({ result: null })).rejects.toMatchObject({ code: 'solana_unavailable' })
  })
  it('USDC: the real one, to this wallet', async () => {
    expect(await ask(tx({ postTokenBalances: held('5') }), T.SOL_USDC)).toBe(true)
    expect(await ask(tx({ preTokenBalances: held('5'), postTokenBalances: held('5') }), T.SOL_USDC)).toBe(false)
    expect(await ask(tx({ postTokenBalances: held('5', solver) }), T.SOL_USDC)).toBe(false)
    expect(await ask(tx({ postTokenBalances: held('5', T.SOL_USDC, solver).map((h) => ({ ...h, accountIndex: 0 })) }), T.SOL_USDC)).toBe(false)
  })
})

it('the seed comes from the Bitcoin key, the same way for ever', () => {
  const s = T.solSeed(new Uint8Array(32).fill(1))
  expect(T.solAddressOf(s)).toBe(Keypair.fromSeed(s).publicKey.toBase58())
  // Changing this address would lock people out of their money.
  expect(T.solAddressOf(s)).toBe('97NwQ4SWaFKgossHDfSev7z7djJZs7qGn29MvmzdSyAX')
})
