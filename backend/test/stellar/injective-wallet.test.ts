/** INJ held in the wallet: the two spellings of an address, what a swap gives, and which networks are on. */
import { describe, expect, it } from 'vitest'
import { EVM_MAX_FEE } from '@klyro/sdk/verify/evm'
import { evmFromInj, injFromEvm, injGives } from '../../../frontend/src/lib/injective'
import { evmNets } from '../../src/gateway/evm-wallet'
import { injOf } from '../../src/service/injective-address'

const ADDRESS = '0x2bfa97b33a84811ae79afad9ce8f8920c7d32635'
const nets = (list: string) => evmNets({ cfg: { EVM_WALLET_NETWORKS: list, STELLAR_NETWORK: 'mainnet' } } as never).map((n) => n.id)

describe('INJ in the wallet', () => {
  it('writes the same inj1 address as the server, and reads it back', () => {
    expect(injFromEvm(ADDRESS)).toBe(injOf(ADDRESS))
    expect(evmFromInj(injFromEvm(ADDRESS))).toBe(ADDRESS)
  })
  it('takes every fee off what a swap gives', () => {
    const d = { gasKeptInj: '0.005', usdcPerInj: '10', fees: { bps: 10, flatUsdc: 0.09 } }
    expect(injGives(1.005, d)).toBeCloseTo(9.9, 6)
    expect(injGives(0, d)).toBeLessThan(0)
    expect(injGives(1, { ...d, usdcPerInj: null })).toBeLessThan(0)
  })
  it('is off until it is listed, and every coin of a listed network has a fee ceiling', () => {
    expect(nets('base,monad')).toEqual(['base', 'monad'])
    expect(nets('base,monad,injective')).toContain('injective')
    expect(EVM_MAX_FEE.INJ).toBe('0.5')
  })
})
