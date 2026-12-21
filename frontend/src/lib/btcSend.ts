/**
 * Sending Bitcoin. The transaction is built and signed on this phone with the passkey-derived key; Klyro's server only
 * hands over the wallet's outputs and fee rates and passes the signed bytes to the network. Pure functions: no network here.
 */
import * as btc from '@scure/btc-signer'
import { secp256k1 } from '@noble/curves/secp256k1.js'

export interface Utxo { txid: string; vout: number; value: number; confirmed: boolean }
export interface BuiltSend { hex: string; txid: string; fee: number; sats: number; change: number; inputs: number; vbytes: number }

export const DUST = 546
/** Virtual size of a native-SegWit send: overhead + inputs + outputs. Slightly high on purpose, so a fee is never short. */
export const vbytesOf = (inputs: number, outputs: number) => Math.ceil(10.5 + 68 * inputs + 31 * outputs)

export class SendError extends Error {}

/** The address, if it is a valid Bitcoin mainnet address of any common kind. */
export function parseBtcAddress(a: string): string | null {
  const s = a.trim().replace(/^bitcoin:/i, '').split('?')[0]
  try {
    btc.Address(btc.NETWORK).decode(s)
    return s
  } catch {
    return null
  }
}

/** Picks confirmed outputs, largest first, until they cover the amount and the fee. `sweep` spends everything. */
export function planSend(utxos: Utxo[], sats: number, feeRate: number, sweep: boolean) {
  const spendable = utxos.filter((u) => u.confirmed).sort((a, b) => b.value - a.value)
  if (!spendable.length) throw new SendError('There is no confirmed Bitcoin to send yet.')
  if (!(feeRate >= 1)) throw new SendError('The fee rate is not valid.')
  if (sweep) {
    const total = spendable.reduce((n, u) => n + u.value, 0)
    const fee = Math.ceil(vbytesOf(spendable.length, 1) * feeRate)
    const send = total - fee
    if (send < DUST) throw new SendError('The balance is too small to cover the network fee.')
    return { picked: spendable, send, fee, change: 0 }
  }
  if (!Number.isInteger(sats) || sats < DUST) throw new SendError(`The smallest amount you can send is ${DUST} sats.`)
  const picked: Utxo[] = []
  let sum = 0
  for (const u of spendable) {
    picked.push(u)
    sum += u.value
    const feeWithChange = Math.ceil(vbytesOf(picked.length, 2) * feeRate)
    if (sum >= sats + feeWithChange) {
      const change = sum - sats - feeWithChange
      if (change >= DUST) return { picked, send: sats, fee: feeWithChange, change }
      // Change too small to be worth an output: it goes to the network, which is the fee for this send.
      const feeNoChange = sum - sats
      if (feeNoChange >= Math.ceil(vbytesOf(picked.length, 1) * feeRate)) return { picked, send: sats, fee: feeNoChange, change: 0 }
    }
  }
  const have = spendable.reduce((n, u) => n + u.value, 0)
  throw new SendError(have >= sats ? 'The amount plus the network fee is more than you have.' : 'That is more Bitcoin than you have.')
}

/** Builds and signs. The caller wipes `key` afterwards. */
export function buildSend(opts: { key: Uint8Array; from: string; to: string; sats: number; feeRate: number; utxos: Utxo[]; sweep?: boolean; maxFeeSats?: number }): BuiltSend {
  const to = parseBtcAddress(opts.to)
  if (!to) throw new SendError('That is not a valid Bitcoin address.')
  const pub = secp256k1.getPublicKey(opts.key, true)
  const own = btc.p2wpkh(pub, btc.NETWORK)
  if (own.address !== opts.from) throw new SendError('This fingerprint or face sign-in does not match the Bitcoin wallet. Nothing was sent.')
  const plan = planSend(opts.utxos, opts.sats, opts.feeRate, !!opts.sweep)
  // A mistake or a hostile fee-rate answer must not turn into a huge fee.
  const cap = opts.maxFeeSats ?? Math.max(20_000, Math.floor(plan.send * 0.2))
  if (plan.fee > cap) throw new SendError('The network fee is unusually high right now. Try again later or send a larger amount.')
  const tx = new btc.Transaction()
  for (const u of plan.picked) tx.addInput({ txid: u.txid, index: u.vout, witnessUtxo: { script: own.script, amount: BigInt(u.value) } })
  tx.addOutputAddress(to, BigInt(plan.send), btc.NETWORK)
  if (plan.change > 0) tx.addOutputAddress(own.address!, BigInt(plan.change), btc.NETWORK)
  tx.sign(opts.key)
  tx.finalize()
  return { hex: tx.hex, txid: tx.id, fee: plan.fee, sats: plan.send, change: plan.change, inputs: plan.picked.length, vbytes: tx.vsize }
}
