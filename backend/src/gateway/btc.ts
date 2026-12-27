import { bech32 } from '@scure/base'
import type { Ctx } from '../configuration/context'

/** A native-SegWit (P2WPKH) mainnet address: `bc1q` + a 20-byte key hash, with a valid checksum. */
export function validBtcAddress(a: string): boolean {
  if (!/^bc1q[02-9ac-hj-np-z]{38}$/.test(a)) return false
  try {
    const d = bech32.decode(a as `${string}1${string}`)
    return d.prefix === 'bc' && d.words[0] === 0 && bech32.fromWords(d.words.slice(1)).length === 20
  } catch {
    return false
  }
}

/** Bitcoin runs on mainnet only, behind its own switch. Null when on, else why not. */
export function btcOff(ctx: Ctx): string | null {
  if (!ctx.cfg.BTC_WALLETS_ENABLED) return 'Bitcoin is not switched on yet.'
  if (ctx.cfg.STELLAR_NETWORK !== 'mainnet') return 'Bitcoin runs on mainnet only.'
  return null
}

/** Klyro's fee on a send, for the phone to add as an output; null when no (valid) address is set. */
export function btcSendFee(ctx: Ctx): { address: string; bps: number; minSats: number } | null {
  const address = ctx.cfg.BTC_FEE_ADDRESS
  if (!address) return null
  if (!validBtcAddress(address)) {
    ctx.log.error('BTC_FEE_ADDRESS is not a bc1q… address: no fee is taken on Bitcoin sends')
    return null
  }
  return { address, bps: ctx.cfg.BTC_FEE_BPS, minSats: ctx.cfg.BTC_FEE_MIN_SATS }
}

async function esplora<T>(ctx: Ctx, path: string): Promise<T> {
  const r = await fetch(`${ctx.cfg.BTC_API_URL.replace(/\/$/, '')}${path}`, { signal: AbortSignal.timeout(10_000) })
  if (!r.ok) throw new Error(`Bitcoin API ${r.status}`)
  return (await r.json()) as T
}

/** Satoshis at an address: confirmed, and waiting in the mempool. */
export async function btcBalance(ctx: Ctx, address: string) {
  const r = await esplora<{ chain_stats: { funded_txo_sum: number; spent_txo_sum: number }; mempool_stats: { funded_txo_sum: number; spent_txo_sum: number } }>(ctx, `/address/${address}`)
  const confirmed = r.chain_stats.funded_txo_sum - r.chain_stats.spent_txo_sum
  const pending = r.mempool_stats.funded_txo_sum - r.mempool_stats.spent_txo_sum
  return { sats: confirmed, pendingSats: pending }
}

/** Did this transaction confirm and pay the address? One confirmation: an unconfirmed payment is not delivered yet. */
export async function btcArrived(ctx: Ctx, txid: string, address: string): Promise<boolean> {
  if (!/^[0-9a-fA-F]{64}$/.test(txid)) return false
  const t = await esplora<{ status: { confirmed: boolean }; vout: { scriptpubkey_address?: string; value: number }[] }>(ctx, `/tx/${txid}`)
  return t.status.confirmed && t.vout.some((o) => o.scriptpubkey_address === address && o.value > 0)
}

export interface BtcUtxo { txid: string; vout: number; value: number; confirmed: boolean }

/** Spendable outputs at an address. Only confirmed ones are spent by the app; unconfirmed are listed so it can say so. */
export async function btcUtxos(ctx: Ctx, address: string): Promise<BtcUtxo[]> {
  const r = await esplora<{ txid: string; vout: number; value: number; status: { confirmed: boolean } }[]>(ctx, `/address/${address}/utxo`)
  return r.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value, confirmed: u.status.confirmed }))
}

/** Fee rates in sat/vB: next block, about 30 minutes, about an hour, and the lowest the network relays. */
export async function btcFees(ctx: Ctx) {
  const r = await esplora<{ fastestFee: number; halfHourFee: number; hourFee: number; minimumFee: number }>(ctx, '/v1/fees/recommended')
  return { fast: r.fastestFee, normal: r.halfHourFee, slow: r.hourFee, min: r.minimumFee }
}

/** Sends a transaction the phone already signed. Klyro never sees a key: it only passes the bytes on. */
export async function btcBroadcast(ctx: Ctx, hex: string): Promise<string> {
  const r = await fetch(`${ctx.cfg.BTC_API_URL.replace(/\/$/, '')}/tx`, { method: 'POST', body: hex, headers: { 'content-type': 'text/plain' }, signal: AbortSignal.timeout(15_000) })
  const t = (await r.text()).trim()
  if (!r.ok) throw new Error(t.slice(0, 200) || `Bitcoin API ${r.status}`)
  if (!/^[0-9a-f]{64}$/i.test(t)) throw new Error('The network did not return a transaction id.')
  return t
}

/** The output the first input of a raw transaction spends, or null when the bytes are not a transaction. */
export function btcFirstInput(hex: string): { txid: string; vout: number } | null {
  try {
    const b = Buffer.from(hex, 'hex')
    let i = 4
    if (b[i] === 0 && b[i + 1] === 1) i += 2 // SegWit marker and flag
    const n = b[i++]
    if (!n || n >= 0xfd || i + 36 > b.length) return null
    const txid = Buffer.from(b.subarray(i, i + 32)).reverse().toString('hex')
    return { txid, vout: b.readUInt32LE(i + 32) }
  } catch {
    return null
  }
}

/** Does the first input spend an output paid to `address`? */
export async function btcSpendsFrom(ctx: Ctx, hex: string, address: string): Promise<boolean> {
  const f = btcFirstInput(hex)
  if (!f) return false
  const t = await esplora<{ vout: { scriptpubkey_address?: string }[] }>(ctx, `/tx/${f.txid}`)
  return t.vout[f.vout]?.scriptpubkey_address === address
}
