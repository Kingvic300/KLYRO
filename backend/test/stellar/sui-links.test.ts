/** Claim links on Sui: claimed once, by one person, and only to the address they chose. Sui itself is stood in for by a small fake. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Transaction, TransactionDataBuilder } from '@mysten/sui/transactions'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { SUI_LINKS, checkSuiClaim, suiLinkKey } from '@klyro/sdk/verify/sui'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import type { SuiNet } from '../../src/gateway/sui'
import type { LinkBag } from '../../src/gateway/sui-links'

const L = SUI_LINKS.mainnet
const D = '11111111111111111111111111111111'
const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
const sponsor = Ed25519Keypair.generate()
const SENDER = Ed25519Keypair.generate().toSuiAddress()
const ADA = Ed25519Keypair.generate().toSuiAddress()
const BOLA = Ed25519Keypair.generate().toSuiAddress()

/** The same calls Klyro builds, without asking a node. */
async function claimTx(o: { link: string; to: string; sender?: string; reclaim?: boolean; gasOwner?: string; extra?: boolean; finalize?: boolean }) {
  const tx = new Transaction()
  tx.setSender(o.sender ?? o.link)
  tx.setGasOwner(o.gasOwner ?? sponsor.toSuiAddress())
  tx.setGasBudget(1000n)
  tx.setGasPrice(1000n)
  tx.setGasPayment([{ objectId: '0x9', version: '1', digest: D }])
  const store = tx.sharedObjectRef({ objectId: L.store, initialSharedVersion: '1', mutable: true })
  const [bag, proof] = o.reclaim ? tx.moveCall({ target: `${L.package}::zk_bag::reclaim`, arguments: [store, tx.pure.address(o.link)] }) : tx.moveCall({ target: `${L.package}::zk_bag::init_claim`, arguments: [store] })
  const coin = tx.moveCall({ target: `${L.package}::zk_bag::claim`, typeArguments: [`0x2::coin::Coin<${USDC}>`], arguments: [bag!, proof!, tx.receivingRef({ objectId: '0x8', version: '1', digest: D })] })
  tx.moveCall({ target: '0x2::coin::send_funds', typeArguments: [USDC], arguments: [coin, tx.pure.address(o.to)] })
  if (o.finalize !== false) tx.moveCall({ target: `${L.package}::zk_bag::finalize`, arguments: [bag!, proof!] })
  if (o.extra) tx.transferObjects([tx.objectRef({ objectId: '0x7', version: '1', digest: D })], o.to)
  return tx.build()
}

const world = vi.hoisted(() => ({ bag: null as unknown, down: false, landed: '' }))
vi.mock('../../src/gateway/sui-links', () => ({
  readLink: async () => {
    if (world.down) throw new Error('Sui did not answer.')
    return world.bag
  },
  buildClaim: (_n: unknown, link: string, _bag: unknown, to: string) => claimTx({ link, to }),
}))
const { keepLink, linkCancelled, linksOf, prepareClaim, publicLink, submitClaim } = await import('../../src/service/sui/links')

describe('the check on the device', () => {
  const k = suiLinkKey()
  const ok = { sender: k.address, link: k.address, to: ADA, network: 'mainnet' as const }
  it('signs only a claim of this link that pays the person', async () => {
    const good = await claimTx({ link: k.address, to: ADA })
    expect(() => checkSuiClaim({ txBytes: good, ...ok })).not.toThrow()
    expect(() => checkSuiClaim({ txBytes: good, ...ok, to: BOLA })).toThrow(/someone else/)
    expect(() => checkSuiClaim({ txBytes: good, ...ok, link: BOLA })).toThrow(/another link/)
    for (const bad of [{ gasOwner: k.address }, { extra: true }, { finalize: false }, { reclaim: true }]) {
      const txBytes = await claimTx({ link: k.address, to: ADA, ...bad })
      expect(() => checkSuiClaim({ txBytes, ...ok }), JSON.stringify(bad)).toThrow()
    }
  })
  it('cancels only the asked link, back to the sender', async () => {
    const txBytes = await claimTx({ link: k.address, to: SENDER, sender: SENDER, reclaim: true })
    const c = { txBytes, sender: SENDER, link: k.address, to: SENDER, network: 'mainnet' as const, reclaim: true }
    expect(() => checkSuiClaim(c)).not.toThrow()
    expect(() => checkSuiClaim({ ...c, link: ADA })).toThrow(/another link/)
    expect(() => checkSuiClaim({ ...c, to: ADA })).toThrow(/someone else/)
  })
  it('reads a key back from its secret', () => expect(suiLinkKey(k.secret).address).toBe(k.address))
})

describe('claiming once', () => {
  let ctx: Ctx
  let link: ReturnType<typeof suiLinkKey>
  const bag = (): LinkBag => ({ owner: SENDER, coins: [{ objectId: '0x8', version: '1', digest: D, type: `0x2::coin::Coin<${USDC}>`, coinType: USDC, amount: 5_000_000n }] })
  // Sui: the first claim to arrive empties the bag, and every later one fails.
  const execute = vi.fn(async (_: { signatures: string[] }) => {
    if (!world.bag) return { $kind: 'FailedTransaction', FailedTransaction: { digest: 'no', status: { success: false, error: { message: 'MoveAbort' } } } }
    world.bag = null
    return { $kind: 'Transaction', Transaction: { digest: 'yes', status: { success: true } } }
  })
  const n = { name: 'mainnet', usdc: USDC, sponsor, client: { executeTransaction: execute, waitForTransaction: async () => {}, getTransaction: async ({ digest }: { digest: string }) => (world.landed === digest ? { $kind: 'Transaction', Transaction: { digest, status: { success: true } } } : Promise.reject(new Error('not found'))) } } as unknown as SuiNet
  const claim = async (to: string) => {
    const p = await prepareClaim(ctx, n, link.address, to)
    return { p, send: async () => submitClaim(ctx, n, link.address, p.id, await link.sign(new Uint8Array(Buffer.from(p.txBytes, 'base64')))) }
  }
  beforeAll(async () => {
    ctx = await testCtx()
  })
  afterAll(async () => {
    await ctx.db.query(`delete from sui_links where wallet = 'CLINKS'`)
    await closeCtx(ctx)
  })
  beforeEach(async () => {
    link = suiLinkKey()
    world.bag = bag()
    world.down = false
    execute.mockClear()
    await keepLink(ctx, { key: link.address, wallet: 'CLINKS', sender: SENDER, network: 'mainnet', asset: 'USDC', amount: '5', note: 'Happy birthday' })
  })

  it('pays the first person, and tells the next it is taken', async () => {
    expect(await publicLink(ctx, n, link.address)).toEqual({ state: 'open', asset: 'USDC', amount: '5', note: 'Happy birthday', from: null })
    const r = await (await claim(ADA)).send()
    expect(r).toMatchObject({ digest: 'yes', to: ADA })
    expect((await publicLink(ctx, n, link.address)).state).toBe('claimed')
    await expect(claim(BOLA)).rejects.toMatchObject({ code: 'claimed', status: 409 })
  })
  it('two people at the same moment: one is paid, the other is told', async () => {
    const [a, b] = [await claim(ADA), await claim(BOLA)]
    const done = await Promise.allSettled([a.send(), b.send()])
    expect(done.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    expect((done.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'claimed' })
  })
  it('a claim is sent only with the link’s own key', async () => {
    const a = await claim(ADA)
    const stranger = suiLinkKey()
    await expect(submitClaim(ctx, n, link.address, a.p.id, await stranger.sign(new Uint8Array(Buffer.from(a.p.txBytes, 'base64'))))).rejects.toMatchObject({ status: 401 })
    expect(execute).not.toHaveBeenCalled()
    expect(await a.send()).toMatchObject({ to: ADA })
  })
  it('an answer lost after paying is found on Sui, not blamed on someone else', async () => {
    const a = await claim(ADA)
    world.landed = TransactionDataBuilder.getDigestFromBytes(new Uint8Array(Buffer.from(a.p.txBytes, 'base64')))
    execute.mockImplementationOnce(async () => {
      world.bag = null
      throw new Error('socket closed')
    })
    expect(await a.send()).toMatchObject({ digest: world.landed, to: ADA })
  })
  it('a claim left too long does not say the link expired', async () => {
    await expect(submitClaim(ctx, n, link.address, 'gone', 'x')).rejects.toMatchObject({ code: 'claim_timeout' })
  })
  it('says cancelled when it was, never claimed', async () => {
    await publicLink(ctx, n, link.address)
    world.bag = null
    await linkCancelled(ctx, link.address, 'back')
    expect((await publicLink(ctx, n, link.address)).state).toBe('cancelled')
    await expect(claim(ADA)).rejects.toMatchObject({ code: 'cancelled', status: 410 })
  })
  it('a node that does not answer is never read as claimed', async () => {
    await publicLink(ctx, n, link.address)
    world.down = true
    await expect(publicLink(ctx, n, link.address)).rejects.toThrow('did not answer')
    expect((await linksOf(ctx, n, 'CLINKS')).items.find((l) => l.key === link.address)?.state).toBe('unknown')
    world.down = false
    expect((await publicLink(ctx, n, link.address)).state).toBe('open')
  })
  it('a link nobody made, or another wallet’s key, is refused', async () => {
    await expect(publicLink(ctx, n, ADA)).rejects.toMatchObject({ status: 404 })
    await expect(keepLink(ctx, { key: link.address, wallet: 'COTHER', sender: BOLA, network: 'mainnet', asset: 'SUI', amount: '1', note: null })).rejects.toMatchObject({ code: 'link_used' })
    // Money someone else put under the same address is not this link.
    world.bag = { ...bag(), owner: BOLA }
    await expect(publicLink(ctx, n, link.address)).rejects.toMatchObject({ status: 404 })
  })
})
