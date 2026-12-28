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
 *      With `fee`: the split is the amount plus Klyro's fee, the fee is split off it once and sent to
 *      the fee address, both exactly as shown on the review.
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
import { decodeSuiPrivateKey, messageWithIntent } from '@mysten/sui/cryptography'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { bcs } from '@mysten/sui/bcs'
import { deriveObjectID, normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils'
import { PasskeyPublicKey } from '@mysten/sui/keypairs/passkey'
import { p256 } from '@noble/curves/nist.js'
import { PayloadMismatch } from './verify-stellar.js'
import { MultiSigPublicKey } from '@mysten/sui/multisig'
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk/base'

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
  /** Klyro's fee, paid in the same asset inside the transaction, as the review showed it (base units). */
  fee?: { to: string; amount: bigint }
  /** The money goes into a claim link instead of to an address: `to` is the link's own address. */
  link?: boolean
  /** With this transfer (Klyro's fee), one change to who signs for `sender`: `signer` null readies its alias list, else `signer` becomes the only one, or the only one with `code` (the wallet's recovery code). */
  alias?: { signer: string | null; code?: string | null }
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

  const links = c.link ? (c.network === 'devnet' ? fail('no claim links on devnet') : SUI_LINKS[c.network]) : null
  let made = false
  const inStore = (arg: { $kind: string; Input?: number }) => {
    const i = input(arg)
    if (i.$kind !== 'Object' || i.Object?.$kind !== 'SharedObject' || normalizeSuiAddress(i.Object.SharedObject!.objectId) !== links!.store) fail('another link contract')
  }
  let aliased = false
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
  // The fee: split once off the first split's coin, sent once to the fee address.
  const fee = c.fee && c.fee.amount > 0n ? c.fee : undefined
  const total = c.amount + (fee?.amount ?? 0n)
  let feeAt = -1
  let feeSent = false
  const isResult = (a: { $kind: string; NestedResult?: [number, number] }, at: number) => a.$kind === 'NestedResult' && a.NestedResult![0] === at && a.NestedResult![1] === 0
  for (const [k, cmd] of d.commands.entries()) {
    if (c.alias && cmd.$kind === 'MoveCall' && fn(cmd.MoveCall!).startsWith(`${normalizeSuiAddress('0x2')}::address_alias::`)) {
      const m = cmd.MoveCall!
      const { signer, code } = c.alias
      const i = input(m.arguments[0]!)
      const on = i.$kind === 'Object' && i.Object?.$kind === 'SharedObject' ? normalizeSuiAddress(i.Object.SharedObject!.objectId) : fail('unexpected object input')
      if (aliased || m.typeArguments.length || m.function !== (signer ? 'replace_all' : 'enable') || m.arguments.length !== (signer ? 2 : 1)) fail('an unexpected change to who controls your account')
      if (on !== (signer ? suiAliasesId(me) : normalizeSuiAddress(SUI_ALIAS_STATE))) fail('it changes another account')
      if (signer) {
        const to = bcs.vector(bcs.Address).parse(pure(m.arguments[1]!)).map((a) => normalizeSuiAddress(a))
        const want = [signer, ...(code ? [code] : [])].map((a) => normalizeSuiAddress(a))
        if (to.length !== want.length || !want.every((a, i) => to[i] === a)) fail('it gives your account to someone else')
      }
      aliased = true
    } else if (links && cmd.$kind === 'MoveCall' && normalizeSuiAddress(cmd.MoveCall!.package) === links.package) {
      // A claim link: an empty bag for the link's address, then the amount put into it.
      const m = cmd.MoveCall!
      if (m.module !== 'zk_bag') fail('an unexpected call')
      inStore(m.arguments[0]!)
      if (normalizeSuiAddress(bcs.Address.parse(pure(m.arguments[1]!))) !== normalizeSuiAddress(c.to)) fail('another link')
      if (m.function === 'new' && !made && m.arguments.length === 2) made = true
      else if (m.function === 'add' && made && !sent && m.arguments.length === 3) {
        if (m.typeArguments.length !== 1 || normalizeStructTag(m.typeArguments[0]!) !== normalizeStructTag(`0x2::coin::Coin<${T}>`)) fail('it would send another coin')
        if (!split || (fee && feeAt < 0) || !isResult(m.arguments[2]!, splitAt)) fail('it sends other coins')
        sent = true
      } else fail('an unexpected call')
    } else if (cmd.$kind === 'MoveCall') {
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
      if (bcs.u64().parse(pure(s.amounts[0])) !== total.toString()) fail('the amount changed')
      base = JSON.stringify(s.coin)
      splitAt = k
      split = true
    } else if (cmd.$kind === 'SplitCoins' && split && fee && feeAt < 0) {
      // The fee, split off the amount's coin.
      const s = cmd.SplitCoins!
      if (s.amounts.length !== 1 || !isResult(s.coin, splitAt)) fail('unexpected split')
      if (bcs.u64().parse(pure(s.amounts[0])) !== fee.amount.toString()) fail('the fee changed')
      feeAt = k
    } else if (cmd.$kind === 'TransferObjects' && split && (!fee || feeAt >= 0)) {
      const t = cmd.TransferObjects!
      if (t.objects.length !== 1) fail('it sends other coins')
      const dest = normalizeSuiAddress(bcs.Address.parse(pure(t.address)))
      if (!sent && !links && isResult(t.objects[0], splitAt)) {
        if (dest !== normalizeSuiAddress(c.to)) fail('another recipient')
        sent = true
      } else if (fee && !feeSent && isResult(t.objects[0], feeAt)) {
        if (dest !== normalizeSuiAddress(fee.to)) fail('the fee goes to someone else')
        feeSent = true
      } else fail('it sends other coins')
    } else fail(`an unexpected ${cmd.$kind} command`)
  }
  // Every withdrawal is the sender's own and comes back unless sent; still, never reserve more than the amount.
  if (withdrawn > total) fail('it withdraws more than the amount')
  // Inputs used by nothing above (for example a withdrawal from the sponsor) are not allowed.
  if (d.inputs.some((i) => i.$kind === 'FundsWithdrawal' && i.FundsWithdrawal!.withdrawFrom.$kind !== 'Sender')) fail('unexpected withdrawal')
  if (!split || !sent) fail('it is not one transfer')
  if (fee && !feeSent) fail('the fee is not paid as shown')
  if (c.alias && !aliased) fail('it does not update your devices')

  if (c.objectTypes && coins.length) {
    const coinType = normalizeStructTag(`0x2::coin::Coin<${T}>`)
    const types = await c.objectTypes([...new Set(coins)])
    for (const id of new Set(coins)) {
      const t = types[id] ?? types[normalizeSuiAddress(id)]
      if (!t || normalizeStructTag(t) !== coinType) fail('it would send another coin')
    }
  }
}

/* ---------------------------------------------------------------- address aliases: who signs for an address */

/** The shared object that hands out alias lists, and the list of one address. */
export const SUI_ALIAS_STATE = '0xa'
export const suiAliasesId = (address: string) => normalizeSuiAddress(deriveObjectID(SUI_ALIAS_STATE, '0x2::address_alias::AliasKey', bcs.Address.serialize(address).toBytes()))

/** Mysten's public Sui GraphQL services: not Klyro's server. */
export const PUBLIC_SUI_GRAPHQL = (network: string) => `https://graphql.${network}.sui.io/graphql`

/** Who signs for `address` instead of its own keys, read from a public Sui node; null while it has no aliases. Throws when it can't be read. */
export async function suiAliasesOnChain(address: string, network: string, fetcher: typeof fetch = fetch): Promise<string[] | null> {
  const r = await fetcher(PUBLIC_SUI_GRAPHQL(network), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'query($id:SuiAddress!){ object(address:$id){ asMoveObject{ contents{ type{ repr } bcs } } } }', variables: { id: suiAliasesId(address) } }),
  })
  const j = (await r.json()) as { data?: { object: { asMoveObject?: { contents?: { type?: { repr?: string }; bcs?: string } } } | null }; errors?: unknown[] }
  if (!r.ok || !j.data || j.errors?.length) throw new Error('Sui did not answer')
  if (!j.data.object) return null
  const c = j.data.object.asMoveObject?.contents
  if (!c?.bcs || normalizeStructTag(c.type?.repr ?? '') !== normalizeStructTag('0x2::address_alias::AddressAliases')) throw new Error('unexpected answer from Sui')
  return bcs.struct('AddressAliases', { id: bcs.Address, aliases: bcs.vector(bcs.Address) }).parse(Uint8Array.from(atob(c.bcs), (x) => x.charCodeAt(0))).aliases.map((a) => normalizeSuiAddress(a))
}

/**
 * `address` belongs to `account` (the account a wallet's keys make, worked out on the device): it is that account, or an address
 * for which Sui takes `account`'s signature and nobody else's but the wallet's own recovery codes (`codes`, known to this device).
 */
export async function isSuiAccountOf(address: string, account: string, network: string, fetcher: typeof fetch = fetch, codes: string[] = []): Promise<boolean> {
  if (normalizeSuiAddress(address) === normalizeSuiAddress(account)) return true
  const a = await suiAliasesOnChain(address, network, fetcher)
  const own = codes.map((x) => normalizeSuiAddress(x))
  return !!a?.includes(normalizeSuiAddress(account)) && a.every((x) => x === normalizeSuiAddress(account) || own.includes(x))
}

/* ---------------------------------------------------------------- claim links (Slush's zkSend contract) */

/**
 * Mysten's zkSend contract, the one Slush's own links use. A link is a bag of coins kept under the link's address: whoever holds the
 * link's key empties it once, and until then the person who made it can take it back.
 * Ids from @mysten/zksend 2.0.6 (Apache-2.0).
 */
export const SUI_LINKS = {
  mainnet: { package: '0x5bb7d0bb3240011336ca9015f553b2646302a4f05f821160344e9ec5a988f740', store: '0x65b215a3f2a951c94313a89c43f0adbd2fd9ea78a0badf81e27d1c9868a8b6fe', table: '0x616db54ca564660cd58e36a4548be68b289371ef2611485c62c374a60960084e' },
  testnet: { package: '0x036fee67274d0d85c3532f58296abe0dee86b93864f1b2b9074be6adb388f138', store: '0x5c63e71734c82c48a3cb9124c54001d1a09736cfb1668b3b30cd92a96dd4d0ce', table: '0x4e1bc4085d64005e03eb4eab2510d527aeba9548cda431cb8f149ff37451f870' },
} as const

/** A link's one-time key: new, or read back from a link. Made and used only on the person's device. */
export function suiLinkKey(secret?: Uint8Array) {
  const k = secret ? Ed25519Keypair.fromSecretKey(secret) : Ed25519Keypair.generate()
  return { address: k.toSuiAddress(), secret: decodeSuiPrivateKey(k.getSecretKey()).secretKey, sign: async (txBytes: Uint8Array) => (await k.signTransaction(txBytes)).signature }
}

/**
 * Before a link's key (a claim) or the passkey (`reclaim`: the sender cancels) signs: the transaction opens this one link, and every
 * coin in it goes to `to`. Someone else pays the gas. Nothing else happens.
 */
export function checkSuiClaim(c: { txBytes: Uint8Array; challenge?: Uint8Array; sender: string; link: string; to: string; network: 'mainnet' | 'testnet'; reclaim?: boolean }): void {
  if (c.challenge && !equalBytes(suiChallenge(c.txBytes), c.challenge)) fail('challenge does not match the transaction')
  let d: ReturnType<Transaction['getData']>
  try {
    d = Transaction.from(c.txBytes).getData()
  } catch {
    return fail('unreadable transaction')
  }
  const L = SUI_LINKS[c.network]
  const me = normalizeSuiAddress(c.sender)
  if (!d.sender || normalizeSuiAddress(d.sender) !== me) fail('another sender')
  if (!d.gasData.owner || normalizeSuiAddress(d.gasData.owner) === me) fail('your own coins would pay the gas')
  type Arg = { $kind: string; Input?: number; Result?: number; NestedResult?: [number, number] }
  const input = (a?: Arg) => (a?.$kind === 'Input' ? d.inputs[a.Input!] : undefined) ?? fail('unexpected argument')
  const address = (a?: Arg) => {
    const i = input(a)
    if (i.$kind !== 'Pure' || !i.Pure) return fail('unexpected value input')
    return normalizeSuiAddress(bcs.Address.parse(Uint8Array.from(atob(i.Pure.bytes), (ch) => ch.charCodeAt(0))))
  }
  const result = (a: Arg | undefined, at: number, n: number) => (a?.$kind === 'NestedResult' && a.NestedResult![0] === at && a.NestedResult![1] === n) || (n === 0 && a?.$kind === 'Result' && a.Result === at)
  let waiting: { at: number; coin: string } | null = null
  let took = 0
  let done = false
  for (const [k, cmd] of d.commands.entries()) {
    if (cmd.$kind !== 'MoveCall') return fail(`an unexpected ${cmd.$kind} command`)
    const m = cmd.MoveCall!
    const args = m.arguments as Arg[]
    const f = `${normalizeSuiAddress(m.package)}::${m.module}::${m.function}`
    if (done) fail('an unexpected call')
    if (k === 0) {
      if (f !== `${L.package}::zk_bag::${c.reclaim ? 'reclaim' : 'init_claim'}` || args.length !== (c.reclaim ? 2 : 1)) fail('it does not open the link')
      const i = input(args[0])
      if (i.$kind !== 'Object' || i.Object?.$kind !== 'SharedObject' || normalizeSuiAddress(i.Object.SharedObject!.objectId) !== L.store) fail('another link contract')
      if (c.reclaim && address(args[1]) !== normalizeSuiAddress(c.link)) fail('another link')
      if (!c.reclaim && me !== normalizeSuiAddress(c.link)) fail('another link')
    } else if (f === `${L.package}::zk_bag::claim` && !waiting) {
      const coin = /^(0x0*2::coin::Coin)<(.+)>$/.exec(normalizeStructTag(m.typeArguments[0] ?? ''))
      const i = input(args[2])
      if (!coin || m.typeArguments.length !== 1 || !result(args[0], 0, 0) || !result(args[1], 0, 1) || i.$kind !== 'Object' || i.Object?.$kind !== 'Receiving') return fail('it takes something else')
      waiting = { at: k, coin: normalizeStructTag(coin[2]!) }
    } else if (f === `${normalizeSuiAddress('0x2')}::coin::send_funds` && waiting) {
      if (m.typeArguments.length !== 1 || normalizeStructTag(m.typeArguments[0]!) !== waiting.coin || !result(args[0], waiting.at, 0)) fail('it moves other coins')
      if (address(args[1]) !== normalizeSuiAddress(c.to)) fail('the money goes to someone else')
      waiting = null
      took++
    } else if (f === `${L.package}::zk_bag::finalize` && !waiting && took) {
      if (!result(args[0], 0, 0) || !result(args[1], 0, 1)) fail('unexpected argument')
      done = true
    } else fail(`an unexpected call to ${f}`)
  }
  if (!done) fail('it is not one claim')
}

/* ---------------------------------------------------------------- swaps (DeepBook) */

/** DeepBook v3 on mainnet: its package and the SUI/USDC pool (a test keeps these equal to the server's). */
export const DEEPBOOK = {
  package: '0xbca0cefe720330e7bb4f2283438b68de6a0e656688db4ac90d61e71fe6151fe8',
  pool: '0xe05dafb5133bcffb8d59f4e12465dc0e9faeaa05e3e342a08fe135800e3e4407',
  deep: '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP',
}

export interface SuiSwapCheck {
  txBytes: Uint8Array
  challenge: Uint8Array
  sender: string
  from: 'SUI' | 'USDC'
  /** Base units sold, Klyro's fee included. */
  amount: bigint
  /** Base units of the other asset the pool must give at least. */
  minOut: bigint
  /** Klyro's fee as the review showed it; never more than 1% of the amount. */
  fee: { to: string; amount: bigint }
}

/**
 * The transaction must be exactly: take `amount` of the sender's `from`, send the fee off it, swap the
 * rest on the SUI/USDC pool for at least `minOut`, prove that much was bought (split it off and put it
 * back: the pool skips its own check when the amount is too small to trade), and give everything back.
 */
export function checkSuiSwap(c: SuiSwapCheck): void {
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
  if (c.fee.amount * 100n > c.amount) fail('the fee is more than 1%')

  const SUI = normalizeStructTag(SUI_COIN_TYPES.SUI)
  const USDC = normalizeStructTag(SUI_COIN_TYPES.USDC.mainnet)
  const T = c.from === 'SUI' ? SUI : USDC
  const two = normalizeSuiAddress('0x2')
  type Arg = { $kind: string; Input?: number; Result?: number; NestedResult?: [number, number] }
  const input = (a: Arg) => (a.$kind === 'Input' ? d.inputs[a.Input!] : undefined) ?? fail('unexpected argument')
  const pure = (a: Arg) => {
    const i = input(a)
    if (i.$kind !== 'Pure' || !i.Pure) return fail('unexpected value input')
    return Uint8Array.from(atob(i.Pure.bytes), (ch) => ch.charCodeAt(0))
  }
  const address = (a: Arg) => normalizeSuiAddress(bcs.Address.parse(pure(a)))
  const shared = (a: Arg, id: string) => {
    const i = input(a)
    const got = i.$kind === 'Object' && i.Object?.$kind === 'SharedObject' ? normalizeSuiAddress(i.Object.SharedObject!.objectId) : ''
    if (got !== normalizeSuiAddress(id)) fail('another pool')
  }
  const from = (a: Arg, at: number, n: number) => a.$kind === 'NestedResult' && a.NestedResult![0] === at && a.NestedResult![1] === n

  const redeemed = new Set<number>()
  let withdrawn = 0n
  // The command that split off the amount sold.
  let coinAt = -1
  let deepAt = -1
  let feeAt = -1
  let feeSent = false
  let swapAt = -1
  let leastAt = -1
  let proven = false
  let returned = false
  const source = (a: Arg) => {
    if (a.$kind === 'Input') {
      const i = input(a)
      if (i.$kind !== 'Object' || i.Object?.$kind !== 'ImmOrOwnedObject') fail('unexpected object input')
      return
    }
    const at = a.$kind === 'Result' ? a.Result : a.$kind === 'NestedResult' && a.NestedResult![1] === 0 ? a.NestedResult![0] : undefined
    if (at === undefined || !redeemed.has(at)) fail('unexpected coin')
  }
  for (const [k, cmd] of d.commands.entries()) {
    if (cmd.$kind === 'MoveCall') {
      const m = cmd.MoveCall!
      const pkg = normalizeSuiAddress(m.package)
      const types = m.typeArguments.map((t) => normalizeStructTag(t))
      const f = `${m.module}::${m.function}`
      if (pkg === two && f === 'coin::redeem_funds' && swapAt < 0) {
        const w = input(m.arguments[0])
        const fw = w.$kind === 'FundsWithdrawal' ? w.FundsWithdrawal : undefined
        if (types[0] !== T || !fw || fw.withdrawFrom.$kind !== 'Sender' || fw.typeArg.$kind !== 'Balance' || normalizeStructTag(fw.typeArg.Balance) !== T || fw.reservation.$kind !== 'MaxAmountU64') fail('unexpected withdrawal')
        withdrawn += BigInt(fw!.reservation.MaxAmountU64!)
        redeemed.add(k)
      } else if (pkg === two && (f === 'coin::send_funds' || f === 'coin::destroy_zero')) {
        // Change from an address balance going back to the sender (never the coin being swapped).
        if (types[0] !== T || (coinAt >= 0 && from(m.arguments[0]!, coinAt, 0))) fail('unexpected coin call')
        if (f === 'coin::send_funds' && address(m.arguments[1]) !== me) fail('the change goes to someone else')
      } else if (pkg === two && f === 'coin::zero' && deepAt < 0) {
        if (types[0] !== normalizeStructTag(DEEPBOOK.deep) || m.arguments.length) fail('unexpected coin call')
        deepAt = k
      } else if (pkg === normalizeSuiAddress(DEEPBOOK.package) && f === `pool::${c.from === 'SUI' ? 'swap_exact_base_for_quote' : 'swap_exact_quote_for_base'}` && swapAt < 0) {
        const [pool, coinIn, deep, min, clock] = m.arguments as Arg[]
        if (m.arguments.length !== 5 || types[0] !== SUI || types[1] !== USDC) fail('another pair')
        shared(pool!, DEEPBOOK.pool)
        shared(clock!, '0x6')
        if (coinAt < 0 || !from(coinIn!, coinAt, 0) || !(deep!.$kind === 'Result' ? deep!.Result === deepAt : from(deep!, deepAt, 0))) fail('the swap takes other coins')
        if (bcs.u64().parse(pure(min!)) !== c.minOut.toString()) fail('the minimum you receive changed')
        swapAt = k
      } else fail(`an unexpected call to ${f}`)
    } else if (cmd.$kind === 'MergeCoins' && coinAt < 0) {
      source(cmd.MergeCoins!.destination)
      cmd.MergeCoins!.sources.forEach(source)
    } else if (cmd.$kind === 'SplitCoins' && coinAt < 0) {
      const s = cmd.SplitCoins!
      if (s.amounts.length !== 1 || bcs.u64().parse(pure(s.amounts[0]!)) !== c.amount.toString()) fail('the amount changed')
      source(s.coin)
      coinAt = k
    } else if (cmd.$kind === 'SplitCoins' && swapAt >= 0 && leastAt < 0 && !returned) {
      const s = cmd.SplitCoins!
      if (s.amounts.length !== 1 || !from(s.coin, swapAt, c.from === 'SUI' ? 1 : 0) || bcs.u64().parse(pure(s.amounts[0]!)) !== c.minOut.toString()) fail('the minimum you receive changed')
      leastAt = k
    } else if (cmd.$kind === 'MergeCoins' && leastAt >= 0 && !proven && !returned) {
      const m = cmd.MergeCoins!
      if (!from(m.destination, swapAt, c.from === 'SUI' ? 1 : 0) || m.sources.length !== 1 || !from(m.sources[0]!, leastAt, 0)) fail('unexpected coin')
      proven = true
    } else if (cmd.$kind === 'SplitCoins' && feeAt < 0 && swapAt < 0 && c.fee.amount > 0n) {
      const s = cmd.SplitCoins!
      if (s.amounts.length !== 1 || coinAt < 0 || !from(s.coin, coinAt, 0) || bcs.u64().parse(pure(s.amounts[0]!)) !== c.fee.amount.toString()) fail('the fee changed')
      feeAt = k
    } else if (cmd.$kind === 'TransferObjects') {
      const t = cmd.TransferObjects!
      if (!feeSent && feeAt >= 0 && t.objects.length === 1 && from(t.objects[0]!, feeAt, 0)) {
        if (address(t.address) !== normalizeSuiAddress(c.fee.to)) fail('the fee goes to someone else')
        feeSent = true
      } else if (!returned && swapAt >= 0 && t.objects.length === 3 && t.objects.every((o, n) => from(o, swapAt, n))) {
        if (address(t.address) !== me) fail('the swap pays someone else')
        returned = true
      } else fail('it sends other coins')
    } else fail(`an unexpected ${cmd.$kind} command`)
  }
  if (withdrawn > c.amount) fail('it withdraws more than the amount')
  if (!proven) fail('nothing makes sure you get the minimum')
  if (swapAt < 0 || !returned || (c.fee.amount > 0n && !feeSent)) fail('it is not the swap you asked for')
}

/* ---------------------------------------------------------------- the shared Sui account (multisig) */

/**
 * A wallet's Sui account is a Sui multisig: each of its passkeys weighs `threshold` (any one device
 * sends alone), each guardian weighs 1 (it takes `threshold` guardians to recover). The threshold is
 * the wallet's Stellar recovery threshold, at least 2. Sui has no timelock: guardians can only ever
 * move funds into the account the wallet's current passkeys control, which changes only through
 * Stellar recovery, whose timelock the owner can cancel.
 */
export const SUI_MIN_THRESHOLD = 2

const compressed = (k: Uint8Array) => (k.length === 33 ? k : p256.Point.fromBytes(k).toBytes(true))
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

export interface SuiPlan {
  /** The wallet's passkeys (33-byte keys), sorted. */
  devices: Uint8Array[]
  /** One passkey per guardian wallet (33-byte keys), sorted; empty when too few guardians are Klyro wallets. */
  guardians: Uint8Array[]
  threshold: number
}

/** The Sui multisig of a plan. Keys are de-duplicated and sorted, so every party gets the same address. */
export function suiMultisig(devicesIn: Uint8Array[], guardiansIn: Uint8Array[] = [], thresholdIn = SUI_MIN_THRESHOLD) {
  const uniq = (ks: Uint8Array[]) => [...new Map(ks.map((k) => compressed(k)).map((k) => [hex(k), k])).entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, k]) => k)
  const devices = uniq(devicesIn)
  let guardians = uniq(guardiansIn).filter((g) => !devices.some((d) => hex(d) === hex(g)))
  const threshold = Math.max(SUI_MIN_THRESHOLD, thresholdIn)
  // Fewer guardians than the threshold could never recover anything: leave them out.
  if (guardians.length < threshold) guardians = []
  if (!devices.length) throw new Error('no passkeys')
  if (devices.length + guardians.length > 10) throw new Error('a Sui multisig holds at most 10 keys')
  const publicKey = MultiSigPublicKey.fromPublicKeys({
    threshold,
    publicKeys: [...devices.map((k) => ({ publicKey: new PasskeyPublicKey(k), weight: threshold })), ...guardians.map((k) => ({ publicKey: new PasskeyPublicKey(k), weight: 1 }))],
  })
  return { address: publicKey.toSuiAddress(), publicKey, devices, guardians, threshold }
}

/** Public Stellar RPC nodes (they answer browsers): read from one that is not Klyro's server. */
export const PUBLIC_STELLAR_RPC = { mainnet: ['https://mainnet.sorobanrpc.com', 'https://rpc.lightsail.network', 'https://soroban-rpc.mainnet.stellar.gateway.fm'], testnet: ['https://soroban-testnet.stellar.org'] } as const

/** What a Klyro wallet's Stellar contract holds that the Sui account depends on. */
export interface WalletOnChain {
  passkeys: Uint8Array[]
  recovery: { guardians: string[]; threshold: number } | null
}

/** A Klyro wallet's passkeys and recovery settings, read from its Stellar contract on a public node. */
export async function walletOnChain(wallet: string, rpcs: readonly string[], fetcher: typeof fetch = fetch): Promise<WalletOnChain | null> {
  const X = xdr as unknown as Record<string, any>
  const key = X.LedgerKey.contractData(new X.LedgerKeyContractData({ contract: Address.fromString(wallet).toScAddress(), key: X.ScVal.scvLedgerKeyContractInstance(), durability: X.ContractDataDurability.persistent })).toXDR('base64')
  let last: unknown
  for (const url of rpcs) {
    try {
      const r = (await (await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLedgerEntries', params: { keys: [key] } }) })).json()) as { result?: { entries?: { xdr: string }[] } }
      if (!r.result) throw new Error('no answer')
      const entry = r.result.entries?.[0]
      if (!entry) return null
      const d = X.LedgerEntryData.fromXDR(entry.xdr, 'base64')
      const out: WalletOnChain = { passkeys: [], recovery: null }
      for (const e of d.contractData.val.instance.storage ?? []) {
        const k = scValToNative(e.key) as unknown
        if (!Array.isArray(k)) continue
        if (k[0] === 'Passkeys') out.passkeys = (scValToNative(e.val) as Uint8Array[]).map((b) => new Uint8Array(b))
        if (k[0] === 'RecoveryConfig') {
          const v = scValToNative(e.val) as { guardians: string[]; threshold: number }
          out.recovery = { guardians: v.guardians, threshold: Number(v.threshold) }
        }
      }
      return out
    } catch (e) {
      last = e
    }
  }
  throw new Error(`could not read the wallet from Stellar: ${(last as Error)?.message ?? 'no node answered'}`)
}

/**
 * The passkeys a Klyro wallet trusts, read from the chain itself. `own`: this device's passkey, the answer for a wallet
 * that is not on Stellar yet (it is created there with its first payment, and has only the passkey it was made with).
 */
export async function walletPasskeysOnChain(wallet: string, rpcs: readonly string[], fetcher: typeof fetch = fetch, own?: Uint8Array): Promise<Uint8Array[]> {
  const w = await walletOnChain(wallet, rpcs, fetcher)
  return w ? w.passkeys : own ? [own] : []
}

/**
 * A wallet's Sui plan from the chain: its passkeys, and for guardians that are Klyro wallets, each
 * one's first passkey (one key per guardian, so a guardian with two devices still counts once).
 * `own`: as in walletPasskeysOnChain.
 */
export async function suiPlanOnChain(wallet: string, rpcs: readonly string[], fetcher: typeof fetch = fetch, own?: Uint8Array): Promise<SuiPlan> {
  const w = (await walletOnChain(wallet, rpcs, fetcher)) ?? (own ? { passkeys: [own], recovery: null } : null)
  if (!w?.passkeys.length) throw new Error('that wallet has no passkeys on Stellar')
  const threshold = Math.max(SUI_MIN_THRESHOLD, w.recovery?.threshold ?? 0)
  const guardians: Uint8Array[] = []
  for (const g of w.recovery?.guardians ?? []) {
    if (!g.startsWith('C')) continue
    const gw = await walletOnChain(g, rpcs, fetcher).catch(() => null)
    if (gw?.passkeys[0]) guardians.push(gw.passkeys[0])
  }
  const ms = suiMultisig(w.passkeys, guardians, threshold)
  return { devices: ms.devices, guardians: ms.guardians, threshold: ms.threshold }
}

/** A wallet's current Sui account, computed from the chain (as a guardian sees a friend's). */
export async function suiAccountOnChain(wallet: string, rpcs: readonly string[], fetcher: typeof fetch = fetch) {
  const plan = await suiPlanOnChain(wallet, rpcs, fetcher)
  return suiMultisig(plan.devices, plan.guardians, plan.threshold).address
}

/**
 * On the device, before its passkey signs for the wallet's Sui account: the account is computed here
 * from the chain (not taken from the server), and this device's passkey must be one of its devices.
 * Returns the account's address.
 */
export async function checkSuiAccount(c: { wallet: string; myPublicKey: Uint8Array; rpcs: readonly string[]; fetcher?: typeof fetch }) {
  const plan = await suiPlanOnChain(c.wallet, c.rpcs, c.fetcher, c.myPublicKey).catch((e: Error) => fail(e.message))
  if (!plan.devices.some((k) => hex(k) === hex(compressed(c.myPublicKey)))) fail('this device’s passkey is not one of your wallet’s passkeys')
  return suiMultisig(plan.devices, plan.guardians, plan.threshold).address
}

/**
 * Moving funds out of an earlier address of a wallet (before a device or guardian changed): the
 * address is computed here from the keys the server gave, and this passkey must be one of its
 * devices (its owner's) or, for a guardian rescue, one of its guardians. Returns the address.
 */
export function checkSuiPrevious(c: { plan: { devices: Uint8Array[]; guardians: Uint8Array[]; threshold: number }; myPublicKey: Uint8Array; as: 'device' | 'guardian' }) {
  const ms = suiMultisig(c.plan.devices, c.plan.guardians, c.plan.threshold)
  const me = hex(compressed(c.myPublicKey))
  const list = c.as === 'device' ? ms.devices : ms.guardians
  if (!list.some((k) => hex(k) === me)) fail(c.as === 'device' ? 'this device is not one of that address’s keys' : 'you are not a guardian of that address')
  return ms.address
}
