/** Home's warning: which money would be lost with every device (frontend/src/lib/unprotected.ts). */
import { describe, expect, it } from 'vitest'
import { unprotected } from '../../../frontend/src/lib/unprotected'

const CODE = { evmOwner: '0xcode', btc: true, gno: true, sui: '0xsui' }
const plan = { devices: ['d'], guardians: [] as string[], threshold: 1 }
const networks = [{ id: 'base', name: 'Base' }, { id: 'monad', name: 'Monad' }]
const at = (recovery: string | null, balances: Record<string, string>, error?: string) => ({ recovery, balances, error })
const known = (x: object = {}) => ({ code: null, guarded: true, networks, evm: { networks: [{ id: 'base', ...at(null, { USDC: '12', ETH: '0' }) }, { id: 'monad', ...at(null, { MON: '0' }) }] }, sats: 0, sui: null, stellar: { USDC: '5' }, ...x }) as never

describe('money nothing would bring back', () => {
  it('counts only networks that hold money and are not covered', () => {
    expect(unprotected(known())).toEqual({ networks: ['Base'], holdings: { USDC: 12 } })
    expect(unprotected(known({ guarded: false, sats: 250_000, sui: { balances: { SUI: '3', USDC: '1' }, code: null, plan } }), 7)).toEqual({ networks: ['Stellar', 'Base', 'Sui', 'Bitcoin', 'Gno.land'], holdings: { USDC: 18, SUI: 3, BTC: 0.0025, GNOT: 7 } })
  })

  it('leaves out what the current code or a guardian covers', () => {
    const evm = { networks: [{ id: 'base', ...at('0xcode', { USDC: '12' }) }, { id: 'monad', ...at('0xold', { MON: '9' }) }] }
    expect(unprotected(known({ code: CODE, evm, sats: 5, sui: { balances: { SUI: '3' }, code: '0xsui', plan } }), 7)).toEqual({ networks: ['Monad'], holdings: { MON: 9 } })
    expect(unprotected(known({ evm: null, sui: { balances: { SUI: '3' }, code: null, plan: { ...plan, guardians: ['g'] } } }))).toEqual({ networks: [], holdings: {} })
  })

  it('counts Solana with Bitcoin: one key opens both', () => {
    const solana = { SOL: 0.5, USDC: 2 }
    expect(unprotected(known({ evm: null, solana }))).toEqual({ networks: ['Solana'], holdings: { SOL: 0.5, USDC: 2 } })
    expect(unprotected(known({ evm: null, solana, code: CODE }))).toEqual({ networks: [], holdings: {} })
    expect(unprotected(known({ evm: null, solana: null }))).toEqual({ networks: [], holdings: {} })
  })

  it('says nothing about a network it could not read', () => {
    expect(unprotected(known({ evm: { networks: [{ id: 'base', ...at(null, { USDC: '12' }, 'down') }] }, stellar: null, guarded: false }))).toEqual({ networks: [], holdings: {} })
  })
})
