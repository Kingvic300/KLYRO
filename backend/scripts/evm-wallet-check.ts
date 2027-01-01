/**
 * Proves the EVM smart-wallet path end to end on a live network without spending anything: every step
 * runs in eth_call with state overrides. Our compiled KlyroPaymaster is put at its CREATE2 address
 * with a deposit, then EntryPoint v0.6's simulateHandleOp runs an operation that deploys a software
 * passkey's Coinbase Smart Wallet, adds a second passkey as owner and sends 0.001 ETH. It checks:
 *   1. the paymaster hash computed in TypeScript equals KlyroPaymaster.getHash on-chain;
 *   2. the wallet accepts the passkey signature (WebAuthn, P-256) and the paymaster accepts Klyro's;
 *   3. the batched owner sync ran (the second passkey is owner index 1 afterwards).
 *
 *   npx tsx scripts/evm-wallet-check.ts [base-sepolia|sepolia|injective|ethereum|arbitrum|optimism]
 *
 * On Injective mainnet the wallet's own contracts are read from Base when they are not there yet, so it can be run before
 * scripts/evm-wallet-factory.ts has put them there.
 */
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { decodeErrorResult, encodeAbiParameters, encodeFunctionData, keccak256, parseAbi, parseEther, toHex, type Address, type Hex } from 'viem'
import { entryPoint06Abi, entryPoint06Address } from 'viem/account-abstraction'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { arbitrum, base, baseSepolia, injective, mainnet, optimism, sepolia } from 'viem/chains'
import { createPublicClient, http } from 'viem'
import { CB_FACTORY, CB_IMPLEMENTATION } from '../src/gateway/evm'
import { buildOperation, ownerOf, ownerSync, paymasterAddress, paymasterHash, paymasterInitCode, publicClient, transferCall, walletAddressOf, walletSignature, WALLET_ABI, type EvmNet } from '../src/gateway/evm-wallet'

const which = process.argv[2] ?? 'base-sepolia'
const eth = { symbol: 'ETH', gecko: 'ethereum' }
const MORE: Record<string, EvmNet> = {
  ethereum: { id: 'ethereum', name: 'Ethereum', chain: mainnet, rpc: 'https://ethereum-rpc.publicnode.com', usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', native: eth, explorer: '', stateGas: true },
  arbitrum: { id: 'arbitrum', name: 'Arbitrum', chain: arbitrum, rpc: 'https://arbitrum-one-rpc.publicnode.com', usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', native: eth, explorer: '' },
  optimism: { id: 'optimism', name: 'Optimism', chain: optimism, rpc: 'https://optimism-rpc.publicnode.com', usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', native: eth, explorer: '' },
}
if (!['base-sepolia', 'sepolia', 'injective', ...Object.keys(MORE)].includes(which)) throw new Error(`No such network here: ${which}`)
const net: EvmNet =
  which === 'injective'
    ? { id: 'injective', name: 'Injective', chain: injective, rpc: 'https://sentry.evm-rpc.injective.network', usdc: '0xa00C59fF5a080D2b954d0c75e46E22a0c371235a', native: { symbol: 'INJ', gecko: 'injective-protocol' }, explorer: '', gas: { verify: 600_000n, usdc: 400_000n } }
    : which in MORE
    ? MORE[which]!
    : which === 'sepolia'
    ? { id: 'sepolia', name: 'Sepolia', chain: sepolia, rpc: 'https://ethereum-sepolia-rpc.publicnode.com', usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: '', stateGas: true }
    : { id: 'base-sepolia', name: 'Base Sepolia', chain: baseSepolia, rpc: 'https://sepolia.base.org', usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: '' }
const c = publicClient(net)

const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url')
const passkey = () => {
  const sk = p256.utils.randomSecretKey()
  return { sk, pub: p256.getPublicKey(sk, true) }
}
/** A WebAuthn assertion over `challenge`, as a browser would make it. */
function assert(sk: Uint8Array, challenge: Uint8Array) {
  const authenticatorData = new Uint8Array([...sha256(new TextEncoder().encode('klyro.app')), 0x05, 0, 0, 0, 1])
  const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: b64url(challenge), origin: 'https://klyro.app', crossOrigin: false }))
  const sig = p256.sign(new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]), sk, { lowS: true, prehash: true })
  return { authenticatorData, clientDataJSON, rs: sig instanceof Uint8Array ? sig : (sig as { toBytes(f: string): Uint8Array }).toBytes('compact') }
}

/** The revert data, wherever viem nested it. */
function revertData(e: unknown): Hex | undefined {
  for (let x = e as { data?: unknown; cause?: unknown } | undefined; x; x = x.cause as typeof x) if (typeof x.data === 'string' && x.data.startsWith('0x')) return x.data as Hex
  return undefined
}
const ok = (b: boolean, what: string) => {
  console.log(`${b ? 'PASS' : 'FAIL'}  ${what}`)
  if (!b) process.exitCode = 1
}

const signer = privateKeyToAccount(generatePrivateKey())
const owner = privateKeyToAccount(generatePrivateKey()).address
const paymaster = paymasterAddress(signer.address, owner)
// The paymaster's runtime code: eth_call of its creation returns it.
const runtime = (await c.call({ data: paymasterInitCode(signer.address, owner) })).data!
// EntryPoint deposits: mapping(address => DepositInfo) at slot 0; the deposit is the low 112 bits.
const depositSlot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [paymaster, 0n]))
const overrides = [
  { address: paymaster, code: runtime },
  { address: entryPoint06Address, stateDiff: [{ slot: depositSlot, value: toHex(parseEther('1'), { size: 32 }) }] },
]

if (which === 'injective') {
  const there = createPublicClient({ chain: base, transport: http('https://base-rpc.publicnode.com') })
  for (const address of [CB_FACTORY, CB_IMPLEMENTATION] as Address[]) {
    const code = await c.getCode({ address })
    if (!code || code === '0x') overrides.push({ address, code: (await there.getCode({ address }))! })
    console.log(`${address} ${code && code !== '0x' ? 'is there' : 'is not there yet: using the code from Base'}`)
  }
}
const a = passkey()
const b = passkey()
const first = ownerOf(a.pub)
const wallet = walletAddressOf(a.pub)
console.log(`${net.name}: wallet ${wallet}, paymaster ${paymaster}`)

const sp = { signer, paymaster }
// The wallet needs ETH to send 0.001: it is given 1 ETH by override too.
overrides.push({ address: wallet, balance: parseEther('1') } as never)
const to: Address = '0x000000000000000000000000000000000000dEaD'
const calls = [...ownerSync(wallet, [first], [first, ownerOf(b.pub)], first), transferCall(net, 'native', to, parseEther('0.001'))]

// buildOperation reads senderNonce from the paymaster, which is not deployed: read it with the override.
const realRead = c.readContract.bind(c)
;(c as unknown as { readContract: typeof c.readContract }).readContract = ((args: Parameters<typeof c.readContract>[0]) => realRead({ ...args, stateOverride: overrides } as never)) as typeof c.readContract
const { op, hash } = await buildOperation(net, sp, wallet, first, false, calls)

// 1. Our paymaster hash equals the contract's.
const pmAbi = parseAbi(['function getHash((address sender,uint256 nonce,bytes initCode,bytes callData,uint256 callGasLimit,uint256 verificationGasLimit,uint256 preVerificationGas,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,bytes paymasterAndData,bytes signature) op, uint48 validUntil, uint48 validAfter) view returns (bytes32)'])
const validUntil = Number(BigInt(`0x${op.paymasterAndData.slice(42, 106)}`))
const validAfter = Number(BigInt(`0x${op.paymasterAndData.slice(106, 170)}`))
const onchain = await realRead({ address: paymaster, abi: pmAbi, functionName: 'getHash', args: [op, validUntil, validAfter], stateOverride: overrides } as never)
ok(onchain === paymasterHash(net, paymaster, op, 0n, validUntil, validAfter), 'paymaster hash matches KlyroPaymaster.getHash on-chain')

// 2 + 3. Sign with passkey A (owner index 0) and run it, then read owner 1 in the same simulation.
const s = assert(a.sk, Buffer.from(hash.slice(2), 'hex'))
op.signature = walletSignature(0, s.authenticatorData, s.clientDataJSON, s.rs)
try {
  await c.call({
    to: entryPoint06Address,
    data: encodeFunctionData({ abi: entryPoint06Abi, functionName: 'simulateHandleOp', args: [op, wallet, encodeFunctionData({ abi: WALLET_ABI, functionName: 'ownerAtIndex', args: [1n] })] }),
    stateOverride: overrides,
  })
  ok(false, 'simulateHandleOp should revert with its result')
} catch (e) {
  const raw = revertData(e)
  if (!raw) throw e
  const r = decodeErrorResult({ abi: entryPoint06Abi, data: raw })
  if (r.errorName === 'FailedOp') {
    ok(false, `operation refused: ${String(r.args?.[1])}`)
  } else {
    const [preOpGas, paid, , , targetSuccess, targetResult] = r.args as unknown as [bigint, bigint, number, number, boolean, Hex]
    ok(true, `wallet accepted the passkey signature and the paymaster paid (${preOpGas} gas to validate and prepay, ${paid / op.maxFeePerGas}+ gas in all, ${paid} wei)`)
    const added = targetSuccess && targetResult.toLowerCase().includes(ownerOf(b.pub).slice(2).toLowerCase())
    ok(added, 'second passkey is owner 1 after the batched owner sync')
  }
}

// The real path: handleOps, as the relayer sends it. Passkey A's operation goes through...
const relayerAddr = privateKeyToAccount(generatePrivateKey()).address
const ovr = [...overrides, { address: relayerAddr, balance: parseEther('1') } as never]
const handle = (o: typeof op) => c.call({ account: relayerAddr, to: entryPoint06Address, data: encodeFunctionData({ abi: entryPoint06Abi, functionName: 'handleOps', args: [[o], relayerAddr] }), stateOverride: ovr })
try {
  await handle(op)
  ok(true, 'handleOps accepts the operation signed by passkey A')
} catch (e) {
  const raw = revertData(e)
  ok(false, `handleOps refused passkey A: ${raw ? String(decodeErrorResult({ abi: entryPoint06Abi, data: raw }).args) : ((e as { details?: string }).details ?? (e as Error).message).slice(0, 300)}`)
}
// ...and passkey B, not an owner before the operation, is refused.
const { op: op2, hash: hash2 } = await buildOperation(net, sp, wallet, first, false, [transferCall(net, 'native', to, 1n)])
const s2 = assert(b.sk, Buffer.from(hash2.slice(2), 'hex'))
op2.signature = walletSignature(0, s2.authenticatorData, s2.clientDataJSON, s2.rs)
try {
  await handle(op2)
  ok(false, 'handleOps should refuse a passkey that is not an owner')
} catch (e) {
  const raw = revertData(e)
  if (!raw) throw e
  const r = decodeErrorResult({ abi: entryPoint06Abi, data: raw })
  ok(r.errorName === 'FailedOp' && String(r.args?.[1]).includes('AA24'), `a passkey that is not an owner is refused (${String(r.args?.[1] ?? r.errorName)})`)
}
