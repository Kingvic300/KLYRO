/**
 * The Aptos side of a USDC transfer: Circle's CCTP V2 burn, as the Move script Circle ships for it. On Aptos a burn is not one
 * function: `deposit_for_burn` returns a receipt that another call must consume in the same transaction, and only a script can
 * chain the two. Circle publishes it compiled (circlefin/aptos-cctp at 440599d2, mainnet/v2/deposit_for_burn_with_hook.mv); it is
 * pinned here byte for byte, so nothing in a request can change what runs.
 *
 * Adapted from Xebra (https://github.com/xebra-org/xebra, commit 1c480fd, packages/sdk/src/build/aptos.ts), Apache-2.0: see
 * sdk/LICENSE-APACHE-xebra. Changed by Klyro: only the script, its arguments and the bytes to simulate it.
 */
import { hexToBytes, type Hex } from 'viem'

export const APTOS_USDC = '0xbae207659db88bea0cbead6da0ed00aac12edcdda169e591cd41c94180b46f3b'
/** 639 bytes; a test pins its SHA-256. */
export const APTOS_BURN_SCRIPT: Hex = `0x${[
  'a11ceb0b0900000a0801000c020c12031e2a044804054c43078f01e20108f102800110f1031f010301040107020a030d010f00020b0001060701000100090000030c000001050405010801',
  '0101020806070108010101030b080900010101040e09010001010105100a0a000101010003010309060c030e050505030e0a020001020108000105010b0101090003060c0b010109000301',
  '080208060c08020e0505030e0a0202080308020103030b0101080008020803083c53454c463e5f311a6465706f7369745f666f725f6275726e5f776974685f686f6f6b084d657461646174',
  '610e66756e6769626c655f6173736574066f626a65637411616464726573735f746f5f6f626a656374064f626a656374167072696d6172795f66756e6769626c655f73746f726508776974',
  '68647261770d46756e6769626c65417373657416746f6b656e5f6d657373656e6765725f6d696e746572106465706f7369745f666f725f6275726e0b4275726e526563656970740768616e',
  '646c6572046275726e056572726f7210696e76616c69645f617267756d656e74ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff0000000000000000000000',
  '000000000000000000000000000000000000000001551e32781793c30bf1580d11e4f5171e8d068c3d45c3a5b20ae240bfdad99af82b963f8aa28b815d2e875bd85a1a01d5f2d346f08f5b',
  '9fcf8953c77680735af214636f6d70696c6174696f6e5f6d65746164617461090003322e3003322e330000010b1d0e0841020600000000000000002404180b0538000c090a000b090b0138',
  '010c0a0b000b0a0b020b030b040b060b070b0811021103020b0001060100000000000000110427',
].join('')}`

/** The long form, or null. Wallets print special addresses short (0x1). */
export function aptosAddress(a: string): Hex | null {
  const m = /^0x([0-9a-fA-F]{1,64})$/.exec(a.trim())
  return m ? `0x${m[1].toLowerCase().padStart(64, '0')}` : null
}

export type AptosArg = { type: 'u64' | 'u32' | 'address' | 'vector<u8>'; value: string }
export interface AptosBurn {
  amount: bigint
  domain: number
  mintRecipient: Hex
  destinationCaller: Hex
  maxFee: bigint
  finality: number
  /** The script refuses an empty one. */
  hookData: Hex
}

/** The script's arguments, in its order. */
export function aptosArgs(b: AptosBurn): AptosArg[] {
  if (b.hookData === '0x') throw new Error('an Aptos burn needs a hook')
  return [
    { type: 'u64', value: String(b.amount) },
    { type: 'u32', value: String(b.domain) },
    { type: 'address', value: b.mintRecipient },
    { type: 'address', value: b.destinationCaller },
    { type: 'address', value: APTOS_USDC },
    { type: 'u64', value: String(b.maxFee) },
    { type: 'u32', value: String(b.finality) },
    { type: 'vector<u8>', value: b.hookData },
  ]
}

/* BCS, the little of it a script transaction needs. */
const le = (v: bigint, n: number) => {
  if (v < 0n || v >> BigInt(n * 8)) throw new Error('number out of range')
  return Uint8Array.from({ length: n }, (_, i) => Number((v >> BigInt(i * 8)) & 0xffn))
}
const uleb = (v: number) => {
  const out: number[] = []
  for (; v >= 0x80; v >>>= 7) out.push((v & 0x7f) | 0x80)
  return Uint8Array.from([...out, v])
}
const vec = (b: Uint8Array) => [uleb(b.length), b]
const TAG = { u64: 1, address: 3, 'vector<u8>': 4, u32: 7 } as const
const arg = (a: AptosArg) => [uleb(TAG[a.type]), ...(a.type === 'u64' ? [le(BigInt(a.value), 8)] : a.type === 'u32' ? [le(BigInt(a.value), 4)] : a.type === 'address' ? [hexToBytes(a.value as Hex)] : vec(hexToBytes(a.value as Hex)))]

/** What POST /v1/transactions/simulate takes: the transaction with no authenticator. It carries no signature, so it can't be submitted. */
export function aptosSimulation(b: AptosBurn, sender: Hex, sequence: bigint, expires: number, gasPrice: bigint): Uint8Array<ArrayBuffer> {
  const args = aptosArgs(b)
  return Uint8Array.from(
    Buffer.concat([hexToBytes(sender), le(sequence, 8), uleb(0), ...vec(hexToBytes(APTOS_BURN_SCRIPT)), uleb(0), uleb(args.length), ...args.flatMap(arg), le(100_000n, 8), le(gasPrice, 8), le(BigInt(expires), 8), le(1n, 1), uleb(4), uleb(4)]),
  )
}
