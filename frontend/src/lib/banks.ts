import { BANK_LOGOS } from './bankLogos'
/** The nine banks most people cash out to, matched by name against the live list (codes change, names do not). */
export const POPULAR: { key: string; label: string; match: RegExp }[] = [
  { key: 'opay', label: 'OPay', match: /opay|paycom/i },
  { key: 'palmpay', label: 'PalmPay', match: /palmpay/i },
  { key: 'kuda', label: 'Kuda', match: /kuda/i },
  { key: 'moniepoint', label: 'Moniepoint', match: /moniepoint/i },
  { key: 'access', label: 'Access', match: /^access bank(?!.*diamond)/i },
  { key: 'gtbank', label: 'GTBank', match: /guaranty trust|gtbank|\bgtb\b/i },
  { key: 'zenith', label: 'Zenith', match: /^zenith/i },
  { key: 'first', label: 'First Bank', match: /^first bank/i },
  { key: 'uba', label: 'UBA', match: /united bank for africa|^uba\b/i },
]

/** A bank's logo, bundled in /public/banks (96px webp, from nigerianbanks.xyz, 2026-12-15) so no third party sees who loads it. */
export const bankLogo = (key: string) => `/banks/${key}.webp`

export interface Bank {
  code: string
  name: string
}

/** The popular banks that are on this list, in the fixed order above. A bank the list lacks is left out, never guessed. */
export function popularBanks(banks: Bank[]): { key: string; label: string; bank: Bank }[] {
  return POPULAR.flatMap((p) => {
    const bank = banks.find((b) => p.match.test(b.name))
    return bank ? [{ key: p.key, label: p.label, bank }] : []
  })
}

const RECENT = 'klyro.recentBanks'
/** Bank codes cashed out to on this device, newest first. Codes only: no account numbers or names are kept. */
export function recentBankCodes(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 3) : []
  } catch {
    return []
  }
}
export function rememberBank(code: string) {
  try {
    localStorage.setItem(RECENT, JSON.stringify([code, ...recentBankCodes().filter((c) => c !== code)].slice(0, 3)))
  } catch {
    /* storage full or blocked: recents are a convenience */
  }
}

const clean = (n: string) =>
  n
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/\b(bank|plc|limited|ltd|microfinance|mfb|nigeria|ng|of|the|and|psb)\b/g, '')
    .replace(/[^a-z0-9]/g, '')

/** The logo for a bank by its name, or undefined when none is bundled. */
export function bankImage(name: string): string | undefined {
  const slug = BANK_LOGOS[clean(name)]
  return slug ? `/banks/${slug}.webp` : undefined
}
