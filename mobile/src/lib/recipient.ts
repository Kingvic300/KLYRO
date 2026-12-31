/** Reading what someone typed, pasted or scanned as "who to pay". No network here: names and numbers are looked up by the screen. */
import { cleanAddress } from '@klyro/web/bytes'
import { isStellarAddress, strkey, strkeyDecode } from '@klyro/web/strkey'
import type { Asset } from './types'

export type Recipient =
  | { kind: 'address'; to: string; asset?: Asset; amount?: string }
  | { kind: 'name'; name: string }
  | { kind: 'phone'; phone: string }
  | { kind: 'request'; id: string }
  | { kind: 'bank'; accountNumber: string }
  /** A computer's sign-in code. */
  | { kind: 'handoff'; id: string }
  /** Another network: the web app sends there. */
  | { kind: 'elsewhere'; address: string }
  | { kind: 'problem'; why: string }

const OUR_HOSTS = ['klyro.usestakesync.xyz', 'www.klyro.usestakesync.xyz']
const problem = (why: string): Recipient => ({ kind: 'problem', why })

/** An exchange's address and its numeric memo as one address that carries both. */
export function withMemoId(g: string, id: string) {
  if (!/^\d{1,20}$/.test(id) || BigInt(id) >= 1n << 64n) throw new Error('not a 64-bit id')
  const n = BigInt(id)
  return strkey(12 << 3, new Uint8Array([...strkeyDecode(g).slice(1), ...Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(56 - 8 * i)) & 0xffn))]))
}

function link(s: string): Recipient | null {
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
  } catch {
    return null
  }
  if (!OUR_HOSTS.includes(u.hostname.toLowerCase())) return /^https?:\/\//i.test(s) ? problem('That is not a Klyro link.') : null
  const handoff = u.searchParams.get('handoff')
  if (handoff) return { kind: 'handoff', id: handoff }
  const m = /^\/pay\/(@?)([A-Za-z0-9_-]{3,40})\/?$/.exec(u.pathname)
  if (!m) return problem('This Klyro link does not open in the app yet. Open it in your browser.')
  // A request's id is 12 characters, so a 12-character name carries an @.
  return m[1] || (m[2]!.length !== 12 && /^[a-z0-9_]{3,20}$/i.test(m[2]!)) ? { kind: 'name', name: m[2]!.toLowerCase() } : { kind: 'request', id: m[2]! }
}

function stellarUri(s: string): Recipient {
  const p = new URLSearchParams(s.slice(s.indexOf('?') + 1))
  const to = p.get('destination') ?? ''
  if (!isStellarAddress(to)) return problem('That code has no address Klyro can pay.')
  const code = (p.get('asset_code') ?? 'XLM').toUpperCase()
  if (code !== 'XLM' && code !== 'USDC') return problem(`This app pays in USDC or XLM, not ${code}.`)
  if (code === 'USDC' && p.get('asset_issuer') && p.get('asset_issuer') !== 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN') return problem('That code asks for a different coin that is also called USDC.')
  const amount = p.get('amount') ?? undefined
  const memo = p.get('memo')
  if (!memo) return { kind: 'address', to, asset: code, amount }
  // Only a number can go with a Klyro payment.
  if ((p.get('memo_type') ?? 'MEMO_TEXT').toUpperCase() !== 'MEMO_ID' || !to.startsWith('G') || !/^\d{1,20}$/.test(memo)) return problem('This payment needs a text memo, which Klyro can’t send. Ask them for a number memo or an M address.')
  try {
    return { kind: 'address', to: withMemoId(to, memo), asset: code, amount }
  } catch {
    return problem('The memo in that code is not valid.')
  }
}

const PHONE = /^(?:\+?234|0)[789][01]\d{8}$/
const ELSEWHERE = [/^0x[0-9a-fA-F]{1,64}$/, /^(bc1|BC1)[a-zA-Z0-9]{8,87}$/, /^T[1-9A-HJ-NP-Za-km-z]{33}$/, /^inj1[0-9a-z]{38}$/, /^g1[0-9a-z]{38}$/, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/]

export function readRecipient(raw: string): Recipient {
  const s = raw.trim()
  if (!s) return problem('Enter who you are paying.')
  if (/^web\+stellar:pay\?/i.test(s)) return stellarUri(s)
  if (/^web\+stellar:|^stellar:/i.test(s)) return problem('Klyro can’t read that kind of code.')
  if (/[/]/.test(s)) return link(s) ?? problem('That is not something Klyro can pay.')
  const a = cleanAddress(s)
  if (isStellarAddress(a)) return { kind: 'address', to: a }
  if (/^[GCM][A-Z2-7]{50,70}$/.test(a)) return problem('That address has a typing mistake. Copy it again.')
  const digits = s.replace(/[\s()-]/g, '')
  if (PHONE.test(digits)) return { kind: 'phone', phone: digits }
  if (/^\d{10}$/.test(digits)) return { kind: 'bank', accountNumber: digits }
  if (/^@?[a-z0-9_]{3,20}(@klyro)?$/i.test(s) && !/^0x/i.test(s)) return { kind: 'name', name: s.toLowerCase().replace(/^@/, '').replace(/@klyro$/, '') }
  if (ELSEWHERE.some((r) => r.test(a))) return { kind: 'elsewhere', address: a }
  return problem('Klyro can’t find that. Try a Klyro ID, a phone number or an address.')
}
