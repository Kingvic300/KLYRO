/**
 * Which network an address belongs to: from its shape and its built-in check digits, and, when several networks share the
 * shape, from where it already holds money. The ids are the ones the send screen uses for its networks.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { base58, bech32, bech32m, createBase58check } from '@scure/base'
import { isAddress } from 'viem'
import { cleanAddress } from './bytes'
import { evmFromInj } from './injective'
import { isStellarAddress } from './strkey'

export interface Identified {
  /** Every network this address can be on. One: it is certain. */
  chains: string[]
  /** What is wrong with it, when it is nearly an address: one mistyped character breaks the check digits. */
  typo?: string
}

const EVM = ['base', 'monad', 'ethereum', 'arbitrum', 'optimism', 'polygon', 'avalanche', 'bsc', 'unichain', 'linea', 'sonic', 'injective']
export const NETWORK_NAME: Record<string, string> = { stellar: 'Stellar', base: 'Base', monad: 'Monad', ethereum: 'Ethereum', arbitrum: 'Arbitrum', optimism: 'Optimism', polygon: 'Polygon', avalanche: 'Avalanche', unichain: 'Unichain', linea: 'Linea', sonic: 'Sonic', injective: 'Injective', bsc: 'BNB Chain', btc: 'Bitcoin', tron: 'Tron', ton: 'TON', aptos: 'Aptos', sol: 'Solana', sui: 'Sui', starknet: 'Starknet', gno: 'Gno.land' }

const b58check = createBase58check(sha256)
const passes = (f: () => unknown) => {
  try {
    return !!f()
  } catch {
    return false
  }
}
const one = (chain: string, ok: boolean): Identified => (ok ? { chains: [chain] } : { chains: [], typo: `This looks like a ${NETWORK_NAME[chain]} address with a mistake in it. Copy it again.` })

/** Bitcoin's own address, with its check digits. Test network addresses are not accepted. */
const isBtc = (s: string) => (/^bc1/i.test(s) ? passes(() => bech32.decodeUnsafe(s) ?? bech32m.decodeUnsafe(s)) : passes(() => [0, 5].includes(b58check.decode(s)[0]!)))
/** CRC16 (XMODEM), which ends a TON address. */
function isTon(s: string) {
  const b = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
  let crc = 0
  for (const x of b.subarray(0, 34)) {
    crc ^= x << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return b.length === 36 && crc === ((b[34]! << 8) | b[35]!)
}

/** What `text` is. Null when it is not shaped like any address: a name, a phone number, a link. */
export function identify(text: string): Identified | null {
  const s = cleanAddress(text)
  if (/^[GC][A-Z2-7]{55}$|^M[A-Z2-7]{68}$/.test(s)) return one('stellar', isStellarAddress(s))
  if (/^0x[0-9a-f]{40}$/i.test(s)) return isAddress(s) ? { chains: EVM } : { chains: [], typo: 'This looks like an 0x address with a mistake in it: its capital letters do not match. Copy it again.' }
  // Written in full, a Starknet address is below 2^251 and starts 00 to 07. Sui and Aptos use every value.
  if (/^0x[0-9a-f]{64}$/i.test(s)) return { chains: ['sui', 'aptos', ...(/^0x0[0-7]/i.test(s) ? ['starknet'] : [])] }
  // Starknet and Aptos both drop leading zeros. Sui does not.
  if (/^0x[0-9a-f]{50,63}$/i.test(s)) return { chains: ['starknet', 'aptos'] }
  if (/^bc1[0-9a-z]{8,87}$/i.test(s)) return one('btc', isBtc(s))
  if (/^inj1[0-9a-z]{30,50}$/i.test(s)) return one('injective', !!evmFromInj(s))
  if (/^g1[0-9a-z]{38}$/.test(s)) return one('gno', passes(() => bech32.decodeUnsafe(s)))
  if (/^(UQ|EQ)[\w-]{46}$/.test(s)) return one('ton', passes(() => isTon(s)))
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s)) return one('tron', passes(() => b58check.decode(s)[0] === 0x41))
  if (/^[1-9A-HJ-NP-Za-km-z]{25,44}$/.test(s)) {
    if (/^[13]/.test(s) && s.length <= 35 && isBtc(s)) return { chains: ['btc'] }
    if (passes(() => base58.decode(s).length === 32)) return { chains: ['sol'] }
    // A long one that is not 32 bytes lost or gained a character. A shorter one may be anything.
    if (s.length >= 40) return one('sol', false)
    if (/^[13]/.test(s) && s.length >= 33 && s.length <= 35) return one('btc', false)
  }
  return null
}

/** market.balances, handed in so this file needs nothing from the API. */
type Balances = (chain: 'evm' | 'sui' | 'aptos' | 'starknet', address: string) => Promise<{ holdings: { amount: number; network?: string }[]; unavailable: string[] }>

/** The networks where this address already holds money, of the ones it can be on. `sure`: every one of them answered. */
export async function usedOn(address: string, chains: string[], balances: Balances): Promise<{ used: string[]; sure: boolean }> {
  const s = cleanAddress(address)
  if (chains.includes('base')) {
    const r = await balances('evm', s).catch(() => null)
    const ids: Record<string, string> = { bnb: 'bsc' }
    const has = new Set((r?.holdings ?? []).filter((h) => h.amount > 0 && h.network).map((h) => ids[h.network!] ?? h.network!))
    return { used: chains.filter((c) => has.has(c)), sure: !!r && !r.unavailable.length }
  }
  const got = await Promise.all(chains.map((c) => balances(c as 'sui' | 'aptos' | 'starknet', s).then((r) => r.holdings.some((h) => h.amount > 0), () => null)))
  return { used: chains.filter((_, i) => got[i]), sure: !got.includes(null) }
}
