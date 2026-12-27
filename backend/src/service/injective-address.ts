/** Injective addresses: `inj1…` and `0x…` are two spellings of the same account. Inside Klyro it is always the 0x form. */
import { bech32 } from '@scure/base'
import { getAddress, hexToBytes, isAddress, type Address } from 'viem'
import { bad } from '../exception/errors'
import { INJECTIVE_USDC } from '../gateway/lifi'

/** The 0x form of what someone typed. Refuses a mistyped address, and ones that would lose the money. */
export function injectiveAddress(text: string): Address {
  const s = text.trim()
  let hex: string | null = null
  if (/^inj1/i.test(s)) {
    const d = bech32.decodeUnsafe(s, 90)
    const b = d?.prefix === 'inj' ? bech32.fromWordsUnsafe(d.words) : null
    if (b?.length === 20) hex = `0x${Buffer.from(b).toString('hex')}`
  } else if (isAddress(s, { strict: s !== s.toLowerCase() })) hex = s
  if (!hex) throw bad('That is not an Injective address. It starts with inj1, or is 0x and 40 characters. Check it for a typing mistake.', 'bad_address')
  if (/^0x0{38}/i.test(hex) || hex.toLowerCase() === INJECTIVE_USDC.toLowerCase()) throw bad('That address cannot receive money.', 'bad_address')
  return getAddress(hex)
}

export const injOf = (a: Address) => bech32.encode('inj', bech32.toWords(hexToBytes(a)))
