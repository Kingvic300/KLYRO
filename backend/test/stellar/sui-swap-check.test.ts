/**
 * The device's check of a Sui swap (checkSuiSwap), against transactions built offline in the shape of
 * gateway/sui-swap.ts: it must insist that the transaction proves the minimum itself, because the pool
 * calls a swap too small to trade a success.
 */
import { bcs } from '@mysten/sui/bcs'
import { Inputs, Transaction } from '@mysten/sui/transactions'
import { mainnetCoins, mainnetPackageIds, mainnetPools } from '@mysten/deepbook-v3'
import { SUI_COIN_TYPES, checkSuiSwap, suiChallenge } from '@klyro/sdk/verify/sui'
import { describe, expect, it } from 'vitest'

const addr = (c: string) => '0x' + c.repeat(64)
const [me, sponsor, klyro, mallory] = ['1', '2', '7', '9'].map(addr)
const digest = '11111111111111111111111111111111'

async function swap(from: 'SUI' | 'USDC', o: { least?: bigint | null; of?: 0 | 1; noMerge?: boolean; mergeInto?: 0 | 1; to?: string } = {}) {
  const t = new Transaction()
  t.setSender(me)
  t.setGasOwner(sponsor)
  const [coin] = t.splitCoins(t.object(Inputs.ObjectRef({ objectId: addr('3'), version: '1', digest })), [2_000_000n])
  const [paid] = t.splitCoins(coin, [10_000n])
  t.transferObjects([paid], klyro)
  const deep = t.moveCall({ target: '0x2::coin::zero', typeArguments: [mainnetCoins.DEEP.type] })
  const pool = t.object(Inputs.SharedObjectRef({ objectId: mainnetPools.SUI_USDC.address, initialSharedVersion: 1, mutable: true }))
  const out = t.moveCall({
    target: `${mainnetPackageIds.DEEPBOOK_PACKAGE_ID}::pool::${from === 'SUI' ? 'swap_exact_base_for_quote' : 'swap_exact_quote_for_base'}`,
    typeArguments: [SUI_COIN_TYPES.SUI, SUI_COIN_TYPES.USDC.mainnet],
    arguments: [pool, coin, deep, t.pure(bcs.u64().serialize(1_000_000n)), t.object(Inputs.SharedObjectRef({ objectId: '0x6', initialSharedVersion: 1, mutable: false }))],
  })
  const bought = o.of ?? (from === 'SUI' ? 1 : 0)
  if (o.least !== null) {
    const [least] = t.splitCoins(out[bought], [o.least ?? 1_000_000n])
    if (o.noMerge) t.transferObjects([least], mallory)
    else t.mergeCoins(out[o.mergeInto ?? bought], [least])
  }
  t.transferObjects([out[0], out[1], out[2]], o.to ?? me)
  t.setGasPayment([{ objectId: addr('5'), version: '1', digest }])
  t.setGasBudget(20_000_000)
  t.setGasPrice(1000)
  t.setExpiration({ None: true })
  return t.build()
}
const check = (txBytes: Uint8Array, from: 'SUI' | 'USDC') => () => checkSuiSwap({ txBytes, challenge: suiChallenge(txBytes), sender: me, from, amount: 2_000_000n, minOut: 1_000_000n, fee: { to: klyro, amount: 10_000n } })

describe.each(['SUI', 'USDC'] as const)('selling %s', (from) => {
  const other = from === 'SUI' ? 0 : 1
  it('accepts a swap that proves its minimum', async () => expect(check(await swap(from), from)).not.toThrow())
  it('refuses one that leaves the minimum to the pool', async () => expect(check(await swap(from, { least: null }), from)).toThrow(/makes sure/))
  it('refuses a lower minimum, or one checked on the coin being sold', async () => {
    expect(check(await swap(from, { least: 1n }), from)).toThrow(/minimum/)
    expect(check(await swap(from, { of: other }), from)).toThrow(/minimum/)
  })
  it('refuses the bought coins going anywhere else', async () => {
    expect(check(await swap(from, { noMerge: true }), from)).toThrow()
    expect(check(await swap(from, { mergeInto: other }), from)).toThrow()
    expect(check(await swap(from, { to: mallory }), from)).toThrow(/someone else/)
  })
})
