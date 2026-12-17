import { describe, expect, it } from 'vitest'
import { GnoGasService, isGnoAddress } from '../src/service/gno-gas.service'
import type { Ctx } from '../src/configuration/context'

const service = (config: Record<string, unknown>) => new GnoGasService({ cfg: config } as unknown as Ctx)

describe('gno gas station', () => {
  it('is off without a sponsor key', async () => {
    expect(service({}).config().enabled).toBe(false)
    await expect(service({}).grant('C', 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5')).rejects.toMatchObject({ code: 'not_configured' })
  })
  it('refuses a bad address before touching the chain', async () => {
    expect(isGnoAddress('g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5')).toBe(true)
    expect(isGnoAddress('g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf6')).toBe(false)
    await expect(service({ GNO_SPONSOR_KEY: '1'.repeat(64) }).grant('C', 'nope')).rejects.toMatchObject({ status: 400 })
  })
})
