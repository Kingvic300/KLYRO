/** Contact addresses are checked against the contact's chain (offline). */
import { describe, expect, it } from 'vitest'
import { validOn } from '../../src/modules/contacts/contacts.service'

const sol = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
const evm = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const g = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const m = 'MBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLEAAAAAAA7JF4SSOBG'
const sui = '0x' + 'ab'.repeat(32)

describe('contact chains', () => {
  it('accepts each chain’s own address format', () => {
    expect(validOn('solana', sol)).toBe(true)
    expect(validOn('stellar', g)).toBe(true)
    expect(validOn('stellar', m)).toBe(true)
    expect(validOn('ethereum', evm)).toBe(true)
    expect(validOn('base', evm)).toBe(true)
    expect(validOn('sui', sui)).toBe(true)
    expect(validOn('starknet', sui)).toBe(true)
    expect(validOn('starknet', '0x1234')).toBe(true)
  })
  it('refuses an address from another chain, or with a bad checksum', () => {
    expect(validOn('solana', g)).toBe(false)
    expect(validOn('stellar', evm)).toBe(false)
    expect(validOn('stellar', g.slice(0, -1) + 'B')).toBe(false)
    expect(validOn('ethereum', sui)).toBe(false)
    expect(validOn('sui', evm)).toBe(false)
    expect(validOn('base', sol)).toBe(false)
  })
})
