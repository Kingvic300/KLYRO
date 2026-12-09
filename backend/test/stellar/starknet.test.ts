import { describe, expect, it } from 'vitest'
import { byteArray as snByteArray, CallData, hash } from 'starknet'
import { p256 } from '@noble/curves/nist.js'
import { accountAddress, byteArray, callsCalldata, constructorCalldata, normalize, salt, selector, signingHash, u256 } from '../../src/gateway/starknet'
import { build, describe as explain, effects, fromUnits, starknetAction, toUnits } from '../../src/service/starknet/actions'
import { assess } from '../../src/service/starknet/risk'
import type { StarknetDeployment } from '../../src/service/starknet/net'
import type { AccountState } from '../../src/service/starknet/state'

const tok = (symbol: string, contract: string, decimals: number) => ({ symbol, name: symbol, contract: normalize(contract), decimals, coin: '' })
const n = {
  name: 'sepolia',
  chainId: '0x534e5f5345504f4c4941',
  relayerAddress: normalize('0xfee'),
  factory: normalize('0xfac'),
  accountClass: normalize('0xc1a55'),
  tokens: { STRK: tok('STRK', '0x5174', 18), ETH: tok('ETH', '0xe74', 18), USDC: tok('USDC', '0x05dc', 6) },
  denylist: new Set([normalize('0xbad')]),
  maxFeeFri: 10n ** 19n,
} as unknown as StarknetDeployment
const account = normalize('0x1234')
const bob = normalize('0x999')
const key = Buffer.from(p256.getPublicKey(p256.utils.randomSecretKey(), false)).toString('base64')
const state = (o: Partial<AccountState> = {}): AccountState => ({
  address: account,
  exists: true,
  passkeys: [key],
  limits: {},
  allowlistOn: false,
  allowlist: [],
  lock: null,
  recoveryConfig: null,
  recovery: null,
  sessionEpoch: 0,
  balances: { STRK: (10n ** 20n).toString(), ETH: '0', USDC: '50000000' },
  nonce: '0',
  classHash: null,
  ...o,
})
const run = (action: unknown, s = state(), extra: Partial<Parameters<typeof assess>[0]> = {}) =>
  assess({ n, account, state: s, action: starknetAction.parse(action), knownRecipients: new Set([bob]), exists: { [bob]: true }, feeTo: n.relayerAddress, ...extra })
const codes = (r: ReturnType<typeof assess>, level?: string) => r.filter((x) => !level || x.level === level).map((x) => x.code)

describe('Starknet encoding', () => {
  it('serializes a ByteArray like starknet.js', () => {
    for (const s of ['', 'abc', 'x'.repeat(31), '{"type":"webauthn.get","challenge":"' + 'A'.repeat(43) + '","origin":"https://klyro.usestakesync.xyz"}']) {
      expect(byteArray(new TextEncoder().encode(s))).toEqual(CallData.compile(snByteArray.byteArrayFromString(s)).map((x) => BigInt(x).toString()))
    }
  })

  it('serializes calls as Array<Call>', () => {
    const calls = [{ to: '0x1', selector: selector('transfer'), calldata: ['0x2', '3', '0'] }]
    expect(callsCalldata(calls)).toEqual(['1', '0x1', selector('transfer'), '3', '0x2', '3', '0'])
  })

  it('predicts the factory address with the standard Starknet formula', () => {
    const [x, y, rp] = [11n, 22n, 33n]
    const a = accountAddress(n.factory, n.accountClass, x, y, rp)
    expect(a).toBe(normalize(hash.calculateContractAddressFromHash(salt(x, y, rp).toString(), n.accountClass, constructorCalldata(x, y, rp), n.factory)))
    expect(accountAddress(n.factory, n.accountClass, x, y, rp + 1n)).not.toBe(a)
  })

  it('binds the signing hash to the chain, account, nonce, expiry and calls', () => {
    const calls = [{ to: '0x5678', selector: selector('transfer'), calldata: ['0x999', ...u256(100n)] }]
    const h = signingHash(n.chainId, account, 0n, 1000n, calls)
    expect(signingHash(n.chainId, account, 1n, 1000n, calls)).not.toBe(h)
    expect(signingHash('0x534e5f4d41494e', account, 0n, 1000n, calls)).not.toBe(h)
    expect(signingHash(n.chainId, account, 0n, 1000n, [{ ...calls[0], calldata: ['0x999', ...u256(101n)] }])).not.toBe(h)
  })
})

describe('Starknet actions', () => {
  it('uses each token’s own decimals', () => {
    expect(toUnits('1.5', 6)).toBe(1_500_000n)
    expect(toUnits('1.5', 18)).toBe(15n * 10n ** 17n)
    expect(fromUnits(1_500_000n, 6)).toBe('1.5')
    expect(() => toUnits('0.0000001', 6)).toThrow()
  })

  it('builds a transfer, fees first', () => {
    const a = starknetAction.parse({ type: 'transfer', asset: 'USDC', to: '0x999', amount: '2' })
    const calls = build(n, account, a, [{ asset: 'USDC', to: n.relayerAddress, amount: '0.01' }])
    expect(calls).toEqual([
      { to: n.tokens.USDC.contract, selector: selector('transfer'), calldata: [n.relayerAddress, '10000', '0'] },
      { to: n.tokens.USDC.contract, selector: selector('transfer'), calldata: [bob, '2000000', '0'] },
    ])
    expect(effects(n, a)).toEqual([{ asset: 'USDC', delta: '-2', counterparty: bob }])
    expect(explain(n, a).title).toBe('Send 2 USDC')
  })

  it('sends settings to the account itself, never with a fee', () => {
    const a = starknetAction.parse({ type: 'set_limit', asset: 'STRK', perTx: '10', daily: '50' })
    expect(build(n, account, a)).toEqual([{ to: account, selector: selector('set_limit'), calldata: [n.tokens.STRK.contract, ...u256(10n * 10n ** 18n), ...u256(50n * 10n ** 18n)] }])
    expect(() => build(n, account, a, [{ asset: 'USDC', to: n.relayerAddress, amount: '0.01' }])).toThrow(/cannot carry a fee/)
    expect(build(n, account, starknetAction.parse({ type: 'set_recovery', guardians: ['0x777'], threshold: 1, timelockSecs: 600 }))[0].calldata).toEqual(['1', normalize('0x777'), '1', '600'])
  })

  it('refuses addresses from other networks', () => {
    expect(starknetAction.safeParse({ type: 'transfer', asset: 'USDC', to: 'GAXLYWHWY5TEKEVRN6BJYTKJF6IBDQJZP7DC5XMWM4UOEEF5IK4XB2XM', amount: '1' }).success).toBe(false)
  })
})

describe('Starknet risk checks', () => {
  it('passes an ordinary payment', () => {
    expect(codes(run({ type: 'transfer', asset: 'USDC', to: bob, amount: '1' }), 'block')).toEqual([])
  })

  it('blocks what the account would refuse', () => {
    const t = { type: 'transfer', asset: 'USDC', to: bob, amount: '10' }
    expect(codes(run(t, state({ lock: { by: account, at: 1, byGuardian: false } })))).toContain('locked')
    expect(codes(run(t, state({ allowlistOn: true })))).toContain('not_allowlisted')
    expect(codes(run(t, state({ limits: { [n.tokens.USDC.contract]: { perTx: '5000000', daily: '100000000', spentToday: '0' } } })))).toContain('per_tx_limit')
    expect(codes(run(t, state({ limits: { [n.tokens.USDC.contract]: { perTx: '100000000', daily: '15000000', spentToday: '10000000' } } })))).toContain('daily_limit')
    expect(codes(run({ ...t, amount: '51' }))).toContain('balance')
    expect(codes(run({ ...t, to: '0xbad' }))).toContain('denylisted')
    expect(codes(run({ type: 'approve', asset: 'USDC', spender: bob, amount: String(2n ** 100n) }))).toContain('unlimited_approval')
    expect(codes(run({ type: 'remove_passkey', publicKey: key }))).toContain('last_passkey')
  })

  it('refuses a device that is not on the deployed account', () => {
    expect(codes(run({ type: 'transfer', asset: 'USDC', to: bob, amount: '1' }, state(), { signer: 'other' }))).toContain('device_not_added')
  })

  it('applies settings from the start, and refuses a payment from an empty account', () => {
    const empty = state({ exists: false, passkeys: [], balances: { STRK: '0', ETH: '0', USDC: '0' } })
    // The account exists from sign-up: a protection set on the wallet lands here too.
    expect(codes(run({ type: 'lock' }, empty), 'block')).toEqual([])
    expect(codes(run({ type: 'transfer', asset: 'USDC', to: '0x999', amount: '1' }, empty))).toContain('not_live')
    expect(codes(run({ type: 'lock' }, state({ exists: false })), 'block')).toEqual([])
  })
})
