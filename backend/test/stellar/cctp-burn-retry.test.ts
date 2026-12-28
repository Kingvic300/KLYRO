/** Klyro's burn on Stellar: a dry run refused by a node that is behind is tried again, one that may have been sent never is, and burns take turns. */
import { Keypair, StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const c = vi.hoisted(() => ({ allowance: 0n, calls: [] as string[], fail: [] as string[] }))
vi.mock('../../src/service/stellar/core', () => ({
  server: () => ({ getLatestLedger: async () => ({ sequence: 1 }) }),
  read: async () => c.allowance,
  paymasterInvoke: async (_n: unknown, _k: string, fn: string, args: xdr.ScVal[]) => {
    const units = BigInt(scValToNative(args[fn === 'approve' ? 2 : 1]!))
    c.calls.push(`${fn}:${units}`)
    await new Promise((r) => setTimeout(r, 5))
    if (fn === 'approve') return void (c.allowance = units)
    const why = c.fail.shift()
    if (why) throw new Error(why)
    if (c.allowance < units) throw new Error('simulation failed: not enough allowance')
    c.allowance -= units
    return { hash: `burn-${units}` }
  },
}))
const { burnFromStellar } = await import('../../src/service/cctp/cctp')
const sac = StrKey.encodeContract(Keypair.random().rawPublicKey())
const n = { name: 'mainnet', usdcSac: sac, paymaster: Keypair.random() } as never
const TO = '0x1111111111111111111111111111111111111111'

beforeAll(() => void vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 }))
afterAll(() => void vi.useRealTimers())
beforeEach(() => void Object.assign(c, { allowance: 0n, calls: [], fail: [] }))

describe('burning USDC on Stellar', () => {
  it('tries a refused dry run again, without approving twice', async () => {
    c.fail = ['simulation failed: HostError', 'simulation failed: HostError']
    expect(await burnFromStellar(n, 100n, TO, 29)).toEqual({ hash: 'burn-100' })
    expect(c.calls).toEqual(['approve:100', 'deposit_for_burn:100', 'deposit_for_burn:100', 'deposit_for_burn:100'])
  })
  it('gives up after five', async () => {
    c.fail = Array(9).fill('simulation failed: HostError')
    await expect(burnFromStellar(n, 100n, TO, 29)).rejects.toThrow(/simulation failed/)
    expect(c.calls.filter((x) => x.startsWith('deposit'))).toHaveLength(5)
  })
  it('never repeats a burn that may have been sent', async () => {
    c.fail = ['transaction abc ended as EXPIRED']
    await expect(burnFromStellar(n, 100n, TO, 29)).rejects.toThrow(/EXPIRED/)
    expect(c.calls).toEqual(['approve:100', 'deposit_for_burn:100'])
  })
  it('takes turns, so two at once do not spend one approval, and a failure does not block the next', async () => {
    c.fail = ['send failed: ERROR']
    const [a, b, d] = await Promise.allSettled([burnFromStellar(n, 100n, TO, 29), burnFromStellar(n, 200n, TO, 29), burnFromStellar(n, 300n, TO, 6)])
    expect([a.status, b.status, d.status]).toEqual(['rejected', 'fulfilled', 'fulfilled'])
    expect(c.calls.filter((x) => x.startsWith('deposit'))).toEqual(['deposit_for_burn:100', 'deposit_for_burn:200', 'deposit_for_burn:300'])
  })
})
