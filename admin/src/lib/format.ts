/** How the console shows values: dates, wallet addresses, amounts, statuses and JSON. */

export const STELLAR_ADDR = /^[GC][A-Z2-7]{55}$/
export const TX_HASH = /^[0-9a-f]{64}$/i

export const short = (s: string, n = 6) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s)

const TIME_KEY = /(^at$|_at$|^day$|deadline|expires|^next_at$)/
export const isTimeKey = (k: string) => TIME_KEY.test(k)

export function when(v: unknown) {
  if (!v) return '—'
  const d = new Date(String(v))
  if (Number.isNaN(d.getTime())) return String(v)
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function ago(v: unknown) {
  if (!v) return ''
  const s = Math.round((Date.now() - new Date(String(v)).getTime()) / 1000)
  if (Number.isNaN(s)) return ''
  const a = Math.abs(s)
  const t = a < 60 ? `${a}s` : a < 3600 ? `${Math.floor(a / 60)}m` : a < 86400 ? `${Math.floor(a / 3600)}h` : `${Math.floor(a / 86400)}d`
  return s >= 0 ? `${t} ago` : `in ${t}`
}

export const num = (v: unknown, max = 4) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: max }))

/** Column names as words: created_at → Created at. */
export const label = (k: string) => {
  const s = k.replace(/_/g, ' ').replace(/\busdc\b/i, 'USDC').replace(/\bngn\b/i, 'NGN').replace(/\bnin\b/i, 'NIN').replace(/\bid\b/i, 'ID').replace(/\btx\b/i, 'tx').replace(/\bxlm\b/i, 'XLM')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export type Tone = 'ok' | 'warn' | 'bad' | 'dim' | 'info'
/** A status word's colour: done is green, stuck or failed is red, in flight is amber. */
export function tone(status: string): Tone {
  const s = status.toLowerCase()
  if (/(fail|error|reject|dead|declin|revoked|expired|refund_due|unmatched|blocked)/.test(s)) return 'bad'
  if (/(deliver|success|paid|confirm|verified|forwarded|resolved|complete|active|true|approved|redeemed|claimed|finished|sent|refunded)/.test(s)) return 'ok'
  if (/(pending|processing|waiting|awaiting|open|forwarding|refunding|received|deposited|queued|review)/.test(s)) return 'warn'
  return 'dim'
}

export function explorer(network: string | null | undefined, kind: 'tx' | 'account', id: string) {
  const net = network === 'mainnet' || network === 'public' ? 'public' : 'testnet'
  return `https://stellar.expert/explorer/${net}/${kind === 'tx' ? 'tx' : id.startsWith('C') ? 'contract' : 'account'}/${id}`
}

export function toCsv(rows: Record<string, unknown>[], cols: string[]) {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n')
}

export function download(name: string, text: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export const TX_TYPE: Record<string, string> = { transfer: 'Transfer', deposit: 'Deposit', purchase: 'Naira purchase', cashout: 'Cash-out', bill: 'Bill', bridge_out: 'Cross-chain send', bridge_in: 'Cross-chain receive', cctp: 'USDC bridge (CCTP)', payment: 'Payment request', starknet: 'Starknet', onchain: 'Transfer', sui_rescue: 'Sui rescue', solana: 'Solana transfer', move: 'Network move', giveaway: 'Giveaway share' }
/** Filled from the server at sign-in, so a chain added there shows up here by itself. */
export const CHAINS: string[] = []
export const setChains = (ids: string[]) => CHAINS.splice(0, CHAINS.length, ...ids)
export const chainName = (c: string | null) => (!c ? 'unknown' : c === 'bank' ? 'Bank' : c === 'bill' ? 'Bill provider' : c[0]!.toUpperCase() + c.slice(1))
