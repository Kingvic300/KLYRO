import { describe, expect, it } from 'vitest'
import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk'
import { build, describe as explain, effects, fromUnits, stellarAction, toUnits } from '../../src/service/stellar/actions'
import { assess, lookalike } from '../../src/service/stellar/risk'
import { nativeSac } from '../../src/service/stellar/core'
import type { StellarDeployment } from '../../src/service/stellar/net'
import type { AccountState } from '../../src/service/stellar/state'

const C = (seed: number) => StrKey.encodeContract(Buffer.alloc(32, seed))
const n: StellarDeployment = {
  name: 'testnet',
  rpcUrl: 'http://unused',
  passphrase: Networks.TESTNET,
  factoryId: C(9),
  paymaster: Keypair.random(),
  xlmSac: nativeSac(Networks.TESTNET),
  usdcSac: C(8),
  usdcIssuer: Keypair.random().publicKey(),
  denylist: new Set(),
  emailGuardian: null,
  swapRouter: C(7),
}
const account = C(1)
const friend = Keypair.random().publicKey()
const state = (o: Partial<AccountState> = {}): AccountState => ({
  address: account,
  exists: true,
  passkeys: ['a'],
  limits: {},
  allowlistOn: false,
  allowlist: [],
  lock: null,
  recoveryConfig: null,
  recovery: null,
  sessionEpoch: 0,
  wasmHash: null,
  balances: { XLM: String(toUnits('100')), USDC: String(toUnits('50')) },
  ...o,
})
const run = (a: unknown, s = state(), known: string[] = [friend], exists: Record<string, boolean> = { [friend]: true }) =>
  assess({ n, account, state: s, action: stellarAction.parse(a), knownRecipients: new Set(known), exists })
const codes = (r: { code: string; level: string }[], level?: string) => r.filter((x) => !level || x.level === level).map((x) => x.code)

describe('amounts', () => {
  it('converts decimals to 7-place units exactly', () => {
    expect(toUnits('1')).toBe(10_000_000n)
    expect(toUnits('0.0000001')).toBe(1n)
    expect(toUnits('25.5')).toBe(255_000_000n)
    expect(fromUnits(255_000_000n)).toBe('25.5')
    expect(fromUnits('-10000000')).toBe('-1')
    expect(() => stellarAction.parse({ type: 'transfer', asset: 'XLM', to: friend, amount: '0.00000001' })).toThrow()
    expect(() => stellarAction.parse({ type: 'transfer', asset: 'XLM', to: friend, amount: '0' })).toThrow()
  })
})

describe('explaining actions', () => {
  it('says exactly what a transfer does and what leaves the account', () => {
    const a = stellarAction.parse({ type: 'transfer', asset: 'USDC', to: friend, amount: '25' })
    expect(explain(n, a).summary).toMatch(/sending 25 USDC to G\w{3}…\w{4} on Stellar testnet/)
    expect(effects(n, a)).toEqual([{ asset: 'USDC', delta: '-25', counterparty: friend }])
    const b = build(n, account, a)
    expect([b.contract, b.fn]).toEqual([n.usdcSac, 'transfer'])
  })
  it('maps a batch to one execute call and totals it', () => {
    const a = stellarAction.parse({ type: 'batch', transfers: [{ asset: 'XLM', to: friend, amount: '1' }, { asset: 'XLM', to: friend, amount: '2.5' }] })
    expect(build(n, account, a)).toMatchObject({ contract: account, fn: 'execute' })
    expect(explain(n, a).summary).toMatch(/2 payments totalling 3.5 XLM/)
  })
  it('explains approvals as spending rights', () => {
    const a = stellarAction.parse({ type: 'approve', asset: 'USDC', spender: friend, amount: '10', expirationLedger: 100 })
    expect(explain(n, a).summary).toMatch(/able to take up to 10 USDC/)
  })
})

describe('swaps', () => {
  const swap = { type: 'swap', from: 'XLM', to: 'USDC', amount: '10', minOut: '5.8', deadline: 2_000_000_000 }
  it('calls the router for exactly the minimum out, to this account', () => {
    const b = build(n, account, stellarAction.parse(swap))
    expect(b).toMatchObject({ contract: n.swapRouter, fn: 'swap_exact_tokens_for_tokens' })
    expect(b.args).toHaveLength(5)
    expect(effects(n, stellarAction.parse(swap))).toEqual([
      { asset: 'XLM', delta: '-10', counterparty: n.swapRouter },
      { asset: 'USDC', delta: '+5.8', counterparty: n.swapRouter },
    ])
    expect(explain(n, stellarAction.parse(swap)).summary).toMatch(/swapping 10 XLM for at least 5.8 USDC/)
    expect(() => stellarAction.parse({ ...swap, to: 'XLM' })).toThrow()
  })
  it('holds a swap to the balance, limits, lock and allowlist of the input token', () => {
    expect(codes(run({ ...swap, amount: '101' }), 'block')).toContain('balance')
    const limits = { [n.xlmSac]: { perTx: String(toUnits('5')), daily: String(toUnits('8')), spentToday: '0' } }
    expect(codes(run(swap, state({ limits })), 'block')).toContain('per_tx_limit')
    expect(codes(run(swap, state({ lock: { by: account, at: 1, byGuardian: false } })), 'block')).toContain('locked')
    expect(codes(run(swap, state({ allowlistOn: true })), 'block')).toContain('swap_allowlist')
    expect(codes(run(swap), 'block')).toEqual([])
  })
})

describe('risk checks', () => {
  it('passes an ordinary payment to a known recipient with only context', () => {
    expect(codes(run({ type: 'transfer', asset: 'XLM', to: friend, amount: '1' }), 'block')).toEqual([])
  })
  it('flags new recipients, large amounts and missing limits', () => {
    const r = run({ type: 'transfer', asset: 'XLM', to: friend, amount: '60' }, state(), [])
    expect(codes(r)).toEqual(expect.arrayContaining(['new_recipient', 'large', 'no_limit']))
  })
  it('counts a USDC fee toward the balance but not as a large transfer or a missing limit', () => {
    const fee = n.paymaster.publicKey()
    const a = stellarAction.parse({ type: 'batch', transfers: [{ asset: 'XLM', to: friend, amount: '3' }, { asset: 'USDC', to: fee, amount: '0.0051' }] })
    const s = state({ balances: { XLM: String(toUnits('100')), USDC: String(toUnits('0.0064')) } })
    const r = assess({ n, account, state: s, action: a, knownRecipients: new Set([friend, fee]), exists: { [friend]: true, [fee]: true }, feeTo: fee })
    expect(r.filter((x) => x.title.includes('USDC')).map((x) => x.code)).toEqual([])
    const broke = assess({ n, account, state: state({ balances: { XLM: String(toUnits('100')), USDC: '0' } }), action: a, knownRecipients: new Set([friend, fee]), exists: { [friend]: true, [fee]: true }, feeTo: fee })
    expect(codes(broke, 'block')).toContain('balance')
  })
  it('blocks what the contract would refuse: lock, allowlist, limits, balance', () => {
    expect(codes(run({ type: 'transfer', asset: 'XLM', to: friend, amount: '1' }, state({ lock: { by: account, at: 1, byGuardian: false } })), 'block')).toContain('locked')
    expect(codes(run({ type: 'transfer', asset: 'XLM', to: friend, amount: '1' }, state({ allowlistOn: true })), 'block')).toContain('not_allowlisted')
    const limits = { [n.xlmSac]: { perTx: String(toUnits('5')), daily: String(toUnits('8')), spentToday: String(toUnits('6')) } }
    expect(codes(run({ type: 'transfer', asset: 'XLM', to: friend, amount: '6' }, state({ limits })), 'block')).toEqual(expect.arrayContaining(['per_tx_limit', 'daily_limit']))
    expect(codes(run({ type: 'transfer', asset: 'USDC', to: friend, amount: '51' }), 'block')).toContain('balance')
  })
  it('blocks drainers, self-sends and payments to accounts that do not exist', () => {
    const drainer = Keypair.random().publicKey()
    n.denylist.add(drainer)
    expect(codes(run({ type: 'transfer', asset: 'XLM', to: drainer, amount: '1' }, state(), [], { [drainer]: true }), 'block')).toContain('denylisted')
    expect(codes(run({ type: 'transfer', asset: 'XLM', to: account, amount: '1' }, state(), [], { [account]: true }), 'block')).toContain('self')
    const ghost = Keypair.random().publicKey()
    expect(codes(run({ type: 'transfer', asset: 'XLM', to: ghost, amount: '1' }, state(), [], { [ghost]: false }), 'block')).toContain('missing')
  })
  it('blocks unlimited approvals and warns on bounded ones', () => {
    expect(codes(run({ type: 'approve', asset: 'XLM', spender: friend, amount: String(2n ** 120n), expirationLedger: 9 }), 'block')).toContain('unlimited_approval')
    expect(codes(run({ type: 'approve', asset: 'XLM', spender: friend, amount: '5', expirationLedger: 9 }), 'warn')).toContain('approval')
  })
  it('guards device and protection changes', () => {
    expect(codes(run({ type: 'remove_passkey', publicKey: 'A'.repeat(88) }), 'block')).toContain('last_passkey')
    expect(codes(run({ type: 'set_allowlist', on: false }), 'warn')).toContain('allowlist_off')
    expect(codes(run({ type: 'unlock' }, state({ lock: { by: friend, at: 1, byGuardian: true } })), 'warn')).toContain('guardian_locked')
    expect(codes(run({ type: 'create_session', sessionKey: Keypair.random().publicKey(), asset: 'XLM', limit: '5', expiresAt: Math.floor(Date.now() / 1000) + 40 * 86_400 }), 'block')).toContain('session_too_long')
  })
})

describe('natural-language search', async () => {
  const { parseQuery } = await import('../../src/service/stellar/insights')
  const now = new Date('2026-11-18T12:00:00Z') // a Wednesday
  it('reads "every payment I made last month over $20"', () => {
    expect(parseQuery('Show me every payment I made last month over $20', now)).toEqual({ kinds: ['transfer'], minUsd: 20, from: '2026-10-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z' })
  })
  it('reads assets, ranges, failures, sign-ins and addresses', () => {
    expect(parseQuery('xlm sent this week under 5', now)).toMatchObject({ kinds: ['transfer'], asset: 'XLM', maxUsd: 5, from: '2026-11-16T00:00:00.000Z' })
    expect(parseQuery('failed payments in the last 7 days', now)).toMatchObject({ status: 'failed', from: '2026-11-11T00:00:00.000Z' })
    expect(parseQuery('sign-ins yesterday', now)).toMatchObject({ kinds: ['sign_in'], from: '2026-11-17T00:00:00.000Z', to: '2026-11-18T00:00:00.000Z' })
    expect(parseQuery('payments to GABCD', now)).toMatchObject({ counterparty: 'GABCD' })
  })
})

describe('EVM smart wallet address', async () => {
  const { getAddressCalldata, passkeyOwner } = await import('../../src/gateway/evm')
  const { p256 } = await import('@noble/curves/nist.js')
  it('encodes factory.getAddress([abi.encode(x, y)], 0) for a passkey', async () => {
    const sk = p256.utils.randomSecretKey()
    const pub = p256.getPublicKey(sk, true)
    const u = p256.getPublicKey(sk, false)
    expect(passkeyOwner(pub)).toBe(Buffer.from(u.slice(1)).toString('hex'))
    const cd = getAddressCalldata(pub)
    const { keccak_256 } = await import('@noble/hashes/sha3.js')
    expect(cd.slice(2, 10)).toBe(Buffer.from(keccak_256(new TextEncoder().encode('getAddress(bytes[],uint256)')).slice(0, 4)).toString('hex'))
    expect(cd.slice(-128)).toBe(passkeyOwner(pub)) // the owner bytes close the calldata
    expect(cd.length).toBe(2 + 8 + 64 * 5 + 128) // selector, offset, nonce, length, item offset, item length, 64 bytes
  })
})

describe('exchange addresses that need a memo', () => {
  const exchange = Keypair.random().publicKey()
  const send = (to: string, memo: Record<string, string>) =>
    assess({ n, account, state: state(), action: stellarAction.parse({ type: 'transfer', asset: 'USDC', to, amount: '5' }), knownRecipients: new Set([to]), exists: { [to]: true }, memoRequired: memo })

  it('blocks a plain address that needs a memo, naming the exchange', () => {
    const r = send(exchange, { [exchange]: 'Binance Deposits' })
    expect(codes(r, 'block')).toContain('memo_required')
    expect(r.find((x) => x.code === 'memo_required')!.title).toBe('Binance Deposits needs a memo')
  })
  it('leaves other addresses alone', () => {
    expect(codes(send(friend, { [exchange]: '' }))).not.toContain('memo_required')
  })
})

describe('address poisoning', () => {
  // Same first four and last four characters as `friend`, different middle.
  const fake = (() => {
    for (;;) {
      const k = Keypair.random().publicKey()
      const f = friend.slice(0, 5) + k.slice(5, 52) + friend.slice(-4)
      if (f !== friend && StrKey.isValidEd25519PublicKey(f)) return f
    }
  })()
  const send = (to: string) => run({ type: 'transfer', asset: 'USDC', to, amount: '5' }, state(), [friend], { [friend]: true, [to]: true })

  it('blocks an address that only looks like one you have paid', () => {
    expect(lookalike(fake, [friend])).toBe(friend)
    expect(codes(send(fake), 'block')).toContain('lookalike')
  })
  it('does not flag the real address or an unrelated new one', () => {
    expect(codes(send(friend))).not.toContain('lookalike')
    const stranger = Keypair.random().publicKey()
    expect(codes(send(stranger))).not.toContain('lookalike')
    expect(codes(send(stranger))).toContain('new_recipient')
  })
})
