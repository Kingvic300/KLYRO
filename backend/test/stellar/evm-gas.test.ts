/** The gas limit Klyro's relayer sends an EVM operation with, the low-gas alerts, and the treasury's memory of bridge minimums. */
import { describe, expect, it } from 'vitest'
import { ETHEREUM_MIN_TIP, creationExtra, dearGas, ethereumTip, evmNets, feeCollector, handleOpsGas, sendFees, submitGas } from '../../src/gateway/evm-wallet'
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

describe('the tip on Ethereum', () => {
  it('is never the next-to-nothing a node suggests, and follows it when it asks for more', () => {
    expect(ethereumTip(9n)).toBe(ETHEREUM_MIN_TIP)
    expect(ethereumTip(2_000_000_000n)).toBe(2_000_000_000n)
  })
  it('leaves the other networks alone', async () => {
    const nets = evmNets({ cfg: { EVM_WALLET_NETWORKS: 'base,monad', STELLAR_NETWORK: 'mainnet' } } as never)
    expect(nets.map((n) => n.id)).toEqual(['base', 'monad'])
    for (const n of nets) expect(await sendFees(n)).toEqual({})
  })
})

describe('a network without a paymaster', () => {
  const COLLECTOR = `0x${'c'.repeat(40)}`
  const RELAYER = `0x${'1'.repeat(40)}`
  const ctx = { cfg: { EVM_WALLET_NETWORKS: 'ethereum,base', EVM_NO_PAYMASTER_NETWORKS: 'ethereum', STELLAR_NETWORK: 'mainnet', EVM_FEE_COLLECTOR: COLLECTOR } } as never
  it('is only the one listed, and off when nothing is', () => {
    expect(evmNets(ctx).map((n) => [n.id, !!n.noPaymaster])).toEqual([['ethereum', true], ['base', false]])
    expect(evmNets({ cfg: { EVM_WALLET_NETWORKS: 'ethereum', EVM_NO_PAYMASTER_NETWORKS: '', STELLAR_NETWORK: 'mainnet' } } as never)[0]!.noPaymaster).toBeUndefined()
  })
  it('pays its fees to the relayer, which fronted the gas', () => {
    const [eth, base] = evmNets(ctx)
    const sp = { signer: { address: RELAYER }, paymaster: RELAYER } as never
    expect(feeCollector(ctx, eth!, sp).toLowerCase()).toBe(RELAYER)
    expect(feeCollector(ctx, base!, sp).toLowerCase()).toBe(COLLECTOR)
  })
})

describe('dear storage (Glamsterdam on Ethereum)', () => {
  it('adds nothing while storage has its old price, or on other networks', async () => {
    expect(dearGas(0n, true, 2, 2)).toBe(0n)
    const [base] = evmNets({ cfg: { EVM_WALLET_NETWORKS: 'base', STELLAR_NETWORK: 'mainnet' } } as never)
    expect(await creationExtra(base!)).toBe(0n)
  })
  it('counts a creation only when the wallet is new, and every owner added', () => {
    expect(dearGas(780_000n, true, 0)).toBe(780_000n)
    expect(dearGas(780_000n, false, 0)).toBe(0n)
    expect(dearGas(780_000n, false, 2, 1)).toBe(980_000n)
  })
})
