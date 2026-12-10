/**
 * Checks, on the user's device, that a Sui transaction the server asks the passkey to sign is the
 * sponsored transfer the user asked for, before signing.
 *
 *   1. The challenge is recomputed: blake2b-256(intent || tx bytes). The signature then authorizes
 *      exactly these bytes.
 *   2. The sender is the user's address, and gas is paid by another address (Klyro's sponsor), so the
 *      user's SUI cannot be spent as gas.
 *   3. The commands are only: merge the user's coins, split one amount, transfer it to one address.
 *      No Move calls, publishes or upgrades. The amount and the recipient are the ones the user typed.
 *   4. Optional: the coins used are of the asked type. Transaction bytes name objects, not their types,
 *      so this needs `objectTypes`, a lookup the caller makes against a Sui node it trusts (not
 *      Klyro's server). Without it, the coin type is the one check left unverified.
 */
import { blake2b } from '@noble/hashes/blake2.js'
import { Transaction } from '@mysten/sui/transactions'
import { messageWithIntent } from '@mysten/sui/cryptography'
import { bcs } from '@mysten/sui/bcs'
import { normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils'
import { PasskeyPublicKey } from '@mysten/sui/keypairs/passkey'
import { p256 } from '@noble/curves/nist.js'
import { PayloadMismatch } from './verify-stellar.js'

export const SUI_COIN_TYPES = {
  SUI: '0x2::sui::SUI',
  USDC: {
    testnet: '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
    mainnet: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
  },
} as const

export interface SuiCheck {
  /** The transaction bytes the server built. */
  txBytes: Uint8Array
  /** The 32 bytes the server asks to be signed. */
  challenge: Uint8Array
  sender: string
  to: string
  asset: 'SUI' | 'USDC'
  /** Base units (9 decimals for SUI, 6 for USDC). */
  amount: bigint
  network: 'devnet' | 'testnet' | 'mainnet'
  /** Object id -> type, from a Sui node the caller trusts. */
  objectTypes?: (ids: string[]) => Promise<Record<string, string>>
}

const fail = (reason: string): never => {
  throw new PayloadMismatch(reason)
}
const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

/** The Sui address a passkey controls, computed on the device (33- or 65-byte P-256 key). */
export const suiAddressOf = (publicKey: Uint8Array) => new PasskeyPublicKey(publicKey.length === 33 ? publicKey : p256.Point.fromBytes(publicKey).toBytes(true)).toSuiAddress()

export const suiChallenge = (txBytes: Uint8Array) => blake2b(messageWithIntent('TransactionData', txBytes), { dkLen: 32 })

export async function checkSuiTransfer(c: SuiCheck): Promise<void> {
  if (!equalBytes(suiChallenge(c.txBytes), c.challenge)) fail('challenge does not match the transaction')
  let d: ReturnType<Transaction['getData']>
  try {
    d = Transaction.from(c.txBytes).getData()
  } catch {
    return fail('unreadable transaction')
  }
  const me = normalizeSuiAddress(c.sender)
  if (!d.sender || normalizeSuiAddress(d.sender) !== me) fail('another sender')
  if (!d.gasData.owner || normalizeSuiAddress(d.gasData.owner) === me) fail('your own coins would pay the gas')

  const input = (arg: { $kind: string; Input?: number }) => {
    if (arg.$kind !== 'Input' || arg.Input === undefined) return fail('unexpected argument')
    const i = d.inputs[arg.Input]
    if (!i) return fail('missing input')
    return i
  }
  const objectId = (arg: { $kind: string; Input?: number }) => {
    const i = input(arg)
    if (i.$kind !== 'Object' || i.Object?.$kind !== 'ImmOrOwnedObject') return fail('unexpected object input')
    return normalizeSuiAddress(i.Object.ImmOrOwnedObject!.objectId)
  }
  const pure = (arg: { $kind: string; Input?: number }) => {
    const i = input(arg)
    if (i.$kind !== 'Pure' || !i.Pure) return fail('unexpected value input')
    return Uint8Array.from(atob(i.Pure.bytes), (ch) => ch.charCodeAt(0))
  }

  const coins: string[] = []
  let split = false
  let sent = false
  for (const cmd of d.commands) {
    if (cmd.$kind === 'MergeCoins' && !split) {
      coins.push(objectId(cmd.MergeCoins!.destination), ...cmd.MergeCoins!.sources.map(objectId))
    } else if (cmd.$kind === 'SplitCoins' && !split) {
      const s = cmd.SplitCoins!
      if (s.amounts.length !== 1) fail('more than one amount')
      coins.push(objectId(s.coin))
      if (bcs.u64().parse(pure(s.amounts[0])) !== c.amount.toString()) fail('the amount changed')
      split = true
    } else if (cmd.$kind === 'TransferObjects' && split && !sent) {
      const t = cmd.TransferObjects!
      const splitAt = d.commands.findIndex((x) => x.$kind === 'SplitCoins')
      if (t.objects.length !== 1 || t.objects[0].$kind !== 'NestedResult' || t.objects[0].NestedResult![0] !== splitAt || t.objects[0].NestedResult![1] !== 0) fail('it sends other coins')
      if (normalizeSuiAddress(bcs.Address.parse(pure(t.address))) !== normalizeSuiAddress(c.to)) fail('another recipient')
      sent = true
    } else fail(`an unexpected ${cmd.$kind} command`)
  }
  if (!split || !sent) fail('it is not one transfer')

  if (c.objectTypes) {
    if (c.asset === 'USDC' && c.network === 'devnet') fail('no USDC on devnet')
    const want = normalizeStructTag(`0x2::coin::Coin<${c.asset === 'SUI' ? SUI_COIN_TYPES.SUI : SUI_COIN_TYPES.USDC[c.network as 'testnet' | 'mainnet']}>`)
    const types = await c.objectTypes([...new Set(coins)])
    for (const id of new Set(coins)) {
      const t = types[id] ?? types[normalizeSuiAddress(id)]
      if (!t || normalizeStructTag(t) !== want) fail('it would send another coin')
    }
  }
}
