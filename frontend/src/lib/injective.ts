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

/** The `inj1…` form of a 0x address: what most Injective wallets and exchanges ask for. */
export const injFromEvm = (address: string) => bech32.encode('inj', bech32.toWords(Uint8Array.from(address.slice(2).match(/../g)!, (h) => parseInt(h, 16))))

/** About what `inj` becomes as USDC in Klyro, after every fee. */
export function injGives(inj: number, d: { gasKeptInj: string; usdcPerInj: string | null; fees: { bps: number; flatUsdc: number } }) {
  const gross = Math.max(0, inj - Number(d.gasKeptInj)) * Number(d.usdcPerInj ?? 0)
  return gross - (gross * d.fees.bps) / 10_000 - d.fees.flatUsdc
}

/** The 0x form of an Injective address in either spelling, or null when it is not one. */
export const injectiveAddress = (text: string) => evmFromInj(text) ?? (/^0x[0-9a-fA-F]{40}$/.test(text.trim()) ? text.trim() : null)
