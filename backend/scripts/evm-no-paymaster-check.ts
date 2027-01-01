/**
 * Proves a send on a network without a paymaster (EVM_NO_PAYMASTER_NETWORKS) against the live network, spending nothing: whole
 * transactions run in eth_simulateV1, with made-up balances, through the real EntryPoint, wallet factory and USDC contract.
 *   1. a new wallet's first send, in USDC, goes through, and the phone's own check accepts it;
 *   2. the recipient gets the amount, the relayer gets the fee, and the wallet's ETH is not touched;
 *   3. the same signature can't be used twice, and another passkey is refused;
 *   4. a send in ETH works too, one that also adds a second device does, and a wallet that can't pay moves nothing.
 *
 *   npx tsx scripts/evm-no-paymaster-check.ts [sepolia|ethereum]
 */
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { checkEvmSend } from '@klyro/sdk/verify/evm'
import { decodeEventLog, encodeAbiParameters, encodeFunctionData, erc20Abi, formatEther, keccak256, parseEther, parseUnits, toHex, type Address, type Hex } from 'viem'
import { entryPoint06Abi, entryPoint06Address } from 'viem/account-abstraction'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { buildOperation, evmNets, handleOpsGas, opOut, ownerOf, ownerSync, publicClient, transferCall, walletAddressOf, walletSignature, type Op06 } from '../src/gateway/evm-wallet'

const which = process.argv[2] ?? 'sepolia'
if (which !== 'sepolia' && which !== 'ethereum') throw new Error('Pass sepolia or ethereum.')
const net = evmNets({ cfg: { STELLAR_NETWORK: which === 'ethereum' ? 'mainnet' : 'testnet', EVM_WALLET_NETWORKS: which, EVM_NO_PAYMASTER_NETWORKS: which } } as never)[0]!
const c = publicClient(net)
const ok = (b: boolean, what: string) => {
  console.log(`${b ? 'PASS' : 'FAIL'}  ${what}`)
  if (!b) process.exitCode = 1
}

const passkey = () => {
  const sk = p256.utils.randomSecretKey()
  return { sk, pub: p256.getPublicKey(sk, true) }
}
/** The wallet's signature over `hash`, from a WebAuthn assertion as a phone would make it. */
function sign(sk: Uint8Array, hash: Hex) {
  const authenticatorData = new Uint8Array([...sha256(new TextEncoder().encode('klyro.app')), 0x05, 0, 0, 0, 1])
  const challenge = Buffer.from(hash.slice(2), 'hex').toString('base64url')
  const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge, origin: 'https://klyro.app', crossOrigin: false }))
  const sig = p256.sign(new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]), sk, { lowS: true, prehash: true })
  return walletSignature(0, authenticatorData, clientDataJSON, sig instanceof Uint8Array ? sig : (sig as { toBytes(f: string): Uint8Array }).toBytes('compact'))
}

const signer = privateKeyToAccount(generatePrivateKey())
const sp = { signer, paymaster: '0x000000000000000000000000000000000000dEaD' as Address }
const me = passkey()
const other = passkey()
const first = ownerOf(me.pub)
const wallet = walletAddressOf(me.pub)
const to = privateKeyToAccount(generatePrivateKey()).address
const USDC = parseUnits('10', 6)
const FEE = parseUnits('0.5', 6)
/** Circle's USDC keeps balances in the mapping at slot 9. */
const usdcSlot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [wallet, 9n]))

/** handleOps for each operation in turn, in one pretend block. The wallet holds 20 USDC, or `usdc`, and `eth`. */
async function run(ops: Op06[], held: { usdc?: bigint; eth?: bigint } = {}) {
  const [{ calls }] = await c.simulateBlocks({
    blocks: [
      {
        stateOverrides: [
          { address: signer.address, balance: parseEther('1') },
          { address: wallet, balance: held.eth ?? 0n },
          { address: net.usdc, stateDiff: [{ slot: usdcSlot, value: toHex(held.usdc ?? USDC * 2n, { size: 32 }) }] },
        ],
        calls: [
          ...ops.map((op) => ({ account: signer.address, to: entryPoint06Address as Address, data: encodeFunctionData({ abi: entryPoint06Abi, functionName: 'handleOps', args: [[op], signer.address] }), gas: handleOpsGas(op) })),
          ...[to, signer.address, wallet].map((a) => ({ account: signer.address, to: net.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [a] }) })),
        ],
      },
    ],
  } as never) as unknown as [{ calls: { status: string; data: Hex; gasUsed: bigint; logs?: { address: string; data: Hex; topics: [Hex, ...Hex[]] }[] }[] }]
  const sent = calls.slice(0, ops.length).map((r) => {
    const log = r.logs?.find((l) => l.address.toLowerCase() === entryPoint06Address.toLowerCase() && l.topics.length === 4)
    const e = log ? (decodeEventLog({ abi: entryPoint06Abi, eventName: 'UserOperationEvent', data: log.data, topics: log.topics as never }).args as unknown as { success: boolean; actualGasCost: bigint }) : null
    return { included: r.status === 'success', did: e?.success ?? false, charged: e?.actualGasCost ?? null, gas: r.gasUsed }
  })
  const [got, fee, left] = calls.slice(ops.length).map((r) => BigInt(r.data))
  return { sent, got, fee, left }
}

console.log(`${net.name}: wallet ${wallet}, relayer ${signer.address}`)
const { op, hash } = await buildOperation(net, sp, wallet, first, false, [transferCall(net, 'USDC', to, USDC), transferCall(net, 'USDC', signer.address, FEE)])
ok(op.paymasterAndData === '0x' && op.maxFeePerGas === 0n && op.maxPriorityFeePerGas === 0n, 'the operation has no paymaster and a gas price of zero')
try {
  checkEvmSend({ op: opOut(op), chainId: net.chain.id, challenge: hash, sender: wallet, to, asset: 'USDC', amount: '10', fee: '0.5', native: 'ETH', usdc: net.usdc, owners: [first] })
  ok(true, 'the phone accepts it')
} catch (e) {
  ok(false, `the phone refused it: ${(e as Error).message}`)
}
op.signature = sign(me.sk, hash)
const stranger = { ...op, signature: sign(other.sk, hash) }

const a = await run([op, op])
ok(a.sent[0]!.did && a.got === USDC && a.fee === FEE && a.left === USDC * 2n - USDC - FEE, `a first send with no ETH in the wallet: ${Number(a.got) / 1e6} USDC arrives, ${Number(a.fee) / 1e6} USDC pays the relayer`)
ok(a.sent[0]!.charged === 0n, 'the wallet is charged no gas')
ok(!a.sent[1]!.included, 'the same signature is refused the second time')
const fees = await c.estimateFeesPerGas()
const price = fees.maxFeePerGas ?? 0n
console.log(`      gas used ${a.sent[0]!.gas}; at ${Number(price) / 1e9} gwei that costs ${formatEther(a.sent[0]!.gas * price)} ETH, and the relayer must hold ${formatEther(handleOpsGas(op) * price)} ETH`)
if (handleOpsGas(op) < a.sent[0]!.gas) ok(false, 'the gas limit the relayer sends with is too small')

const b = await run([stranger])
ok(!b.sent[0]!.included && b.got === 0n, 'another passkey is refused')
const poor = await run([op], { usdc: USDC })
ok(!poor.sent[0]!.did && poor.got === 0n && poor.fee === 0n && poor.left === USDC, 'a wallet that cannot also pay the fee moves nothing')

const coin = await buildOperation(net, sp, wallet, first, false, [transferCall(net, 'native', to, parseEther('0.01')), transferCall(net, 'native', signer.address, parseEther('0.001'))])
coin.op.signature = sign(me.sk, coin.hash)
const d = await run([coin.op], { eth: parseEther('0.011') })
ok(d.sent[0]!.did && d.sent[0]!.charged === 0n, 'a send of every last bit of ETH works, fee included')

const more = await buildOperation(net, sp, wallet, first, false, [...ownerSync(wallet, [first], [first, ownerOf(other.pub)], first), transferCall(net, 'USDC', to, USDC), transferCall(net, 'USDC', signer.address, FEE)])
more.op.signature = sign(me.sk, more.hash)
const e = await run([more.op])
ok(e.sent[0]!.did && e.got === USDC && e.fee === FEE, `a first send that also adds a second device works (gas used ${e.sent[0]!.gas})`)
process.exit()
