/**
 * Proves a send on a network where people pay their own gas (EVM_USER_GAS_NETWORKS) against the live network, spending nothing: whole
 * transactions run in eth_simulateV1, with made-up balances, through the real EntryPoint, wallet factory and USDC contract. Keys are
 * made here and thrown away.
 *   1. a new wallet's first send, in USDC and in ETH, goes through with nothing from Klyro, and the phone's own check accepts it;
 *   2. it costs no more than the review said, and what is not used is kept for the wallet;
 *   3. a second send, one that adds a device, a spent signature, another passkey and an empty wallet all end as they should;
 *   4. the bundler itself takes this kind of wallet: it counts the gas, and refuses only for lack of ETH.
 *
 *   npx tsx scripts/evm-user-gas-check.ts [sepolia|ethereum]      (EVM_BUNDLER_URL, or Pimlico's public one)
 */
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { checkEvmOwners, checkEvmSend } from '@klyro/sdk/verify/evm'
import { decodeEventLog, encodeAbiParameters, encodeFunctionData, erc20Abi, formatEther, keccak256, parseEther, parseUnits, toHex, type Address, type Hex } from 'viem'
import { entryPoint06Abi, entryPoint06Address } from 'viem/account-abstraction'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { rpcOp } from '../src/gateway/bundler'
import { buildOperation, evmNets, handleOpsGas, mostGasCost, operationHash, opOut, ownerOf, ownerSync, publicClient, transferCall, walletAddressOf, walletSignature, type Op06 } from '../src/gateway/evm-wallet'

const which = process.argv[2] ?? 'sepolia'
if (which !== 'sepolia' && which !== 'ethereum') throw new Error('Pass sepolia or ethereum.')
const net = evmNets({ cfg: { STELLAR_NETWORK: which === 'ethereum' ? 'mainnet' : 'testnet', EVM_WALLET_NETWORKS: which, EVM_USER_GAS_NETWORKS: which, EVM_BUNDLER_URL: process.env.EVM_BUNDLER_URL || 'https://public.pimlico.io/v2/{chainId}/rpc' } } as never)[0]!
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

const bundler = privateKeyToAccount(generatePrivateKey()).address
const me = passkey()
const other = passkey()
const first = ownerOf(me.pub)
const wallet = walletAddressOf(me.pub)
const to = privateKeyToAccount(generatePrivateKey()).address
const USDC = parseUnits('10', 6)
const ETH = parseEther('0.1')
/** Circle's USDC keeps balances in the mapping at slot 9. */
const usdcSlot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [wallet, 9n]))
const none = {} as never // no relayer and no paymaster: nothing of Klyro's is used
const build = async (deployed: boolean, calls: Parameters<typeof buildOperation>[5], nonce = 0n) => {
  const { op } = await buildOperation(net, none, wallet, first, deployed, calls)
  op.nonce = nonce
  const hash = operationHash(net, op)
  return { op: { ...op, signature: sign(me.sk, hash) }, hash }
}
const view = (abi: typeof erc20Abi | typeof entryPoint06Abi, at: Address, who: Address) => ({ account: bundler, to: at, data: encodeFunctionData({ abi, functionName: 'balanceOf', args: [who] } as never) })

/** handleOps for each operation in turn, each in its own block, then what everyone holds. */
async function run(ops: Op06[], eth = ETH) {
  const blocks = (await c.simulateBlocks({
    blocks: [
      ...ops.map((op, i) => ({
        ...(i ? {} : { stateOverrides: [{ address: bundler, balance: parseEther('1') }, { address: wallet, balance: eth }, { address: net.usdc, stateDiff: [{ slot: usdcSlot, value: toHex(USDC * 3n, { size: 32 }) }] }] }),
        calls: [{ account: bundler, to: entryPoint06Address as Address, data: encodeFunctionData({ abi: entryPoint06Abi, functionName: 'handleOps', args: [[op], bundler] }), gas: handleOpsGas(op) }],
      })),
      { calls: [view(erc20Abi, net.usdc, to), view(entryPoint06Abi, entryPoint06Address, wallet), view(erc20Abi, net.usdc, wallet)] },
    ],
  } as never)) as unknown as { calls: { status: string; data: Hex; logs?: { address: string; data: Hex; topics: [Hex, ...Hex[]] }[] }[] }[]
  const sent = blocks.slice(0, ops.length).map(({ calls: [r] }) => {
    const log = r!.logs?.find((l) => l.address.toLowerCase() === entryPoint06Address.toLowerCase() && l.topics.length === 4)
    const e = log ? (decodeEventLog({ abi: entryPoint06Abi, eventName: 'UserOperationEvent', data: log.data, topics: log.topics as never }).args as unknown as { success: boolean; actualGasCost: bigint; actualGasUsed: bigint }) : null
    return { included: r!.status === 'success', did: e?.success ?? false, cost: e?.actualGasCost ?? 0n, gas: e?.actualGasUsed ?? 0n }
  })
  const [got, credit, left] = blocks.at(-1)!.calls.map((r) => BigInt(r.data))
  return { sent, got: got!, credit: credit!, left: left! }
}
const accepts = (what: string, check: () => void) => {
  try {
    check()
    ok(true, `the phone accepts ${what}`)
  } catch (e) {
    ok(false, `the phone refused ${what}: ${(e as Error).message}`)
  }
}

console.log(`${net.name}: wallet ${wallet}`)
const pay = transferCall(net, 'USDC', to, USDC)
const two = [...ownerSync(wallet, [first], [first, ownerOf(other.pub)], first), pay]
const [usdc, again, coin, more, devices] = await Promise.all([build(false, [pay]), build(true, [pay], 1n), build(false, [transferCall(net, 'native', to, 1000n)]), build(false, two), build(false, two.slice(0, -1))])
const asked = (b: { op: Op06; hash: Hex }) => ({ op: opOut(b.op), chainId: net.chain.id, challenge: b.hash, sender: wallet, fee: formatEther(mostGasCost(b.op)), native: 'ETH', usdc: net.usdc, owners: [first, ownerOf(other.pub)], ownGas: true })
ok(usdc.op.paymasterAndData === '0x' && usdc.op.maxFeePerGas > 0n, 'the operation names no paymaster and carries the network’s price')
accepts('a USDC send', () => checkEvmSend({ ...asked(usdc), to, asset: 'USDC', amount: '10' }))
accepts('an ETH send', () => checkEvmSend({ ...asked(coin), to, asset: 'native', amount: '0.000000000000001' }))
accepts('a device change', () => checkEvmOwners({ ...asked(devices), feeAsset: 'native' }))

const [a, b, d, e, f, g] = await Promise.all([
  run([usdc.op, again.op]),
  run([usdc.op, usdc.op]),
  run([{ ...usdc.op, signature: sign(other.sk, usdc.hash) }]),
  run([usdc.op], 0n),
  // Every last bit of ETH: the amount and the most the gas can cost.
  run([coin.op], mostGasCost(coin.op) + 1000n),
  run([more.op]),
])
ok(a.sent[0]!.did, `a first USDC send goes through (gas ${a.sent[0]!.gas}, ${formatEther(a.sent[0]!.cost)} ETH; the review says up to ${formatEther(mostGasCost(usdc.op))})`)
ok(a.sent[1]!.did && a.got === USDC * 2n && a.left === USDC, `so does a second one (gas ${a.sent[1]!.gas}, up to ${formatEther(mostGasCost(again.op))} ETH)`)
ok(a.sent[0]!.cost <= mostGasCost(usdc.op) && a.sent[1]!.cost <= mostGasCost(again.op), 'neither costs more than the review said')
ok(d.credit === 0n && a.credit > 0n, `what is not used is kept for the wallet (${formatEther(a.credit)} ETH after two sends)`)
ok(b.sent[0]!.did && !b.sent[1]!.included && b.got === USDC, 'the same signature is refused the second time')
ok(!d.sent[0]!.included && d.got === 0n, 'another passkey is refused')
ok(!e.sent[0]!.included && e.got === 0n && e.left === USDC * 3n, 'without ETH nothing is sent and nothing is lost')
ok(f.sent[0]!.did, 'an ETH send works when the wallet holds just the amount and the most the gas can cost')
ok(g.sent[0]!.did && g.got === USDC, `a first send that also adds a second device works (gas ${g.sent[0]!.gas})`)

/** The bundler, asked with a pretend balance and then with the real one: none. */
const held = { [wallet]: { balance: toHex(ETH) }, [net.usdc]: { stateDiff: { [usdcSlot]: toHex(USDC * 3n, { size: 32 }) } } }
const counted = await net.userGas!<{ verificationGasLimit: Hex; callGasLimit: Hex; preVerificationGas: Hex }>('eth_estimateUserOperationGas', [rpcOp(usdc.op), entryPoint06Address, held]).catch((x: Error) => x)
ok(!(counted instanceof Error), counted instanceof Error ? `the bundler refused the wallet: ${counted.message}` : `the bundler takes this wallet (it counts ${BigInt(counted.verificationGasLimit)} + ${BigInt(counted.callGasLimit)} + ${BigInt(counted.preVerificationGas)} gas)`)
const sent = await net.userGas!<Hex>('eth_sendUserOperation', [rpcOp(usdc.op), entryPoint06Address]).then(() => 'taken', (x: Error) => x.message)
ok(/AA21|prefund/i.test(sent), `sent for real from an empty wallet, it is refused only for lack of ETH: ${sent}`)
process.exit()
