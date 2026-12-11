/**
 * Checks, on the user's device, that a Sui transaction the server asks the passkey to sign is the
 * sponsored transfer the user asked for, before signing.
 *
 *   1. The challenge is recomputed: blake2b-256(intent || tx bytes). The signature then authorizes
 *      exactly these bytes.
 *   2. The sender is the user's address, and gas is paid by another address (Klyro's sponsor), so the
 *      user's SUI cannot be spent as gas. One exception: when Klyro's sponsor is out of gas, the user's
 *      own SUI may pay it, but only up to MAX_SELF_GAS (0.01 SUI), shown on the review.
 *   3. The commands are only: merge the user's coins, split one amount, transfer it to one address.
 *      Funds held as an address balance may join through coin::redeem_funds (the sender's own, of the
 *      asked type, never more than the amount), with the rest returned by coin::send_funds to the
 *      sender or coin::destroy_zero. No other Move calls, publishes or upgrades. The amount and the
 *      recipient are the ones the user typed.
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

/** The most of the user's own SUI a transfer may spend on gas (when Klyro's sponsor is empty). */
export const MAX_SELF_GAS = 10_000_000n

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
  if (!d.gasData.owner) fail('no gas owner')
  // The user's own SUI pays the gas only when capped: at most MAX_SELF_GAS can ever go to fees.
  if (normalizeSuiAddress(d.gasData.owner!) === me && !(d.gasData.budget && BigInt(d.gasData.budget) <= MAX_SELF_GAS)) fail('your own coins would pay more than 0.01 SUI in gas')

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

  const want = c.asset === 'SUI' ? SUI_COIN_TYPES.SUI : c.asset === 'USDC' && c.network !== 'devnet' ? SUI_COIN_TYPES.USDC[c.network] : fail('no USDC on devnet')
  const T = normalizeStructTag(want)
  const fn = (m: { package: string; module: string; function: string }) => `${normalizeSuiAddress(m.package)}::${m.module}::${m.function}`
  const COIN_FN = (f: string) => `${normalizeSuiAddress('0x2')}::coin::${f}`

  const coins: string[] = []
  // Commands that turned the sender's own address balance of T into a coin (coin::redeem_funds).
  const redeemed = new Set<number>()
  let withdrawn = 0n
  const coinSource = (arg: { $kind: string; Input?: number; Result?: number; NestedResult?: [number, number] }) => {
    if (arg.$kind === 'Input') return void coins.push(objectId(arg))
    const at = arg.$kind === 'Result' ? arg.Result : arg.$kind === 'NestedResult' && arg.NestedResult![1] === 0 ? arg.NestedResult![0] : undefined
    if (at === undefined || !redeemed.has(at)) fail('unexpected coin')
  }
  let split = false
  let sent = false
  let base = ''
  let splitAt = -1
  for (const [k, cmd] of d.commands.entries()) {
    if (cmd.$kind === 'MoveCall') {
      // Only the three coin calls the SDK uses for address balances, on T alone.
      const m = cmd.MoveCall!
      if (m.typeArguments.length !== 1 || normalizeStructTag(m.typeArguments[0]) !== T) fail('it would send another coin')
      const f = fn(m)
      if (f === COIN_FN('redeem_funds') && !split) {
        if (m.arguments.length !== 1) fail('unexpected withdrawal')
        const w = input(m.arguments[0])
        const fw = w.$kind === 'FundsWithdrawal' ? w.FundsWithdrawal : undefined
        if (!fw || fw.withdrawFrom.$kind !== 'Sender' || fw.typeArg.$kind !== 'Balance' || normalizeStructTag(fw.typeArg.Balance) !== T || fw.reservation.$kind !== 'MaxAmountU64') fail('unexpected withdrawal')
        withdrawn += BigInt(fw!.reservation.MaxAmountU64!)
        redeemed.add(k)
      } else if (f === COIN_FN('send_funds') && split) {
        // What is left of the coin goes back to the sender's own balance.
        if (m.arguments.length !== 2 || JSON.stringify(m.arguments[0]) !== base) fail('unexpected coin call')
        if (normalizeSuiAddress(bcs.Address.parse(pure(m.arguments[1]))) !== me) fail('the change goes to someone else')
      } else if (f === COIN_FN('destroy_zero') && split) {
        if (m.arguments.length !== 1 || JSON.stringify(m.arguments[0]) !== base) fail('unexpected coin call')
      } else fail(`an unexpected call to ${f}`)
    } else if (cmd.$kind === 'MergeCoins' && !split) {
      coinSource(cmd.MergeCoins!.destination)
      cmd.MergeCoins!.sources.forEach(coinSource)
    } else if (cmd.$kind === 'SplitCoins' && !split) {
      const s = cmd.SplitCoins!
      if (s.amounts.length !== 1) fail('more than one amount')
      coinSource(s.coin)
      if (bcs.u64().parse(pure(s.amounts[0])) !== c.amount.toString()) fail('the amount changed')
      base = JSON.stringify(s.coin)
      splitAt = k
      split = true
    } else if (cmd.$kind === 'TransferObjects' && split && !sent) {
      const t = cmd.TransferObjects!
      if (t.objects.length !== 1 || t.objects[0].$kind !== 'NestedResult' || t.objects[0].NestedResult![0] !== splitAt || t.objects[0].NestedResult![1] !== 0) fail('it sends other coins')
      if (normalizeSuiAddress(bcs.Address.parse(pure(t.address))) !== normalizeSuiAddress(c.to)) fail('another recipient')
      sent = true
    } else fail(`an unexpected ${cmd.$kind} command`)
  }
  // Every withdrawal is the sender's own and comes back unless sent; still, never reserve more than the amount.
  if (withdrawn > c.amount) fail('it withdraws more than the amount')
  // Inputs used by nothing above (for example a withdrawal from the sponsor) are not allowed.
  if (d.inputs.some((i) => i.$kind === 'FundsWithdrawal' && i.FundsWithdrawal!.withdrawFrom.$kind !== 'Sender')) fail('unexpected withdrawal')
  if (!split || !sent) fail('it is not one transfer')

  if (c.objectTypes && coins.length) {
    const coinType = normalizeStructTag(`0x2::coin::Coin<${T}>`)
    const types = await c.objectTypes([...new Set(coins)])
    for (const id of new Set(coins)) {
      const t = types[id] ?? types[normalizeSuiAddress(id)]
      if (!t || normalizeStructTag(t) !== coinType) fail('it would send another coin')
    }
  }
}
