import { createHmac } from 'node:crypto'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { bytesToHex, concat, numberToHex, pad, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { DOMAIN, STELLAR_CCTP, contractBytes32, evmBytes32, forwarderHook, parseMessage, toCctp, toStellar } from '../../src/service/cctp/cctp'
import { paycrestSignatureOk } from '../../src/gateway/paycrest'

const u32 = (n: number) => numberToHex(n, { size: 4 })
const u256 = (n: bigint) => numberToHex(n, { size: 32 })
const b32 = (h: Hex) => pad(h, { size: 32 })

/** A CCTP V2 burn message laid out as Circle's technical guide describes. */
function message(p: { src: number; dst: number; nonce: Hex; caller: Hex; recipient: Hex; amount: bigint; fee: bigint; hook: Hex }): Hex {
  const body = concat([u32(1), b32('0x01'), p.recipient, u256(p.amount), b32('0x02'), u256(0n), u256(p.fee), u256(0n), p.hook])
  return concat([u32(1), u32(p.src), u32(p.dst), p.nonce, b32('0x03'), b32('0x04'), p.caller, u32(2000), u32(2000), body])
}

describe('CCTP', () => {
  it('builds the CctpForwarder hook: 24 zero bytes, version 0, length, strkey', () => {
    const to = 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T'
    const h = Buffer.from(forwarderHook(to).slice(2), 'hex')
    expect(h.subarray(0, 24).every((b) => b === 0)).toBe(true)
    expect(h.readUInt32BE(24)).toBe(0)
    expect(h.readUInt32BE(28)).toBe(56)
    expect(h.subarray(32).toString('utf8')).toBe(to)
    expect(() => forwarderHook('not-an-address')).toThrow()
    expect(forwarderHook(Keypair.random().publicKey()).length).toBe(2 + 2 * (32 + 56))
  })

  it('encodes recipients as bytes32', () => {
    expect(evmBytes32('0xf6CCb09565DF5cd35e986Ab85d7d106b9Ea24015')).toBe('0x000000000000000000000000f6ccb09565df5cd35e986ab85d7d106b9ea24015')
    const fwd = STELLAR_CCTP.mainnet.forwarder
    expect(contractBytes32(fwd)).toBe(bytesToHex(StrKey.decodeContract(fwd)))
    expect(contractBytes32(fwd).length).toBe(66)
  })

  it('parses a V2 burn message', () => {
    const nonce = b32('0xabcdef')
    const caller = contractBytes32(STELLAR_CCTP.testnet.forwarder)
    const hook = forwarderHook('CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T')
    const m = parseMessage(message({ src: DOMAIN.base, dst: DOMAIN.stellar, nonce, caller, recipient: caller, amount: 1_234_567n, fee: 5n, hook }))
    expect(m).toEqual({ sourceDomain: 6, destinationDomain: 27, nonce, destinationCaller: caller, mintRecipient: caller, amount: 1_234_567n, feeExecuted: 5n, hookData: hook })
    expect(() => parseMessage('0x1234')).toThrow()
  })

  it('converts between Stellar (7 dp) and CCTP (6 dp) units', () => {
    expect(toCctp(1_234_567n)).toBe(123_456n)
    expect(toStellar(123_456n)).toBe(1_234_560n)
  })
})

describe('Paycrest webhook signature', () => {
  const secret = 'test-secret'
  const raw = '{"event":"payment_order.settled","data":{"id":"x"}}'
  const sig = createHmac('sha256', secret).update(raw).digest('hex')
  it('accepts the hex HMAC of the raw body, case and spaces aside', () => {
    expect(paycrestSignatureOk(secret, raw, sig)).toBe(true)
    expect(paycrestSignatureOk(secret, raw, ` ${sig.toUpperCase()} `)).toBe(true)
  })
  it('refuses anything else', () => {
    expect(paycrestSignatureOk(secret, raw + ' ', sig)).toBe(false)
    expect(paycrestSignatureOk('other', raw, sig)).toBe(false)
    expect(paycrestSignatureOk(secret, raw, undefined)).toBe(false)
    expect(paycrestSignatureOk(secret, raw, 'abc')).toBe(false)
  })
})
