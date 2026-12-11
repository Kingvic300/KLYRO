/**
 * The client-side Sui check (@klyro/sdk/verify/sui) against transactions shaped like
 * gateway/sui.ts `buildTransfer` (merge the sender's coins, split the amount, transfer it), built
 * offline, and against what a compromised server might build instead.
 */
import { describe, expect, it } from 'vitest'
import { Inputs, Transaction } from '@mysten/sui/transactions'
import { PayloadMismatch } from '@klyro/sdk/verify/stellar'
import { checkSuiTransfer, suiChallenge } from '@klyro/sdk/verify/sui'
import { challengeFor } from '../../src/gateway/sui'

const addr = (c: string) => '0x' + c.repeat(64)
const me = addr('1')
const sponsor = addr('2')
const bob = addr('4')
const mallory = addr('9')
const ref = (c: string) => Inputs.ObjectRef({ objectId: addr(c), version: '1', digest: '11111111111111111111111111111111' })

async function tx(o: { sender?: string; gasOwner?: string; to?: string; amount?: bigint; extra?: (t: Transaction) => void } = {}) {
  const t = new Transaction()
  t.setSender(o.sender ?? me)
  t.setGasOwner(o.gasOwner ?? sponsor)
  const a = t.object(ref('3'))
  t.mergeCoins(a, [t.object(ref('6'))])
  const [c] = t.splitCoins(a, [o.amount ?? 5_000_000n])
  t.transferObjects([c], o.to ?? bob)
  o.extra?.(t)
  t.setGasPayment([{ objectId: addr('5'), version: '1', digest: '11111111111111111111111111111111' }])
  t.setGasBudget(20_000_000)
  t.setGasPrice(1000)
  t.setExpiration({ None: true })
  return t.build()
}

const ask = { sender: me, to: bob, asset: 'USDC' as const, amount: 5_000_000n, network: 'testnet' as const }
const usdc = '0x2::coin::Coin<0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC>'

describe('client-side Sui check (T-1)', () => {
  it('computes the same challenge as the server', async () => {
    const b = await tx()
    expect(Buffer.from(suiChallenge(b)).equals(Buffer.from(challengeFor(b)))).toBe(true)
  })

  it('accepts the transfer that was asked for, with coin types from a trusted node', async () => {
    const b = await tx()
    await checkSuiTransfer({ ...ask, txBytes: b, challenge: suiChallenge(b), objectTypes: async (ids) => Object.fromEntries(ids.map((i) => [i, usdc])) })
  })

  it('refuses a challenge over other bytes', async () => {
    const b = await tx()
    await expect(checkSuiTransfer({ ...ask, txBytes: b, challenge: suiChallenge(await tx({ to: mallory })) })).rejects.toThrow(/challenge/)
  })

  it('refuses a changed recipient or amount', async () => {
    for (const b of [await tx({ to: mallory }), await tx({ amount: 5_000_000_000n })]) {
      await expect(checkSuiTransfer({ ...ask, txBytes: b, challenge: suiChallenge(b) })).rejects.toThrow(PayloadMismatch)
    }
  })

  it('refuses gas paid from the user, another sender, and extra commands', async () => {
    const cases = [
      await tx({ gasOwner: me }),
      await tx({ sender: mallory }),
      await tx({ extra: (t) => t.transferObjects([t.object(ref('7'))], mallory) }),
      await tx({ extra: (t) => t.moveCall({ target: '0x2::coin::zero', typeArguments: ['0x2::sui::SUI'] }) }),
    ]
    for (const b of cases) await expect(checkSuiTransfer({ ...ask, txBytes: b, challenge: suiChallenge(b) })).rejects.toThrow(PayloadMismatch)
  })

  it('refuses another coin type when the types are checked', async () => {
    const b = await tx()
    await expect(checkSuiTransfer({ ...ask, txBytes: b, challenge: suiChallenge(b), objectTypes: async (ids) => Object.fromEntries(ids.map((i) => [i, '0x2::coin::Coin<0x2::sui::SUI>'])) })).rejects.toThrow(/another coin/)
  })

  /** As buildTransfer with a fee: split amount + fee, split the fee off that coin, send each. */
  async function feeTx(o: { total?: bigint; fee?: bigint; feeTo?: string; skipFee?: boolean } = {}) {
    const t = new Transaction()
    t.setSender(me)
    t.setGasOwner(sponsor)
    const a = t.object(ref('3'))
    const [c] = t.splitCoins(a, [o.total ?? 5_020_000n])
    const [f] = t.splitCoins(c, [o.fee ?? 20_000n])
    t.transferObjects([c], bob)
    if (!o.skipFee) t.transferObjects([f], o.feeTo ?? sponsor)
    t.setGasPayment([{ objectId: addr('5'), version: '1', digest: '11111111111111111111111111111111' }])
    t.setGasBudget(20_000_000)
    t.setGasPrice(1000)
    t.setExpiration({ None: true })
    return t.build()
  }
  const fee = { to: sponsor, amount: 20_000n }

  it('accepts Klyro’s fee exactly as the review showed it', async () => {
    const b = await feeTx()
    await checkSuiTransfer({ ...ask, fee, txBytes: b, challenge: suiChallenge(b) })
  })

  it('refuses a fee that changed, went elsewhere, was skipped, or is not expected', async () => {
    for (const b of [await feeTx({ fee: 2_000_000n, total: 7_000_000n }), await feeTx({ feeTo: mallory }), await feeTx({ skipFee: true })]) {
      await expect(checkSuiTransfer({ ...ask, fee, txBytes: b, challenge: suiChallenge(b) })).rejects.toThrow(PayloadMismatch)
    }
    // A fee the review never showed: the plain check refuses the extra split.
    const b = await feeTx()
    await expect(checkSuiTransfer({ ...ask, txBytes: b, challenge: suiChallenge(b) })).rejects.toThrow(PayloadMismatch)
  })
})
