/**
 * The device-side Starknet check (sdk/src/verify-starknet.ts) against what the server really builds:
 * calls from service/starknet/actions.ts build(), the hash from gateway/starknet.ts signingHash().
 * Offline. Each refusal case changes one thing an attacker controlling the server could change.
 */
import { describe, expect, it } from 'vitest'
import { p256 } from '@noble/curves/nist.js'
import { PayloadMismatch, checkStarknetPayload, type SnCall, type StarknetCheck } from '@klyro/sdk/verify/starknet'
import { challengeBytes, normalize, selector, signingHash, u256 } from '../../src/gateway/starknet'
import { build, type FeeTransfer, type StarknetAction } from '../../src/service/starknet/actions'
import type { StarknetDeployment } from '../../src/service/starknet/net'

const tok = (symbol: string, contract: string, decimals: number) => ({ symbol, name: symbol, contract: normalize(contract), decimals, coin: '' })
// Sepolia, with the token contracts the device pins.
const n = {
  name: 'sepolia',
  chainId: '0x534e5f5345504f4c4941',
  relayerAddress: normalize('0xfee'),
  tokens: {
    STRK: tok('STRK', '0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d', 18),
    ETH: tok('ETH', '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7', 18),
    USDC: tok('USDC', '0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343', 6),
  },
} as unknown as StarknetDeployment
const EXCHANGE = normalize('0x02c56e8b00dbe2a71e57472685378fc8988bba947e9a99b26a00fade2b4fe7c2')
const account = normalize('0x1234')
const bob = normalize('0x999')
const eve = normalize('0xe7e')
const NOW = 1_800_000_000
const key = Buffer.from(p256.getPublicKey(p256.utils.randomSecretKey(), true)).toString('base64')

function prepared(action: StarknetAction, calls: SnCall[], o: Partial<StarknetCheck> = {}): StarknetCheck {
  const nonce = 7n
  const expiresAt = NOW + 600
  return { calls, payload: challengeBytes(signingHash(n.chainId, account, nonce, BigInt(expiresAt), calls)), account, network: 'sepolia', nonce: nonce.toString(), expiresAt, action: action as never, feeCollector: n.relayerAddress, now: NOW, ...o }
}
const ok = (action: StarknetAction, fees: FeeTransfer[] = [], route: SnCall[] = []) => prepared(action, build(n, account, action, fees, route))
/** Rehashes changed calls, as a lying server would, so only the call check can catch it. */
const rehash = (c: StarknetCheck, calls: SnCall[]) => prepared(c.action as StarknetAction, calls, { feeCollector: c.feeCollector })
const refused = (c: StarknetCheck, why?: RegExp) => {
  expect(() => checkStarknetPayload(c)).toThrow(PayloadMismatch)
  if (why) expect(() => checkStarknetPayload(c)).toThrow(why)
}

const send: StarknetAction = { type: 'transfer', asset: 'USDC', to: bob, amount: '12.5' }
const fee: FeeTransfer = { asset: 'USDC', to: n.relayerAddress, amount: '0.05' }

describe('Starknet payloads, checked on the device', () => {
  it('the device hash equals the server hash', () => {
    const c = ok(send)
    expect(checkStarknetPayload(c)).toEqual({ calls: 1, fee: 0n })
  })

  it('accepts payments, approvals and every settings change as the server builds them', () => {
    const swapless: StarknetAction[] = [
      send,
      { type: 'batch', transfers: [{ asset: 'STRK', to: bob, amount: '1' }, { asset: 'ETH', to: eve, amount: '0.001' }] },
      { type: 'approve', asset: 'USDC', spender: bob, amount: '3' },
      { type: 'set_limit', asset: 'USDC', perTx: '100', daily: '500' },
      { type: 'remove_limit', asset: 'STRK' },
      { type: 'set_allowlist', on: true },
      { type: 'allow', address: bob, label: 'Bob' },
      { type: 'disallow', address: bob },
      { type: 'lock' },
      { type: 'unlock' },
      { type: 'add_passkey', publicKey: key, label: 'Laptop' },
      { type: 'remove_passkey', publicKey: key },
      { type: 'create_session', sessionKey: '0x1abc', asset: 'USDC', limit: '20', expiresAt: NOW + 86_400, recipient: bob },
      { type: 'revoke_session', sessionKey: '0x1abc' },
      { type: 'set_recovery', guardians: [bob, eve], threshold: 2, timelockSecs: 86_400 },
      { type: 'cancel_recovery' },
      { type: 'guardian_approve', ward: bob, newKey: key },
      { type: 'upgrade', classHash: '0xc1a55' },
    ]
    for (const a of swapless) expect(() => checkStarknetPayload(ok(a)), a.type).not.toThrow()
    expect(checkStarknetPayload(ok(send, [fee])).fee).toBe(50_000n)
  })

  it('refuses a payload that is not the hash of the calls', () => {
    const c = ok(send)
    refused({ ...c, payload: c.payload.map((b, i) => (i === 31 ? b ^ 1 : b)) }, /not the hash/)
    refused({ ...c, nonce: '8' }, /not the hash/)
    refused({ ...c, expiresAt: c.expiresAt + 1 }, /not the hash/)
  })

  it('refuses a payload that stays valid too long', () => {
    const c = ok(send)
    refused(prepared(send, c.calls, { expiresAt: NOW + 3600 }), /too long/)
  })

  it('refuses a payment to someone else, of more, or in another token', () => {
    const [call] = ok(send).calls
    refused(rehash(ok(send), [{ ...call!, calldata: [eve, ...call!.calldata.slice(1)] }]), /not the ones asked for/)
    refused(rehash(ok(send), [{ ...call!, calldata: [bob, ...u256(12_500_001n)] }]))
    refused(rehash(ok(send), [{ ...call!, to: n.tokens.STRK.contract }]))
  })

  it('refuses an extra call, a fee too high, a fee to someone else, or a fee on a settings change', () => {
    const pay = ok(send).calls
    refused(rehash(ok(send), [...pay, { to: n.tokens.USDC.contract, selector: selector('transfer'), calldata: [eve, ...u256(1n)] }]))
    refused(rehash(ok(send), [{ to: n.tokens.USDC.contract, selector: selector('transfer'), calldata: [n.relayerAddress, ...u256(1_000_001n)] }, ...pay]), /fee is too high/)
    refused(rehash(ok(send), [{ to: n.tokens.USDC.contract, selector: selector('transfer'), calldata: [eve, ...u256(50_000n)] }, ...pay]))
    const lock = ok({ type: 'lock' })
    refused(rehash(lock, [{ to: n.tokens.USDC.contract, selector: selector('transfer'), calldata: [n.relayerAddress, ...u256(50_000n)] }, ...lock.calls]))
  })

  it('refuses a settings change to something else: another key, another guardian, another account', () => {
    const add = ok({ type: 'add_passkey', publicKey: key, label: 'Laptop' })
    const other = Buffer.from(p256.getPublicKey(p256.utils.randomSecretKey(), true)).toString('base64')
    refused(rehash(add, build(n, account, { type: 'add_passkey', publicKey: other, label: 'Laptop' })))
    const rec = ok({ type: 'set_recovery', guardians: [bob, eve], threshold: 2, timelockSecs: 86_400 })
    refused(rehash(rec, build(n, account, { type: 'set_recovery', guardians: [bob, eve], threshold: 1, timelockSecs: 86_400 })))
    refused(rehash(rec, build(n, normalize('0x5678'), { type: 'set_recovery', guardians: [bob, eve], threshold: 2, timelockSecs: 86_400 })))
    refused(rehash(ok({ type: 'unlock' }), build(n, account, { type: 'upgrade', classHash: '0xbad' })))
  })

  /** A swap as the server builds it: Klyro's fee, then AVNU's approve and multi_route_swap. */
  const swap: StarknetAction = { type: 'swap', from: 'STRK', to: 'USDC', amount: '1', minOut: '0.041126', quoteId: 'q' }
  const sold = 10n ** 18n
  const swapFee = (sold * 20n) / 10_000n
  const route = (o: { min?: bigint; to?: string; bps?: bigint; exchange?: string; buy?: string; amountIn?: bigint } = {}): SnCall[] => {
    const amountIn = o.amountIn ?? sold - swapFee
    const ex = o.exchange ?? EXCHANGE
    return [
      { to: n.tokens.STRK.contract, selector: selector('transfer'), calldata: [n.relayerAddress, ...u256(swapFee)] },
      { to: n.tokens.STRK.contract, selector: selector('approve'), calldata: [ex, ...u256(amountIn)] },
      { to: ex, selector: selector('multi_route_swap'), calldata: [n.tokens.STRK.contract, ...u256(amountIn), o.buy ?? n.tokens.USDC.contract, ...u256(41_542n), ...u256(o.min ?? 41_126n), o.to ?? account, `0x${(o.bps ?? 0n).toString(16)}`, '0x0', '0x1', '0x5'].map(String) },
    ]
  }

  it('accepts a swap as AVNU builds it, with Klyro fee first', () => {
    expect(checkStarknetPayload(ok(swap, [], route())).fee).toBe(swapFee)
  })

  it('refuses a swap that pays someone else, returns less, takes a fee, or goes elsewhere', () => {
    refused(ok(swap, [], route({ to: eve })), /pays someone else/)
    refused(ok(swap, [], route({ min: 41_125n })), /less than the minimum/)
    refused(ok(swap, [], route({ bps: 30n })), /extra fee/)
    refused(ok(swap, [], route({ exchange: eve })), /approves something else|unknown exchange/)
    refused(ok(swap, [], route({ buy: n.tokens.ETH.contract })), /buys something else/)
    refused(ok(swap, [], route({ amountIn: sold })), /approves something else|sells something else/)
  })

  it('refuses a swap fee above 1%', () => {
    const r = route()
    const big = (sold * 101n) / 10_000n
    r[0] = { ...r[0]!, calldata: [n.relayerAddress, ...u256(big)] }
    r[1] = { ...r[1]!, calldata: [EXCHANGE, ...u256(sold - big)] }
    r[2] = { ...r[2]!, calldata: [r[2]!.calldata[0]!, ...u256(sold - big), ...r[2]!.calldata.slice(3)] }
    refused(ok(swap, [], r), /swap fee is too high/)
  })
})
