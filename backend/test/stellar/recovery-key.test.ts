/** The recovery code's own maths (frontend/src/lib/recoveryKey.ts): typing mistakes, the key it makes, and the encrypted copy. */
import { describe, expect, it } from 'vitest'
import { hashMessage, recoverAddress, type Hex } from 'viem'
import { evmOwnerOf, newCode, readCode, seal, signWithCode, unseal, vaultId } from '../../../frontend/src/lib/recoveryKey'

const vault = { v: 1 as const, wallet: 'C1', evm: null, btc: 'ab'.repeat(32), gno: null }

describe('the recovery code', () => {
  it('reads back what it showed, however it is typed', () => {
    for (let i = 0; i < 200; i++) {
      const code = newCode()
      expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/)
      const s = readCode(code)!
      expect(s.length).toBe(16)
      expect(readCode(` ${code.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l')} `)).toEqual(s)
    }
  })
  it('notices any single wrong letter and any two swapped', () => {
    const t = newCode().replace(/-/g, '')
    for (let i = 0; i < 32; i++) {
      expect(readCode(t.slice(0, i) + (t[i] === '7' ? '8' : '7') + t.slice(i + 1))).toBeNull()
      if (i < 31 && t[i] !== t[i + 1]) expect(readCode(t.slice(0, i) + t[i + 1] + t[i] + t.slice(i + 2))).toBeNull()
    }
    expect(readCode(t.slice(1))).toBeNull()
    expect(readCode('')).toBeNull()
  })
  it('signs as the address it names, as Ethereum reads it', async () => {
    for (let i = 0; i < 20; i++) {
      const s = readCode(newCode())!
      const hash = hashMessage(`op ${i}`)
      expect((await recoverAddress({ hash, signature: signWithCode(s, Buffer.from(hash.slice(2), 'hex')) as Hex })).toLowerCase()).toBe(evmOwnerOf(s))
    }
  })
  it('opens its own copy, and no other code does', async () => {
    const s = readCode(newCode())!
    const box = await seal(s, vault)
    expect(await unseal(s, box)).toEqual(vault)
    await expect(unseal(readCode(newCode())!, box)).rejects.toThrow(/could not be opened/)
    await expect(unseal(s, `${box.slice(0, 30)}${box[30] === 'A' ? 'B' : 'A'}${box.slice(31)}`)).rejects.toThrow(/could not be opened/)
  })
  it('never changes what a saved code opens', () => {
    const s = Uint8Array.from({ length: 16 }, (_, i) => i)
    expect([vaultId(s), evmOwnerOf(s)]).toMatchInlineSnapshot(`
      [
        "27e8aecdcebca4fb07774d48cb621dca091388b53a57de0a1f05a8431047be0e",
        "0xe3c4fbd24d3566c8c1ad0f29ba324577f6c61588",
      ]
    `)
  })
})
