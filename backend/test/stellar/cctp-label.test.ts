/** A send to any network must be accepted by /prepare: "To Injective xc_…" was 30 characters, and every such send was refused. */
import { describe, expect, it } from 'vitest'
import { EVM_CCTP, type EvmChain } from '../../src/gateway/base'
import { sendLabel } from '../../src/service/cctp/transfers'
import { stellarAction } from '../../src/service/stellar/actions'

describe('the note on a send to another network', () => {
  it.each(Object.keys(EVM_CCTP) as EvmChain[])('fits a payment to %s', (chain) => {
    const action = { type: 'transfer', asset: 'USDC', to: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', amount: '2.75265', memo: sendLabel(chain) }
    expect(stellarAction.safeParse(action).success).toBe(true)
  })
})
