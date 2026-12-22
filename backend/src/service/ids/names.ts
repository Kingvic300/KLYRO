/**
 * The rules for a Klyro ID's name (victor@klyro): what can be typed, what nobody may take, and which names are
 * premium and at what price. Pure: no database. The app never decides any of this itself; it asks the server.
 */
import type { Config } from '../../configuration/config'

export const SUFFIX = '@klyro'
export const fullId = (name: string) => `${name}${SUFFIX}`

export type Named = { ok: true; name: string } | { ok: false; reason: string }

/** Reads "@Tolu", "tolu@klyro" or "tolu" as the name tolu, or says why it can't be a name at all. For looking one up. */
export function parseName(input: string): Named {
  const name = input.trim().toLowerCase().replace(/^@/, '').replace(/@klyro$/, '')
  if (name.length < 3 || name.length > 20) return { ok: false, reason: 'An ID is 3 to 20 characters.' }
  if (!/^[a-z0-9_]+$/.test(name)) return { ok: false, reason: 'Use only letters, digits and _.' }
  if (/^_|_$|__/.test(name)) return { ok: false, reason: 'An underscore cannot start or end an ID, or appear twice in a row.' }
  return { ok: true, name }
}

/** Names that would let someone pose as Klyro, a role or a network. Never sold. */
const RESERVED = [
  'admin', 'administrator', 'support', 'help', 'helpdesk', 'customercare', 'customerservice', 'staff', 'team', 'official', 'security', 'billing',
  'pay', 'payments', 'wallet', 'root', 'system', 'mod', 'moderator', 'stellar', 'usdc', 'xlm', 'naira', 'bank', 'cbn', 'efcc', 'linq', 'paymaster', 'treasury',
  'refund', 'refunds', 'verify', 'verified', 'kyc', 'null', 'undefined', 'you', 'everyone', 'stakesync', 'passkey', 'recovery', 'guardian',
  'bitcoin', 'ethereum', 'solana', 'monad', 'arbitrum', 'polygon', 'starknet', 'circle', 'coinbase', 'binance', 'noreply', 'postmaster', 'webmaster',
]
/** Words that are refused anywhere in a name, and short ones refused only as the whole name (they sit inside ordinary words). */
const OFFENSIVE_IN = ['fuck', 'nigger', 'nigga', 'faggot', 'whore', 'bitch', 'asshole', 'motherfuck', 'pussy', 'porn', 'pedophile', 'hitler', 'kanker', 'olosho', 'ashawo']
const OFFENSIVE_WHOLE = ['shit', 'cunt', 'slut', 'rape', 'rapist', 'nazi', 'cock', 'dick', 'penis', 'vagina', 'fag', 'retard', 'mumu', 'olodo', 'scam', 'scammer', 'thief']

/** How a name reads at a glance: digits used as letters, no underscores. */
const read = (s: string) => s.replace(/_/g, '').replace(/[013457]/g, (d) => ({ '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't' })[d]!)
const either = (s: string) => [read(s), read(s.replace(/1/g, 'i'))]
const RESERVED_READ = new Set(RESERVED.flatMap(either))

/** The same as translate(name, '01_', 'ol') in SQL: two names with the same look may not belong to different people. */
export const look = (name: string) => name.replace(/_/g, '').replace(/0/g, 'o').replace(/1/g, 'l')

/** A name a person may take: well formed, not posing as Klyro, not offensive. */
export function normalizeUsername(input: string): Named {
  const n = parseName(input)
  if (!n.ok) return n
  const reads = either(n.name)
  if (reads.some((r) => RESERVED_READ.has(r) || r.includes('klyro'))) return { ok: false, reason: 'That ID is reserved.' }
  if (reads.some((r) => OFFENSIVE_WHOLE.includes(r) || OFFENSIVE_IN.some((w) => r.includes(w)))) return { ok: false, reason: 'Pick another ID. That one is not allowed.' }
  return n
}

/** Listed words sold as premium. The migration that introduced tiers (083) holds the same list. */
export const PREMIUM_WORDS = [
  'vault', 'money', 'crypto', 'queen', 'prince', 'princess', 'chief', 'boss', 'legend', 'alpha', 'omega', 'diamond', 'gold', 'golden', 'silver', 'cash',
  'dollar', 'dollars', 'market', 'store', 'shop', 'trade', 'trader', 'invest', 'finance', 'capital', 'fund', 'funds', 'exchange', 'africa', 'nigeria',
  'lagos', 'abuja', 'music', 'fashion', 'food', 'travel', 'hotel', 'games', 'sports', 'football', 'studio', 'agency', 'global', 'world', 'token', 'coin',
  'bitcoiner', 'whale', 'rich', 'wealth', 'lucky', 'star', 'royal', 'empire', 'kingdom', 'titan', 'phoenix', 'dragon', 'tiger', 'lion', 'eagle',
]
const WORDS = new Set(PREMIUM_WORDS)

export type Tier = 'standard' | 'premium'
/** Premium: three or four characters, or a listed word. Everything else is standard, and free. */
export function tierOf(name: string): Tier {
  return name.length <= 4 || WORDS.has(name) ? 'premium' : 'standard'
}

type Prices = Pick<Config, 'ID_PRICE_3_USDC' | 'ID_PRICE_4_USDC' | 'ID_PRICE_WORD_USDC'>
/** What a premium name costs for a year, in USDC. Null for a standard one: it is free. */
export function yearlyPrice(cfg: Prices, name: string): string | null {
  if (tierOf(name) === 'standard') return null
  return name.length === 3 ? cfg.ID_PRICE_3_USDC : name.length === 4 ? cfg.ID_PRICE_4_USDC : cfg.ID_PRICE_WORD_USDC
}
