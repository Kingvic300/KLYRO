/**
 * The client-side EVM check (@klyro/sdk/verify/evm) against operations shaped like the server's
 * (transferCall, ownerSync, executeBatch), and against what a compromised server might build instead.
 */
import { describe, expect, it } from 'vitest'
import { encodeFunctionData, parseUnits, type Address, type Hex } from 'viem'
import { entryPoint06Address, getUserOperationHash } from 'viem/account-abstraction'
import { checkEvmSend } from '@klyro/sdk/verify/evm'
import { ownerSync, transferCall, WALLET_ABI, type EvmNet } from '../../src/gateway/evm-wallet'

const addr = (c: string) => `0x${c.repeat(40)}` as Address
const me = addr('1')
const bob = addr('2')
const fees = addr('3')
const mallory = addr('9')
const n = { usdc: addr('4') } as EvmNet
const owner = (c: string) => `0x${c.repeat(128)}` as Hex

type Call = { to: Address; value: bigint; data: Hex }
function prepared(calls: Call[], paymaster: Hex = `${addr('5')}aa`) {
  const callData = encodeFunctionData({ abi: WALLET_ABI, functionName: 'executeBatch', args: [calls.map((c) => ({ target: c.to, value: c.value, data: c.data }))] })
  const op = { sender: me, nonce: 0n, initCode: '0x' as Hex, callData, callGasLimit: 1n, verificationGasLimit: 1n, preVerificationGas: 1n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, paymasterAndData: paymaster, signature: '0x' as Hex }
  const challenge = getUserOperationHash({ chainId: 8453, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: op })
  return { op: Object.fromEntries(Object.entries(op).map(([k, v]) => [k, String(v)])), challenge }
}
const usdc = (to: Address, x: string) => transferCall(n, 'USDC', to, parseUnits(x, 6))
const asked = { chainId: 8453, to: bob, asset: 'USDC' as const, amount: '10', native: 'ETH', usdc: n.usdc, fee: '0.05', owners: [owner('a'), owner('b')] }
const check = (calls: Call[], more: object = {}, paymaster?: Hex) => () => checkEvmSend({ ...asked, ...prepared(calls, paymaster), ...more })
const good = [usdc(bob, '10'), usdc(fees, '0.05')]

describe('checkEvmSend', () => {
  it('accepts the payment and fee, with the wallet’s own passkey added', () => {
    expect(check(good)).not.toThrow()
    expect(check([...ownerSync(me, [owner('a')], [owner('a'), owner('b')], owner('a')), ...good])).not.toThrow()
    expect(check([transferCall(n, 'native', bob, parseUnits('1', 18)), transferCall(n, 'native', fees, parseUnits('0.001', 18))], { asset: 'native', amount: '1', fee: '0.001' })).not.toThrow()
  })
  it('refuses another recipient, amount, extra payment or fee', () => {
    expect(check([usdc(mallory, '10'), usdc(fees, '0.05')])).toThrow(/different/)
    expect(check([usdc(bob, '11'), usdc(fees, '0.05')])).toThrow(/different/)
    expect(check([...good, usdc(mallory, '1')])).toThrow(/exactly/)
    expect(check([usdc(bob, '10'), usdc(fees, '5')])).toThrow(/fee/)
    expect(check([usdc(bob, '10'), usdc(fees, '30')], { fee: '30' })).toThrow(/too high/)
  })
  it('refuses a stranger’s passkey, losing your own, a swapped hash or self-paid gas', () => {
    expect(check([...ownerSync(me, [owner('a')], [owner('a'), owner('c')], owner('a')), ...good])).toThrow(/not yours/)
    expect(check([...ownerSync(me, [owner('a'), owner('b')], [owner('a')], owner('a')), ...good])).toThrow(/removes/)
    expect(check(good, { challenge: `0x${'0'.repeat(64)}` })).toThrow(/does not match/)
    expect(check(good, {}, '0x')).toThrow(/gas/)
  })
})
