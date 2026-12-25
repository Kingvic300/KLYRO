/** The gas limit Klyro's relayer sends an EVM operation with, the low-gas alerts, and the treasury's memory of bridge minimums. */
import { describe, expect, it } from 'vitest'
import { handleOpsGas, submitGas } from '../../src/gateway/evm-wallet'
import { lowGas } from '../../src/service/admin/evm-watch'
import { bridgeMinimums } from '../../src/service/treasury/plan'

const firstSend = { callGasLimit: 120_000n, verificationGasLimit: 700_000n, preVerificationGas: 80_000n }

describe('EVM operation gas limit', () => {
  it('adds a small margin to a sane estimate', () => {
    expect(submitGas(1_265_025n, handleOpsGas(firstSend))).toBe(1_454_778n)
  })
  it('never exceeds what the operation can use, whatever the RPC answers (Monad, 2026-12-25)', () => {
    const gas = submitGas(11_594_350n, handleOpsGas(firstSend))
    expect(gas).toBe(handleOpsGas(firstSend))
    // The relayer held 0.6 MON at 122 gwei: enough for this limit, not for 13.3M gas.
    expect(gas * 122_000_000_000n).toBeLessThan(600_000_000_000_000_000n)
  })
  it('leaves room for validation, the call and postOp', () => {
    expect(handleOpsGas(firstSend)).toBeGreaterThan(firstSend.verificationGasLimit * 2n + firstSend.callGasLimit + firstSend.preVerificationGas)
  })
})

describe('low gas alerts', () => {
  it('follow the network gas price, not a fixed amount', () => {
    expect(lowGas(600_000_000_000_000n, 7_000_000n, 10n)).toBe(false) // Base: $2 of ETH pays for many sends
    expect(lowGas(600_000_000_000_000_000n, 122_000_000_000n, 3n)).toBe(true) // Monad: 0.6 MON does not pay for three
  })
})

describe('bridge minimums', () => {
  it('are learnt from the message the bridge code really gives', () => {
    const m = bridgeMinimums()
    m.learn('base>sui:usdc', "The bridge refused this: That amount is below the bridge's minimum (at least 150000 in the smallest units). Try a larger amount.")
    expect(m.tooSmall('base>sui:usdc', 10_000n)).toBe(true)
    expect(m.tooSmall('base>sui:usdc', 150_000n)).toBe(false)
  })
})
