/** Injective addresses: `inj1…` and `0x…` are two spellings of the same account. */
import { bech32 } from '@scure/base'

/** The 0x form of an `inj1…` account address, or null when it is not one (a typing mistake fails its checksum; a contract's is longer). */
export function evmFromInj(text: string): string | null {
  const s = text.trim()
  if (!/^inj1/i.test(s)) return null
  const d = bech32.decodeUnsafe(s, 90)
  if (!d || d.prefix !== 'inj') return null
  const bytes = bech32.fromWordsUnsafe(d.words)
  return bytes?.length === 20 ? `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}` : null
}

/** The 0x form of an Injective address in either spelling, or null when it is not one. */
export const injectiveAddress = (text: string) => evmFromInj(text) ?? (/^0x[0-9a-fA-F]{40}$/.test(text.trim()) ? text.trim() : null)
