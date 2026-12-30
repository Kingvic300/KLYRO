/**
 * Building and signing a Solana payment on the device: SOL, USDC or USDT, paid for with the wallet's own SOL. No network here.
 * Checked against @solana/web3.js in backend/test/stellar/sol-wallet.test.ts.
 */
import { ed25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concat, enc, fromB58, toB58, toB64 } from './bytes'

const SYSTEM = '11111111111111111111111111111111'
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const BUDGET = 'ComputeBudget111111111111111111111111111111'
export const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const SOL_USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'

/** The wallet's Solana seed. Fixed forever: changing either word changes every wallet's address. */
export const solSeed = (btcKey: Uint8Array) => hkdf(sha256, btcKey, enc.encode('klyro/solana/v1/salt'), enc.encode('klyro/solana/v1/key'), 32)
export const solAddressOf = (seed: Uint8Array) => toB58(ed25519.getPublicKey(seed))

export type SolToken = 'USDC' | 'USDT'
export type SolAsset = 'SOL' | SolToken
export const SOL_DECIMALS: Record<SolAsset, number> = { SOL: 9, USDC: 6, USDT: 6 }
const MINT: Record<SolToken, string> = { USDC: SOL_USDC, USDT: SOL_USDT }

/** The base fee of one signature, and what is offered per unit of work so that it lands when the network is busy. */
const SIGNATURE_FEE = 5_000n
const PRICE = 50_000n
const WORK: Record<SolAsset, number> = { SOL: 2_000, USDC: 90_000, USDT: 90_000 }
export const networkFee = (asset: SolAsset) => SIGNATURE_FEE + (BigInt(WORK[asset]) * PRICE + 999_999n) / 1_000_000n

export class SolSendError extends Error {}

function onCurve(b: Uint8Array) {
  try {
    ed25519.Point.fromBytes(b)
    return true
  } catch {
    return false
  }
}
/** The address of a wallet, or null: not base58, not 32 bytes, or one no key can have (a token account, say), where money would be lost. */
export function parseSolAddress(text: string): string | null {
  const t = text.trim()
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t)) return null
  try {
    const b = fromB58(t)
    return b.length === 32 && t !== SYSTEM && onCurve(b) ? t : null
  } catch {
    return null
  }
}

/** Where `owner` keeps its USDC or USDT. */
export function tokenAccount(owner: string, token: SolToken): string {
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(concat(fromB58(owner), fromB58(TOKEN), fromB58(MINT[token]), Uint8Array.of(bump), fromB58(ATA), enc.encode('ProgramDerivedAddress')))
    if (!onCurve(h)) return toB58(h)
  }
  throw new Error(`No ${token} account for that address.`)
}

/** What the server read from the network for this payment. */
export interface SolInfo {
  address: string
  lamports: string
  usdc: string
  /** Not sent by a server from before USDT. */
  usdt?: string
  blockhash: string
  lastValidBlockHeight: number
  /** The least an account must hold to exist, and what opening a token account costs. */
  rent: { account: number; token: number }
  /** About the recipient, when one was named. `plain`: not a program or a token account. */
  to?: { address: string; exists: boolean; plain: boolean; usdcAccount: boolean; usdtAccount?: boolean } | null
  klyroFee?: { address: string; lamports: string } | null
}
export interface SolPlan {
  asset: SolAsset
  units: bigint
  network: bigint
  /** Opening the recipient's account for the token, when they have none. */
  opening: bigint
  klyro: bigint
}
/** Klyro's fee is never signed above this, whatever the server says. */
const KLYRO_CAP = 1_000_000n

/** The fees, and whether the wallet can pay. `units` null: everything. */
export function planSol(info: SolInfo, asset: SolAsset, units: bigint | null): SolPlan {
  const network = networkFee(asset)
  const klyro = BigInt(info.klyroFee?.lamports ?? 0)
  if (klyro < 0n || klyro > KLYRO_CAP) throw new SolSendError('The fee does not look right. Nothing was sent.')
  const open = asset === 'USDT' ? info.to?.usdtAccount : info.to?.usdcAccount
  const opening = asset !== 'SOL' && info.to && !open ? BigInt(info.rent.token) : 0n
  const fees = network + klyro + opening
  const sol = BigInt(info.lamports)
  const rent = BigInt(info.rent.account)
  const held = asset === 'SOL' ? sol : BigInt((asset === 'USDT' ? info.usdt : info.usdc) ?? 0)
  const amount = units ?? (asset === 'SOL' ? sol - fees : held)
  if (asset !== 'SOL') {
    if (amount > held) throw new SolSendError(`You do not have that much ${asset} on Solana.`)
    // The account that pays must stay above the least an account can hold.
    if (sol < fees + rent) throw new SolSendError(`Solana's fee is paid in SOL. This needs about ${solText(fees + rent)} SOL in your wallet.`)
  } else {
    const left = sol - amount - fees
    if (left < 0n) throw new SolSendError('Not enough SOL for that and the network fee.')
    if (left > 0n && left < rent) throw new SolSendError(`Solana needs you to keep ${solText(rent)} SOL, or send everything.`)
    if (info.to && !info.to.exists && amount < rent) throw new SolSendError(`That address is new, so it must get at least ${solText(rent)} SOL.`)
  }
  if (amount <= 0n) throw new SolSendError('There is nothing left to send after the fee.')
  return { asset, units: amount, network, opening, klyro }
}

export const unitsText = (u: bigint, decimals: number) => {
  const s = u.toString().padStart(decimals + 1, '0')
  const f = s.slice(-decimals).replace(/0+$/, '')
  return `${s.slice(0, -decimals)}${f ? `.${f}` : ''}`
}
export const solText = (lamports: bigint | string | number) => unitsText(BigInt(lamports), 9)
/** Typed text to whole units, or null when it is not a clean amount. */
export function toSolUnits(text: string, asset: SolAsset): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(text.trim())
  const d = SOL_DECIMALS[asset]
  if (!m || (m[2]?.length ?? 0) > d) return null
  const u = BigInt(m[1]! + (m[2] ?? '').padEnd(d, '0'))
  return u > 0n ? u : null
}

/* ------------------------------------------------------------------ the bytes */

interface Meta { key: string; signer?: boolean; writable?: boolean }
interface Ix { program: string; keys: Meta[]; data: Uint8Array }

const le = (v: bigint, bytes: number) => Uint8Array.from({ length: bytes }, (_, i) => Number((v >> BigInt(8 * i)) & 255n))
/** Solana's compact length. Nothing here is longer than 127. */
const len = (n: number) => {
  if (n > 127) throw new Error('Too long for this transaction.')
  return Uint8Array.of(n)
}

function message(payer: string, blockhash: string, ixs: Ix[]): Uint8Array {
  const all = new Map<string, { signer: boolean; writable: boolean }>([[payer, { signer: true, writable: true }]])
  for (const m of ixs.flatMap((ix) => [...ix.keys, { key: ix.program } as Meta])) {
    const a = all.get(m.key) ?? { signer: false, writable: false }
    all.set(m.key, { signer: a.signer || !!m.signer, writable: a.writable || !!m.writable })
  }
  const rank = (a: { signer: boolean; writable: boolean }) => (a.signer ? 0 : 2) + (a.writable ? 0 : 1)
  // The sort is stable, so the payer, first in, stays first.
  const keys = [...all].sort((a, b) => rank(a[1]) - rank(b[1]))
  const at = new Map(keys.map(([k], i) => [k, i]))
  const count = (f: (a: { signer: boolean; writable: boolean }) => boolean) => keys.filter(([, a]) => f(a)).length
  return concat(
    Uint8Array.of(count((a) => a.signer), count((a) => a.signer && !a.writable), count((a) => !a.signer && !a.writable)),
    len(keys.length),
    ...keys.map(([k]) => fromB58(k)),
    fromB58(blockhash),
    len(ixs.length),
    ...ixs.map((ix) => concat(Uint8Array.of(at.get(ix.program)!), len(ix.keys.length), Uint8Array.from(ix.keys.map((k) => at.get(k.key)!)), len(ix.data.length), ix.data)),
  )
}

const pay = (from: string, to: string, lamports: bigint): Ix => ({ program: SYSTEM, keys: [{ key: from, signer: true, writable: true }, { key: to, writable: true }], data: concat(le(2n, 4), le(lamports, 8)) })

/** Signs `plan` to `to` with the wallet's key. `id` is the transaction's own id, known before it is sent. */
export function buildSol(seed: Uint8Array, info: SolInfo, plan: SolPlan, to: string): { tx: string; id: string } {
  const from = toB58(ed25519.getPublicKey(seed))
  if (from !== info.address) throw new SolSendError('This device does not open that Solana wallet. Nothing was sent.')
  if (parseSolAddress(to) !== to) throw new SolSendError('That is not a Solana wallet address.')
  if (info.to?.address !== to) throw new SolSendError('The address changed. Review it again.')
  if (!info.to.plain) throw new SolSendError('That address belongs to a program or a token account. Ask for their wallet address.')
  const ixs: Ix[] = [
    { program: BUDGET, keys: [], data: concat(Uint8Array.of(2), le(BigInt(WORK[plan.asset]), 4)) },
    { program: BUDGET, keys: [], data: concat(Uint8Array.of(3), le(PRICE, 8)) },
  ]
  if (plan.asset === 'SOL') ixs.push(pay(from, to, plan.units))
  else {
    const mint = MINT[plan.asset]
    const [mine, theirs] = [tokenAccount(from, plan.asset), tokenAccount(to, plan.asset)]
    // Does nothing when the account is already there.
    ixs.push({ program: ATA, keys: [{ key: from, signer: true, writable: true }, { key: theirs, writable: true }, { key: to }, { key: mint }, { key: SYSTEM }, { key: TOKEN }], data: Uint8Array.of(1) })
    ixs.push({ program: TOKEN, keys: [{ key: mine, writable: true }, { key: mint }, { key: theirs, writable: true }, { key: from, signer: true }], data: concat(Uint8Array.of(12), le(plan.units, 8), Uint8Array.of(6)) })
  }
  if (plan.klyro > 0n) ixs.push(pay(from, info.klyroFee!.address, plan.klyro))
  const msg = message(from, info.blockhash, ixs)
  const sig = ed25519.sign(msg, seed)
  return { tx: toB64(concat(Uint8Array.of(1), sig, msg)), id: toB58(sig) }
}
