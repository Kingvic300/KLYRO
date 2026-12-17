import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/configuration/context'
import { delivered, deliveryAccount, GNOT_ROUTE, readGnoSend } from '../src/gateway/gno-bridge'

// A real send on Gno mainnet (block 1364423) and its delivery record on Solana.
const ID = '2d3874392e2a8f50c90792fe582e419879efc92ff2994603f1bde97452f61c6b'
const RECORD = 'AVBST0NFU1NECwAAAAAAAAAtOHQ5LiqPUMkHkv5YLkGYee/JL/KZRgPxvel0UvYcaxO+DRwAAAAA'
const MAILBOX = 'B5G79wBkQgW9CbBgsKDMRb3CTHeJaqYsbiHr44uEdVL4'
const attrs = (o: Record<string, string>) => Object.entries(o).map(([key, value]) => ({ key, value }))
const sent = { '@type': '/tm.Event', type: 'SentTransferRemote', pkg_path: GNOT_ROUTE, attrs: attrs({ destination: '1399811149', recipient: '0a0bb48cd3afe5daa4289fb1ef9d099ea8922c99ab77fe8623b75d94feb4fe51', amount: '3715000000', fee: '5000000', id: ID }) }

const answering = (body: unknown) => ({ cfg: { GNO_RPC_URL: 'http://gno' }, fetch: async () => new Response(JSON.stringify(body)) }) as unknown as Ctx
const tx = (base: unknown) => answering({ result: { tx_result: { ResponseBase: base } } })

describe('reading a bridge send on Gno', () => {
  it('reads the recipient, amount and id from the realm event', async () => {
    expect(await readGnoSend(tx({ Error: null, Events: [sent] }), 'h')).toEqual({ id: ID, recipient: 'gDRtmPgLfK5PwX8Ktzixck8gnppUN1teVnS7C3R81tk', amount: '3715000000', fee: '5000000' })
  })
  it('refuses a failed transaction, a look-alike realm and another destination', async () => {
    expect(await readGnoSend(tx({ Error: { '@type': '/vm.x' }, Events: [sent] }), 'h')).toBe('refused')
    expect(await readGnoSend(tx({ Error: null, Events: null }), 'h')).toBe('refused')
    expect(await readGnoSend(tx({ Error: null, Events: [{ ...sent, pkg_path: 'gno.land/r/evil/hlgnot' }] }), 'h')).toBe('refused')
    expect(await readGnoSend(tx({ Error: null, Events: [{ ...sent, attrs: sent.attrs.map((a) => (a.key === 'destination' ? { ...a, value: '1' } : a)) }] }), 'h')).toBe('refused')
  })
  it('tells a missing transaction from a node that did not answer', async () => {
    expect(await readGnoSend(answering({ error: { data: 'Could not find tx result for hash #00' } }), 'h')).toBe('unknown')
    await expect(readGnoSend(answering({ error: { data: 'overloaded' } }), 'h')).rejects.toThrow()
  })
})

describe('delivery on Solana', () => {
  const account = (value: unknown) => answering({ result: { value } })
  it('derives the record address the mailbox uses', () => {
    expect(deliveryAccount(ID)).toBe('9fVoXVp5cSTRXueb3mQHeYr4YrCDYAS4QBKZxBXxYRXh')
  })
  it('counts only a record owned by the mailbox that names this message', async () => {
    expect(await delivered(account({ owner: MAILBOX, data: [RECORD, 'base64'] }), ID)).toBe(true)
    expect(await delivered(account(null), ID)).toBe(false)
    expect(await delivered(account({ owner: '11111111111111111111111111111111', data: [RECORD, 'base64'] }), ID)).toBe(false)
    expect(await delivered(account({ owner: MAILBOX, data: [RECORD, 'base64'] }), ID.replace(/^2d/, '2e'))).toBe(false)
  })
})
