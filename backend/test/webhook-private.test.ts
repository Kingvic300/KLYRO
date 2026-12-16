import { describe, expect, it } from 'vitest'
import { privateAddress } from '../src/service/stellar/webhooks'

describe('privateAddress', () => {
  it('refuses private spellings', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.9', '172.20.0.1', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fd00::1', 'fe80::1']) expect(privateAddress(a), a).toBe(true)
  })
  it('allows public ones', () => {
    for (const a of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(privateAddress(a), a).toBe(false)
  })
})
