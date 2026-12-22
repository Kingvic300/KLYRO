/** Simulations: the rule an account broke is said in words, and a busy RPC is asked again. */
import { describe, expect, it, vi } from 'vitest'
import { nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { refusalCode, simulate } from '../../src/service/stellar/core'
import { explainChainError } from '../../src/service/stellar/wallet'

const said = 'simulation failed: HostError: Error(Auth, InvalidAction)'
const event = (data: unknown) => ({ event: { body: { v0: { data } } } })
const failed = (code: number, text = 'failed account authentication with error') =>
  event(xdr.ScVal.scvVec([nativeToScVal(text), nativeToScVal('account'), xdr.ScVal.scvError(xdr.ScError.sceContract(code))]))

describe('refusalCode', () => {
  it('names the rule the account broke', () => {
    expect(explainChainError(said + refusalCode({ events: [failed(28)] }))).toBe('The account is locked.')
    expect(explainChainError(said + refusalCode({ events: [failed(14)] }))).toBe('Over the daily limit.')
    expect(explainChainError(said + refusalCode({ events: [failed(29)] }))).toBe('The recipient is not on your allowlist.')
  })
  it('ignores other contracts\' errors, which reuse the same numbers', () => {
    expect(refusalCode({ events: [failed(13, 'contract call failed')] })).toBe('')
  })
  it('falls back to the general message without events, or with ones it cannot read', () => {
    expect(refusalCode({})).toBe('')
    expect(refusalCode({ events: [{}, event(undefined), event('junk')] })).toBe('')
    expect(explainChainError(said)).toMatch(/limit, allowlist or lock/)
  })
})

describe('simulate', () => {
  const full = { code: -32004, message: 'preflight queue full; retry later' }
  it('asks again while the RPC is busy', async () => {
    const simulateTransaction = vi.fn().mockRejectedValueOnce(full).mockRejectedValueOnce(full).mockResolvedValue('ok')
    expect(await simulate({ simulateTransaction }, null as never, 1)).toBe('ok')
    expect(simulateTransaction).toHaveBeenCalledTimes(3)
  })
  it('gives up after five tries, and never repeats another error', async () => {
    const always = vi.fn().mockRejectedValue(full)
    await expect(simulate({ simulateTransaction: always }, null as never, 1)).rejects.toBe(full)
    expect(always).toHaveBeenCalledTimes(5)
    const other = vi.fn().mockRejectedValue(new Error('fetch failed'))
    await expect(simulate({ simulateTransaction: other }, null as never, 1)).rejects.toThrow('fetch failed')
    expect(other).toHaveBeenCalledTimes(1)
  })
})
