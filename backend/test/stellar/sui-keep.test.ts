/** Keeping a Sui address when the devices change: what the phone agrees to sign, and which address is the wallet's. */
import { bcs } from '@mysten/sui/bcs'
import { Transaction } from '@mysten/sui/transactions'
import { checkSuiTransfer, isSuiAccountOf, suiAliasesId, suiChallenge, suiMultisig } from '@klyro/sdk/verify/sui'
import { describe, expect, it } from 'vitest'
import { VirtualPasskey } from '../helpers'

const [a, b] = [new VirtualPasskey(), new VirtualPasskey()]
const home = suiMultisig([a.publicKey]).address
const next = suiMultisig([a.publicKey, b.publicKey]).address
const thief = suiMultisig([new VirtualPasskey().publicKey]).address
const sponsor = `0x${'5'.repeat(64)}`
const feeTo = `0x${'7'.repeat(64)}`
const FEE = 5_000_000n
const id = (n: number) => `0x${String(n).padStart(64, '1')}`
const digest = '11111111111111111111111111111111'

function build(o: { signers?: string[] | null; on?: string; fee?: bigint; feeTo?: string; extra?: (t: Transaction) => void }) {
  const t = new Transaction()
  t.setSender(home)
  t.setGasOwner(sponsor)
  t.setGasBudget(20_000_000)
  t.setGasPrice(1000)
  t.setGasPayment([{ objectId: id(9), version: '1', digest }])
  const shared = (objectId: string) => t.sharedObjectRef({ objectId, initialSharedVersion: 1, mutable: true })
  if (o.signers) t.moveCall({ target: '0x2::address_alias::replace_all', arguments: [shared(o.on ?? suiAliasesId(home)), t.pure.vector('address', o.signers)] })
  else if (o.signers === null) t.moveCall({ target: '0x2::address_alias::enable', arguments: [shared(o.on ?? '0xa')] })
  const [c] = t.splitCoins(t.objectRef({ objectId: id(1), version: '1', digest }), [o.fee ?? FEE])
  t.transferObjects([c!], o.feeTo ?? feeTo)
  o.extra?.(t)
  return t.build({ restrictedMoveCalls: [] })
}
const check = async (bytes: Uint8Array, signer: string | null, code?: string) => checkSuiTransfer({ txBytes: bytes, challenge: suiChallenge(bytes), sender: home, to: feeTo, asset: 'SUI', amount: FEE, network: 'mainnet', alias: { signer, code } })
const rescue = suiMultisig([new VirtualPasskey().publicKey]).address

describe('what the phone signs to keep its Sui address', () => {
  it('agrees to each step as built', async () => {
    await check(await build({ signers: null }), null)
    await check(await build({ signers: [next] }), next)
  })
  it('refuses another signer, or one more', async () => {
    await expect(build({ signers: [thief] }).then((x) => check(x, next))).rejects.toThrow(/someone else/)
    await expect(build({ signers: [next, thief] }).then((x) => check(x, next))).rejects.toThrow(/someone else/)
  })
  it('agrees to the recovery code beside it, only the one named', async () => {
    await check(await build({ signers: [next, rescue] }), next, rescue)
    await expect(build({ signers: [next, thief] }).then((x) => check(x, next, rescue))).rejects.toThrow(/someone else/)
    await expect(build({ signers: [next] }).then((x) => check(x, next, rescue))).rejects.toThrow(/someone else/)
    await expect(build({ signers: [next, rescue, thief] }).then((x) => check(x, next, rescue))).rejects.toThrow(/someone else/)
  })
  it('refuses another address’s list, the wrong step, or no change at all', async () => {
    await expect(build({ signers: [next], on: suiAliasesId(thief) }).then((x) => check(x, next))).rejects.toThrow(/another account/)
    await expect(build({ signers: [next] }).then((x) => check(x, null))).rejects.toThrow(/unexpected change/)
    await expect(build({}).then((x) => check(x, next))).rejects.toThrow(/does not update/)
  })
  it('refuses a change to who signs hidden in an ordinary send', async () => {
    const x = await build({ signers: [thief] })
    await expect(checkSuiTransfer({ txBytes: x, challenge: suiChallenge(x), sender: home, to: feeTo, asset: 'SUI', amount: FEE, network: 'mainnet' })).rejects.toThrow()
  })
  it('refuses another fee, or money going out with it', async () => {
    await expect(build({ signers: [next], fee: FEE + 1n }).then((x) => check(x, next))).rejects.toThrow()
    await expect(build({ signers: [next], feeTo: thief }).then((x) => check(x, next))).rejects.toThrow()
    await expect(build({ signers: [next], extra: (t) => t.transferObjects([t.objectRef({ objectId: id(2), version: '1', digest })], thief) }).then((x) => check(x, next))).rejects.toThrow()
  })
})

describe('whose address it is', () => {
  const Struct = bcs.struct('A', { id: bcs.Address, aliases: bcs.vector(bcs.Address) })
  const node = (aliases: string[] | null, ok = true) =>
    (async () => new Response(JSON.stringify(ok ? { data: { object: aliases && { asMoveObject: { contents: { type: { repr: '0x2::address_alias::AddressAliases' }, bcs: Struct.serialize({ id: suiAliasesId(home), aliases }).toBase64() } } } } } : { errors: [{}] }))) as unknown as typeof fetch
  it('is the wallet’s only while its account alone signs for it', async () => {
    expect(await isSuiAccountOf(next, next, 'mainnet', node(null))).toBe(true)
    expect(await isSuiAccountOf(home, next, 'mainnet', node([next]))).toBe(true)
    expect(await isSuiAccountOf(home, next, 'mainnet', node([next, thief]))).toBe(false)
    expect(await isSuiAccountOf(home, next, 'mainnet', node([thief]))).toBe(false)
    expect(await isSuiAccountOf(home, next, 'mainnet', node(null))).toBe(false)
    expect(await isSuiAccountOf(home, next, 'mainnet', node([next, rescue]), [rescue])).toBe(true)
    expect(await isSuiAccountOf(home, next, 'mainnet', node([next, thief]), [rescue])).toBe(false)
    expect(await isSuiAccountOf(home, next, 'mainnet', node([rescue]), [rescue])).toBe(false)
    await expect(isSuiAccountOf(home, next, 'mainnet', node(null, false))).rejects.toThrow()
  })
})
