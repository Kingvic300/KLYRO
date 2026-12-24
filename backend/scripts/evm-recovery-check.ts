/**
 * Proves the recovery code works against the live Coinbase Smart Wallet code, without sending or spending anything: one
 * eth_call (with a made-up balance) runs, in order,
 *   1. a passkey creates its wallet and adds the code's address as an owner;
 *   2. the code alone, signing as an address, adds a new passkey and removes the lost one;
 *   3. the new passkey sends money;
 *   4. the lost passkey tries to send, and must be refused.
 *
 *   npx tsx scripts/evm-recovery-check.ts [base|monad]
 */
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concat, decodeFunctionResult, encodeFunctionData, hexToBytes, parseAbi, parseEther, type Address, type Hex } from 'viem'
import { entryPoint06Abi, entryPoint06Address, getUserOperationHash } from 'viem/account-abstraction'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { base, monad } from 'viem/chains'
import { CB_FACTORY } from '../src/gateway/evm'
import { addressOwner, addressSignature, ownerOf, ownerSync, publicClient, transferCall, walletAddressOf, walletSignature, WALLET_ABI, type EvmNet, type Op06 } from '../src/gateway/evm-wallet'

const which = process.argv[2] === 'monad' ? 'monad' : 'base'
const net = (which === 'monad' ? { id: 'monad', name: 'Monad', chain: monad, rpc: 'https://rpc.monad.xyz' } : { id: 'base', name: 'Base', chain: base, rpc: 'https://base-rpc.publicnode.com' }) as unknown as EvmNet
const MULTICALL: Address = '0xcA11bde05977b3631167028862bE2a173976CA11'
const M3 = parseAbi(['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[])', 'function getEthBalance(address) view returns (uint256)'])

const passkey = () => {
  const sk = p256.utils.randomSecretKey()
  return { sk, owner: ownerOf(p256.getPublicKey(sk, true)), pub: p256.getPublicKey(sk, true) }
}
function assertion(sk: Uint8Array, index: number, hash: Hex) {
  const authenticatorData = new Uint8Array([...sha256(new TextEncoder().encode('klyro.app')), 0x05, 0, 0, 0, 1])
  const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: Buffer.from(hexToBytes(hash)).toString('base64url'), origin: 'https://klyro.app', crossOrigin: false }))
  const rs = p256.sign(new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]), sk, { lowS: true, prehash: true })
  return walletSignature(index, authenticatorData, clientDataJSON, rs)
}

const lost = passkey()
const fresh = passkey()
const code = privateKeyToAccount(generatePrivateKey())
const wallet = walletAddressOf(lost.pub)
const friend = privateKeyToAccount(generatePrivateKey()).address

async function op(nonce: bigint, calls: { to: Address; value: bigint; data: Hex }[], sign: (h: Hex) => Hex | Promise<Hex>, initCode: Hex = '0x'): Promise<Op06> {
  const callData = encodeFunctionData({ abi: WALLET_ABI, functionName: 'executeBatch', args: [calls.map((c) => ({ target: c.to, value: c.value, data: c.data }))] })
  const o: Op06 = { sender: wallet, nonce, initCode, callData, callGasLimit: 500_000n, verificationGasLimit: 900_000n, preVerificationGas: 80_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, paymasterAndData: '0x', signature: '0x' }
  o.signature = await sign(getUserOperationHash({ chainId: net.chain.id, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: o }))
  return o
}
const pay = (x: string) => [transferCall(net, 'native', friend, parseEther(x))]
const create = concat([CB_FACTORY as Address, encodeFunctionData({ abi: parseAbi(['function createAccount(bytes[] owners, uint256 nonce) payable returns (address)']), functionName: 'createAccount', args: [[lost.owner], 0n] })])

const added = ownerSync(wallet, [lost.owner], [lost.owner], lost.owner, code.address)
const restored = ownerSync(wallet, [lost.owner, addressOwner(code.address)], [fresh.owner], addressOwner(code.address))
const ops = [
  await op(0n, added, (h) => assertion(lost.sk, 0, h), create),
  await op(1n, restored, async (h) => addressSignature(1, await code.sign({ hash: h }))),
  await op(2n, pay('0.5'), (h) => assertion(fresh.sk, 2, h)),
  await op(3n, pay('0.25'), (h) => assertion(lost.sk, 0, h)),
]
const calls = [
  ...ops.map((o) => ({ target: entryPoint06Address as Address, allowFailure: true, callData: encodeFunctionData({ abi: entryPoint06Abi, functionName: 'handleOps', args: [[o], friend] }) })),
  ...[0n, 1n, 2n].map((i) => ({ target: wallet, allowFailure: true, callData: encodeFunctionData({ abi: WALLET_ABI, functionName: 'ownerAtIndex', args: [i] }) })),
  { target: MULTICALL, allowFailure: true, callData: encodeFunctionData({ abi: M3, functionName: 'getEthBalance', args: [friend] }) },
]
const { data } = await publicClient(net).call({ to: MULTICALL, data: encodeFunctionData({ abi: M3, functionName: 'aggregate3', args: [calls] }), gas: 12_000_000n, stateOverride: [{ address: wallet, balance: parseEther('1') }] })
const out = decodeFunctionResult({ abi: M3, functionName: 'aggregate3', data: data! })
const owner = (i: number) => decodeFunctionResult({ abi: WALLET_ABI, functionName: 'ownerAtIndex', data: out[i]!.returnData }).toLowerCase()
const got = BigInt(out[7]!.returnData)
const checks: [string, boolean][] = [
  ['a passkey sets the code as an owner', out[0]!.success && owner(5) === addressOwner(code.address)],
  ['the code alone puts a new passkey in and takes the lost one out', out[1]!.success && owner(6) === fresh.owner.toLowerCase() && owner(4) === '0x'],
  ['the new passkey can send', out[2]!.success && got >= parseEther('0.5')],
  ['the lost passkey cannot', !out[3]!.success && got < parseEther('0.75')],
]
for (const [what, ok] of checks) console.log(ok ? 'ok  ' : 'FAIL', what)
console.log(`${net.name}: ${checks.every((c) => c[1]) ? 'all passed' : 'FAILED'} (simulated on the live network, nothing sent)`)
process.exit(checks.every((c) => c[1]) ? 0 : 1)
