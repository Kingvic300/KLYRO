import { describe, expect, it } from 'vitest'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { btcAddressOf } from '../../frontend/src/lib/btc'
import { buildSend, parseBtcAddress, planSend, SendError, vbytesOf } from '../../frontend/src/lib/btcSend'

const key = new Uint8Array(32).fill(7)
const from = btcAddressOf(key)
const to = btcAddressOf(new Uint8Array(32).fill(9))
const u = (v: number, i = 0, confirmed = true) => ({ txid: 'ab'.repeat(32), vout: i, value: v, confirmed })

describe('bitcoin send', () => {
  it('builds a signed tx with change, fee matching the rate', () => {
    const r = buildSend({ key, from, to, sats: 50_000, feeRate: 10, utxos: [u(200_000)] })
    expect(r.hex).toMatch(/^0200000000/) // segwit marker
    expect(r.change).toBe(200_000 - 50_000 - r.fee)
    expect(r.fee).toBe(Math.ceil(vbytesOf(1, 2) * 10))
    expect(r.vbytes).toBeLessThanOrEqual(vbytesOf(1, 2))
    expect(r.txid).toMatch(/^[0-9a-f]{64}$/)
  })
  it('sweeps everything with no change', () => {
    const r = buildSend({ key, from, to, sats: 0, feeRate: 5, utxos: [u(100_000), u(60_000, 1)], sweep: true })
    expect(r.change).toBe(0)
    expect(r.sats + r.fee).toBe(160_000)
  })
  it('folds dust change into the fee', () => {
    const p = planSend([u(50_600)], 50_000, 1, false)
    expect(p.change).toBe(0)
    expect(p.send + p.fee).toBe(50_600)
  })
  it('ignores unconfirmed outputs and refuses overspend', () => {
    expect(() => planSend([u(100_000, 0, false)], 1000, 2, false)).toThrow(SendError)
    expect(() => planSend([u(10_000)], 10_000, 2, false)).toThrow(/fee/)
    expect(() => planSend([u(10_000)], 20_000, 2, false)).toThrow(/more Bitcoin/)
  })
  it('refuses dust amounts, bad addresses, wrong key and silly fees', () => {
    expect(() => planSend([u(100_000)], 300, 2, false)).toThrow(/smallest/)
    expect(() => buildSend({ key, from, to: 'bc1qnotreal', sats: 5000, feeRate: 2, utxos: [u(100_000)] })).toThrow(/valid Bitcoin address/)
    expect(() => buildSend({ key: new Uint8Array(32).fill(3), from, to, sats: 5000, feeRate: 2, utxos: [u(100_000)] })).toThrow(/does not match/)
    expect(() => buildSend({ key, from, to, sats: 5000, feeRate: 400, utxos: [u(100_000)] })).toThrow(/unusually high/)
  })
  it('reads addresses from bitcoin: links', () => {
    expect(parseBtcAddress(`bitcoin:${to}?amount=0.1`)).toBe(to)
    expect(parseBtcAddress('hello')).toBeNull()
    expect(secp256k1.utils.isValidSecretKey(key)).toBe(true)
  })
})
