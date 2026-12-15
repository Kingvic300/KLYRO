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
