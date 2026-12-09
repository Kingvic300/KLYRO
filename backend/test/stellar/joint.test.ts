import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { scValToNative } from '@stellar/stellar-sdk'
import { JOINT_DOMAIN, be32, jointChallenge } from '../../src/gateway/joint'
import { jointSignature } from '../../src/service/stellar/core'
import { VirtualPasskey } from '../virtual-passkey'

describe('one confirmation for every account of a wallet', () => {
  const a = new Uint8Array(32).fill(1)
  const b = be32(0xabcdefn)

  it('is sha256 of the domain and every hash, in order', () => {
    const want = createHash('sha256').update(JOINT_DOMAIN).update(a).update(b).digest()
    expect(Buffer.from(jointChallenge([a, b])).equals(want)).toBe(true)
    expect(Buffer.from(jointChallenge([b, a])).equals(want)).toBe(false)
  })

  it('covers 2 to 8 accounts of 32 bytes each', () => {
    expect(() => jointChallenge([a])).toThrow()
    expect(() => jointChallenge(Array(9).fill(a))).toThrow()
    expect(() => jointChallenge([a, new Uint8Array(31)])).toThrow()
    expect(jointChallenge(Array(8).fill(a))).toHaveLength(32)
  })

  it('encodes Signature::Joint with its fields in key order', () => {
    const k = new VirtualPasskey()
    const v = jointSignature(k.publicKey, new Uint8Array(37), new TextEncoder().encode('{}'), new Uint8Array(64), [a, b], 1)
    const [tag, body] = scValToNative(v) as [string, Record<string, unknown>]
    expect(tag).toBe('Joint')
    // Soroban struct maps are sorted by key.
    expect(Object.keys(body)).toEqual(['hashes', 'index', 'passkey'])
    expect(body.index).toBe(1)
    expect((body.hashes as Buffer[]).map((h) => Buffer.from(h).toString('hex'))).toEqual([Buffer.from(a).toString('hex'), Buffer.from(b).toString('hex')])
  })
})
