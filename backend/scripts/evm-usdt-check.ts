/**
 * Proves sending USDT (or USDC) from a Klyro wallet on a live EVM network, without spending anything: the payment is built by the code
 * the server uses, checked by the code the phone uses, signed by a software passkey, and run in eth_call against the network's real
 * token contract. The wallet, its balance and the paymaster exist only inside that call. It reads the token's name and decimals, then
 * checks the recipient gets exactly the amount and Klyro exactly the fee.
 *
 *   npx tsx scripts/evm-usdt-check.ts <ethereum|base|arbitrum|optimism|polygon|avalanche|monad|injective> [USDT|USDC]
 */
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { checkEvmSend } from '@klyro/sdk/verify/evm'
import { decodeErrorResult, encodeAbiParameters, encodeFunctionData, formatUnits, keccak256, parseAbi, parseEther, toHex, type Address, type Hex } from 'viem'
import { entryPoint06Abi, entryPoint06Address } from 'viem/account-abstraction'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import type { Ctx } from '../src/configuration/context'
import { buildOperation, evmNet, handleOpsGas, opOut, ownerOf, paymasterAddress, paymasterInitCode, publicClient, transferCall, walletAddressOf, walletSignature } from '../src/gateway/evm-wallet'

const which = process.argv[2] ?? 'base'
const asset = (process.argv[3] ?? 'USDT') as 'USDT' | 'USDC'
const net = evmNet({ cfg: { EVM_WALLET_NETWORKS: which, STELLAR_NETWORK: 'mainnet' } } as unknown as Ctx, which)
const token = asset === 'USDT' ? net?.usdt : net?.usdc
if (!net || !token) throw new Error(`${asset} is not on ${which} here.`)
const c = publicClient(net)
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)'])
const ok = (b: boolean, what: string) => {
  console.log(`${b ? 'PASS' : 'FAIL'}  ${net.name} ${asset}: ${what}`)
  if (!b) process.exitCode = 1
}
function revertData(e: unknown): Hex | undefined {
  for (let x = e as { data?: unknown; cause?: unknown } | undefined; x; x = x.cause as typeof x) if (typeof x.data === 'string' && x.data.startsWith('0x')) return x.data as Hex
  return undefined
}

const [symbol, decimals] = await Promise.all([c.readContract({ address: token, abi: ERC20, functionName: 'symbol' }), c.readContract({ address: token, abi: ERC20, functionName: 'decimals' })])
ok(decimals === 6, `the contract calls itself ${symbol}, with ${decimals} decimals`)

const signer = privateKeyToAccount(generatePrivateKey())
const paymaster = paymasterAddress(signer.address, signer.address)
const sk = p256.utils.randomSecretKey()
const pub = p256.getPublicKey(sk, true)
const wallet = walletAddressOf(pub)
const to = privateKeyToAccount(generatePrivateKey()).address
const collector = privateKeyToAccount(generatePrivateKey()).address
const amount = 10_000_000n
const fee = 50_000n
const held = 11_000_000n

// Where the token keeps balances: tried slot by slot until the contract itself reads the pretend balance back.
const OZ5 = 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n
const slotOf = (base: bigint) => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [wallet, base]))
let slot: Hex | null = null
for (const base of [0n, 51n, 9n, 2n, OZ5, ...Array.from({ length: 60 }, (_, i) => BigInt(i))]) {
  const at = slotOf(base)
  const read = await c.readContract({ address: token, abi: ERC20, functionName: 'balanceOf', args: [wallet], stateOverride: [{ address: token, stateDiff: [{ slot: at, value: toHex(held, { size: 32 }) }] }] }).catch(() => 0n)
  if (read === held) { slot = at; break }
}
if (!slot) throw new Error('Could not find where this token keeps balances.')

const runtime = (await c.call({ data: paymasterInitCode(signer.address, signer.address) })).data!
const depositSlot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [paymaster, 0n]))
const overrides = [
  { address: paymaster, code: runtime },
  { address: entryPoint06Address, stateDiff: [{ slot: depositSlot, value: toHex(parseEther('1000'), { size: 32 }) }] },
  { address: token, stateDiff: [{ slot, value: toHex(held, { size: 32 }) }] },
]
const realRead = c.readContract.bind(c)
;(c as unknown as { readContract: typeof c.readContract }).readContract = ((a: Parameters<typeof c.readContract>[0]) => realRead({ ...a, stateOverride: overrides } as never)) as typeof c.readContract

const { op, hash } = await buildOperation(net, { signer, paymaster }, wallet, ownerOf(pub), false, [transferCall(net, asset, to, amount), transferCall(net, asset, collector, fee)])
const ask = { op: opOut(op), chainId: net.chain.id, challenge: hash, sender: wallet, to, asset, amount: formatUnits(amount, 6), native: net.native.symbol, usdc: net.usdc, fee: formatUnits(fee, 6), owners: [] }
checkEvmSend(ask)
const refused = (() => { try { checkEvmSend({ ...ask, asset: asset === 'USDT' ? 'USDC' : 'USDT' }); return false } catch { return true } })()
ok(refused, 'the phone accepts this payment, and refuses it when told it is the other dollar')

const authenticatorData = new Uint8Array([...sha256(new TextEncoder().encode('klyro.app')), 0x05, 0, 0, 0, 1])
const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: Buffer.from(hash.slice(2), 'hex').toString('base64url'), origin: 'https://klyro.app', crossOrigin: false }))
const sig = p256.sign(new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]), sk, { lowS: true, prehash: true })
op.signature = walletSignature(0, authenticatorData, clientDataJSON, sig instanceof Uint8Array ? sig : (sig as { toBytes(f: string): Uint8Array }).toBytes('compact'))

/** Runs the operation, then asks the token what `who` holds, all in one simulated call. */
async function after(who: Address): Promise<bigint> {
  try {
    await c.call({ to: entryPoint06Address, data: encodeFunctionData({ abi: entryPoint06Abi, functionName: 'simulateHandleOp', args: [op, token!, encodeFunctionData({ abi: ERC20, functionName: 'balanceOf', args: [who] })] }), stateOverride: overrides })
  } catch (e) {
    const raw = revertData(e)
    if (!raw) throw e
    const r = decodeErrorResult({ abi: entryPoint06Abi, data: raw })
    if (r.errorName !== 'ExecutionResult') throw new Error(`refused: ${JSON.stringify(r.args, (_, v) => (typeof v === 'bigint' ? String(v) : v))}`)
    return BigInt((r.args as unknown as [bigint, bigint, number, number, boolean, Hex])[5])
  }
  throw new Error('simulateHandleOp should revert with its result')
}
const [got, charged, left] = await Promise.all([after(to), after(collector), after(wallet)])
ok(got === amount, `the recipient gets ${formatUnits(got, 6)} of ${formatUnits(amount, 6)}`)
ok(charged === fee, `the fee is ${formatUnits(charged, 6)}`)
ok(left === held - amount - fee, `${formatUnits(left, 6)} stays in the wallet`)

const relayer = privateKeyToAccount(generatePrivateKey()).address
await c.call({ account: relayer, gas: handleOpsGas(op), to: entryPoint06Address, data: encodeFunctionData({ abi: entryPoint06Abi, functionName: 'handleOps', args: [[op], relayer] }), stateOverride: [...overrides, { address: relayer, balance: parseEther('1000') }] as never }).then(
  () => ok(true, `the relayer's own call goes through within its gas limit of ${handleOpsGas(op)}`),
  (e: Error) => ok(false, `the relayer's call was refused: ${e.message.slice(0, 200)}`),
)
