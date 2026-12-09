/** Address checks for the watch-only networks: real addresses pass, a one-character typo fails its checksum. */
import { describe, expect, it } from 'vitest'
import { EXTRA_FORMATS, base58check } from '../../src/gateway/chains'

const typo = (a: string) => a.slice(0, -1) + (a.at(-1) === 'q' ? 'p' : a.at(-1) === '2' ? '3' : a.at(-1) === 'a' ? 'b' : 'a')

describe('watch-only address checks', () => {
  it('Bitcoin: legacy, P2SH, segwit v0 (Bech32) and taproot (Bech32m)', () => {
    for (const a of ['1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297']) {
      expect(EXTRA_FORMATS.bitcoin(a), a).toBe(true)
      expect(EXTRA_FORMATS.bitcoin(typo(a)), typo(a)).toBe(false)
    }
    expect(EXTRA_FORMATS.bitcoin('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe(false) // testnet
    expect(EXTRA_FORMATS.bitcoin('0x1111111111111111111111111111111111111111')).toBe(false)
  })
  it('Tron: Base58Check with version 0x41', () => {
    expect(EXTRA_FORMATS.tron('TNaRAoLUyYEV2uF7GUrzSjRQTU8v5ZJ5VR')).toBe(true)
    expect(EXTRA_FORMATS.tron(typo('TNaRAoLUyYEV2uF7GUrzSjRQTU8v5ZJ5VR'))).toBe(false)
    expect(base58check('TNaRAoLUyYEV2uF7GUrzSjRQTU8v5ZJ5VR')!.subarray(1).toString('hex')).toBe('8a4a39b0e62a091608e9631ffd19427d2d338dbd')
    expect(EXTRA_FORMATS.tron('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toBe(false)
  })
  it('EVM networks and Aptos', () => {
    expect(EXTRA_FORMATS.arbitrum('0xaf88d065e77c8cC2239327C5EDb3A432268e5831')).toBe(true)
    expect(EXTRA_FORMATS.bnb('0x123')).toBe(false)
    expect(EXTRA_FORMATS.aptos('0x1')).toBe(true)
  })
})
