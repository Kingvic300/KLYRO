/** The recovery code's own maths (frontend/src/lib/recoveryKey.ts): typing mistakes, the key it makes, and the encrypted copy. */
import { describe, expect, it } from 'vitest'
import { hashMessage, recoverAddress, type Hex } from 'viem'
import { Ed25519PublicKey } from '@mysten/sui/keypairs/ed25519'
import { blake2b } from '@noble/hashes/blake2.js'
import { evmOwnerOf, joinHalves, newCode, readCode, readHalf, seal, signSuiWithCode, signWithCode, splitCode, suiOwnerOf, unseal, vaultId } from '../../../frontend/src/lib/recoveryKey'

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
  it('comes back only from both halves, and a half is never taken for a code', () => {
    for (let i = 0; i < 100; i++) {
      const s = readCode(newCode())!
      const { mine, klyro } = splitCode(s)
      expect(readCode(mine)).toBeNull()
      expect(readHalf(newCode())).toBeNull()
      expect(joinHalves(readHalf(mine.toLowerCase())!, klyro)).toEqual(s)
      expect(joinHalves(readHalf(splitCode(s).mine)!, klyro)).not.toEqual(s)
    }
  })
  it('signs on Sui as the address it names', async () => {
    const s = readCode(newCode())!
    const bytes = new TextEncoder().encode('a transaction')
    const sig = Buffer.from(signSuiWithCode(s, blake2b(Uint8Array.from([0, 0, 0, ...bytes]), { dkLen: 32 })), 'base64')
    const key = new Ed25519PublicKey(new Uint8Array(sig.subarray(65)))
    expect(key.toSuiAddress()).toBe(suiOwnerOf(s))
    expect(await key.verifyTransaction(bytes, sig.toString('base64'))).toBe(true)
  })
  it('never changes what a saved code opens', () => {
    const s = Uint8Array.from({ length: 16 }, (_, i) => i)
    expect(suiOwnerOf(s)).toBe('0x611d3192d323f4acbaefb33742f9ddae07a5e4a3739a358b69b69014e6ae8e8c')
    expect([vaultId(s), evmOwnerOf(s)]).toMatchInlineSnapshot(`
      [
        "27e8aecdcebca4fb07774d48cb621dca091388b53a57de0a1f05a8431047be0e",
        "0xe3c4fbd24d3566c8c1ad0f29ba324577f6c61588",
      ]
    `)
  })
})
