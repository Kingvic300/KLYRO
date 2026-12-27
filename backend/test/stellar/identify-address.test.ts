/** Which network a pasted address belongs to (frontend/src/lib/identify.ts): real addresses, near misses and shared shapes. */
import { describe, expect, it, vi } from 'vitest'
import { identify, usedOn } from '../../../frontend/src/lib/identify'

const on = (s: string) => identify(s)?.chains
const SUI = `0x${'c'.repeat(64)}`

describe('which network an address is on', () => {
  it('knows the ones only one network uses', () => {
    expect(on('GCPX2AGLVOZE3LLQMK2INQRB3TOFBXNY6F75MYGCWUPCNLESQOJ6WPPV')).toEqual(['stellar'])
    expect(on('CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q')).toEqual(['stellar'])
    expect(on('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toEqual(['btc'])
    expect(on('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')).toEqual(['btc'])
    expect(on('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toEqual(['btc'])
    expect(on('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toEqual(['btc'])
    expect(on('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toEqual(['sol'])
    expect(on('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')).toEqual(['tron'])
    expect(on('EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs')).toEqual(['ton'])
  })
  it('offers every network that shares the shape, Aptos beside Sui included', () => {
    expect(on('0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045')).toContain('base')
    expect(on('0xd8da6bf26964af9d7eed9e03e53415d37aa96045')).toContain('injective')
    expect(on(SUI)).toEqual(['sui', 'aptos'])
    expect(on(`0x04${'c'.repeat(62)}`)).toEqual(['sui', 'aptos', 'starknet'])
    expect(on(`0x4${'c'.repeat(62)}`)).toEqual(['starknet', 'aptos'])
  })
  it('catches one wrong character', () => {
    for (const s of ['GCPX2AGLVOZE3LLQMK2INQRB3TOFBXNY6F75MYGCWUPCNLESQOJ6WPPA', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdp', '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96046', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb', 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDt']) {
      expect(identify(s), s).toMatchObject({ chains: [], typo: expect.stringMatching(/mistake/) })
    }
  })
  it('leaves names, phone numbers and links alone', () => {
    for (const s of ['victor', '@victor', 'victor@klyro', '08031234567', '0123456789', 'https://klyro.usestakesync.xyz/pay/victor', '']) expect(identify(s)).toBeNull()
  })
  it('reads past the spaces and quotes a paste brings', () => {
    expect(on(' “bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq”. ')).toEqual(['btc'])
  })
  it('says where it holds money, and whether every network answered', async () => {
    const b = vi.fn<Parameters<typeof usedOn>[2]>()
    b.mockImplementation(async (c) => ({ holdings: c === 'aptos' ? [{ amount: 2 }] : [], unavailable: [] }))
    expect(await usedOn(SUI, ['sui', 'aptos'], b)).toEqual({ used: ['aptos'], sure: true })
    b.mockImplementation(async (c) => { if (c === 'sui') throw new Error('down'); return { holdings: [{ amount: 2 }], unavailable: [] } })
    expect((await usedOn(SUI, ['sui', 'aptos'], b)).sure).toBe(false)
    b.mockImplementation(async () => ({ holdings: [{ amount: 1, network: 'bnb' }], unavailable: [] }))
    expect(await usedOn('0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', ['base', 'bsc'], b)).toEqual({ used: ['bsc'], sure: true })
  })
})
