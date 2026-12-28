import { Injectable } from '@nestjs/common'
import { chainEvent } from './chain-events'
import { assertChainEnabled } from '../chains/switches'
import type { Request } from 'express'
import { p256 } from '@noble/curves/nist.js'
import { z } from 'zod'
import { normalizeSuiAddress, toBase64 } from '@mysten/sui/utils'
import { Transaction } from '@mysten/sui/transactions'
import type { Ctx } from '../configuration/context'
import { paysBridge, walletBridgeFee } from './sui/bridge-fee'
import { InjectCtx } from '../configuration/ctx'
import { usdPrice } from '../gateway/market'
import { countOp } from './treasury/volume'
import { parseBody } from '../decorators/params.decorator'
import { ApiError, bad, unavailable } from '../exception/errors'
import { b64Field } from '../dtos/common.dto'
import { b64url, decodeB64, randomToken } from '../utils/encoding'
import { normalizeSignature, verifyAssertion } from './auth/webauthn'
import { approvalKey, settleApproval } from './approvals'
import { pushTo } from './stellar/push'
import { centsOf, nightRisk, takeNight } from './stellar/night-guard'
import { describeAgent } from './stellar/wallet'
import type { Reader } from '../decorators/params.decorator'
import { compressedB64, planMultisig, suiHome, suiHomeView, type SuiPlan } from './sui/home'
import { findLink, keepLink, linkCancelled, linkMade, linksOf, prepareClaim, publicLink, settleLink, submitClaim } from './sui/links'
import { buildClaim, buildLink } from '../gateway/sui-links'
import { assertNotLocked } from './stellar/locks'
import { event } from './stellar/events'
import { prepareCode } from './sui/code'
import { prepareKeep } from './sui/keep'
import { aliasesOf } from '../gateway/sui-alias'
import { createRescue, getRescue, signRescue } from './sui/rescue'
import { buildSuiSwap, quoteSuiSwap } from '../gateway/sui-swap'
import { COIN, balances, buildTransfer, challengeFor, fromUnits, passkeySignature, sameType, suiAddr, suiAddress, suiNet, toUnits, type SuiNet } from '../gateway/sui'

export const accountQuery = z.object({ publicKey: z.string().min(40).max(100) })
const prepareSchema = z.object({
  publicKey: z.string().min(40).max(100),
  to: suiAddr,
  asset: z.enum(['SUI', 'USDC']),
  amount: z.string().regex(/^\d{1,12}(\.\d{1,9})?$/),
  /** The Klyro wallet: send from its Sui account ('shared'), or move what is left at an earlier address into it ('legacy'). */
  wallet: z.string().regex(/^C[A-Z2-7]{55}$/).optional(),
  from: z.enum(['shared', 'legacy']).optional(),
  /** With 'legacy': the earlier address (default: this passkey's own address). */
  fromAddress: suiAddr.optional(),
})
const swapSchema = z.object({
  publicKey: z.string().min(40).max(100),
  wallet: z.string().regex(/^C[A-Z2-7]{55}$/),
  from: z.enum(['SUI', 'USDC']),
  amount: z.string().regex(/^\d{1,12}(\.\d{1,9})?$/),
  minOut: z.string().regex(/^\d{1,12}(\.\d{1,9})?$/),
  // Apps from before 2026-12-27 refuse a transaction that checks its own minimum, and don't send this.
  guard: z.boolean().default(false),
})
const linkSchema = z.object({
  publicKey: z.string().min(40).max(100),
  /** The address of the link's key. The key itself is never sent. */
  key: suiAddr,
  asset: z.enum(['SUI', 'USDC']),
  amount: z.string().regex(/^\d{1,12}(\.\d{1,9})?$/),
  note: z.string().max(80).optional(),
})
const linkKey = (key: string) => {
  const k = suiAddr.safeParse(key)
  if (!k.success) throw bad('That is not a claim link.')
  return k.data
}
/** SUI of gas a link costs Klyro at most, making it and opening it. */
const LINK_GAS_SUI = 0.005
type Risk = { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }
const quoteSchema = z.object({ from: z.enum(['SUI', 'USDC']), amount: z.string().regex(/^\d{1,12}(\.\d{1,9})?$/), slippageBps: z.number().int().min(10).max(500).default(50) })
const places = (a: 'SUI' | 'USDC') => (a === 'SUI' ? 9 : 6)
const submitSchema = z.object({ id: z.string().max(64), publicKey: z.string().min(40).max(100), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) })

/** Sui sends from a passkey address, gas paid by Klyro's sponsor. Prepare, then submit the signed bytes. */
@Injectable()
export class SuiService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private net() {
    const n = suiNet(this.ctx)
    if (!n) throw unavailable('Sui is not enabled on this deployment.', 'not_configured')
    return n
  }

  config() {
    const n = suiNet(this.ctx)
    return n ? { enabled: true, network: n.name, sponsor: n.sponsor.toSuiAddress(), usdc: n.usdc } : { enabled: false }
  }

  /** The wallet's shared Sui account: address, members, balances, and anything left at the old address. */
  async home(wallet: string) {
    const n = this.net()
    const h = await suiHomeView(this.ctx, n, wallet)
    if (!h) throw bad('That wallet has no passkeys on Stellar.')
    return { network: n.name, ...h }
  }

  /** Guardian rescue: the ward asks; each guardian reads it and signs (see sui/rescue). */
  async rescue(ward: string, body: Reader) {
    const n = this.net()
    await assertChainEnabled(this.ctx, 'sui', n.name)
    const i = body(z.object({ from: suiAddr, asset: z.enum(['SUI', 'USDC']) }))
    return createRescue(this.ctx, n, ward, i.from, i.asset)
  }

  getRescue(id: string) {
    return getRescue(this.ctx, this.net(), id)
  }

  async signRescue(guardian: string, id: string, body: Reader) {
    const n = this.net()
    await assertChainEnabled(this.ctx, 'sui', n.name)
    const i = body(z.object({ publicKey: z.string().min(40).max(100), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    return signRescue(this.ctx, n, guardian, id, i)
  }

  /** A price for SUI ⇄ USDC on DeepBook, after Klyro's fee, with the least the swap may return. */
  async swapQuote(body: Reader) {
    const n = this.net()
    const i = body(quoteSchema)
    const units = toUnits(i.amount, places(i.from))
    // Same fee as the swap itself: the percentage, but never under the gas floor.
    const usd = i.from === 'USDC' ? 1 : await usdPrice(this.ctx, 'sui')
    if (usd === null) throw unavailable('Prices are unavailable, so the Sui fee can’t be worked out. Try again in a minute.', 'no_price')
    const floor = toUnits((this.ctx.cfg.EVM_FEE_MIN_USD / usd).toFixed(places(i.from)), places(i.from))
    const bps = (units * BigInt(this.ctx.cfg.SUI_SWAP_FEE_BPS)) / 10_000n
    const fee = bps > floor ? bps : floor
    const out = units > fee ? await quoteSuiSwap(n, i.from, units - fee) : 0n
    if (out <= 0n) throw new ApiError(422, 'no_route', 'The smallest swap on Sui is about 1 SUI (or the same value in USDC).')
    const to = i.from === 'SUI' ? 'USDC' : 'SUI'
    const min = (out * BigInt(10_000 - i.slippageBps)) / 10_000n
    return { amountOut: fromUnits(out, places(to)), minOut: fromUnits(min, places(to)), price: Number(fromUnits(out, places(to))) / Number(fromUnits(units - fee, places(i.from))), fee: fromUnits(fee, places(i.from)), feeBps: this.ctx.cfg.SUI_SWAP_FEE_BPS, network: n.name }
  }

  /** Builds and dry-runs a swap from the wallet's Sui account. Submitted like a send. */
  async swapPrepare(req: Request) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = parseBody(req, swapSchema)
    const h = await suiHome(ctx, n, i.wallet)
    if (!h) throw bad('That wallet has no passkeys on Stellar.')
    if (!h.plan.devices.includes(compressedB64(decodeB64(i.publicKey)))) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
    const to = i.from === 'SUI' ? 'USDC' : 'SUI'
    const units = toUnits(i.amount, places(i.from))
    const minOut = toUnits(i.minOut, places(to))
    if (units <= 0n || minOut <= 0n) throw bad('Enter an amount.')
    // The fee also pays for the gas Klyro fronts: never less than EVM_FEE_MIN_USD, so a small swap cannot cost Klyro money.
    const swapUsd = i.from === 'USDC' ? 1 : await usdPrice(ctx, 'sui')
    if (swapUsd === null) throw unavailable('Prices are unavailable, so the Sui fee can’t be worked out. Try again in a minute.', 'no_price')
    const floor = toUnits((ctx.cfg.EVM_FEE_MIN_USD / swapUsd).toFixed(places(i.from)), places(i.from))
    const bpsFee = (units * BigInt(ctx.cfg.SUI_SWAP_FEE_BPS)) / 10_000n
    const fee = bpsFee > floor ? bpsFee : floor
    const feeTo = ctx.cfg.SUI_FEE_COLLECTOR ?? n.sponsor.toSuiAddress()
    const f = fromUnits(fee, places(i.from))
    const preview = { title: `Swap ${i.amount} ${i.from} for ${to}`, summary: `You get at least ${i.minOut} ${to} on Sui (DeepBook). Fee: ${f} ${i.from}, which includes the network gas.`, network: `sui-${n.name}`, risks: [] as { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[], effects: [] as { asset: string; delta: string }[], feePaidBy: 'you' }
    const refused = (explain: string) => {
      preview.risks.push({ level: 'block', code: 'simulation', title: 'The network would refuse this', explain })
      return { id: null, challenge: null, preview, blocked: true }
    }
    // The device refuses a swap fee above 1%: a swap too small to carry the gas fee is turned down here instead.
    if (fee * 100n > units) return refused(`This swap is too small to cover its network fee (${f} ${i.from}). Swap at least ${fromUnits(fee * 100n, places(i.from))} ${i.from}.`)
    const bytes = await buildSuiSwap(n, h.address, { from: i.from, amount: units, fee, feeTo, minOut, guard: i.guard }).catch((e: unknown) => {
      if (e instanceof ApiError) throw e
      return String((e as Error).message).slice(0, 200)
    })
    if (typeof bytes === 'string') return refused('The price moved, or the amount is below the smallest swap DeepBook takes. Try again with a little more.')
    const dry = await n.client.simulateTransaction({ transaction: bytes, include: { balanceChanges: true } })
    if (dry.$kind !== 'Transaction' || !dry.Transaction.status.success) return refused('The price moved, or the amount is too small. Try again.')
    // The pool calls a swap too small to trade a success: never let that be signed, whatever the app.
    const bought = (dry.Transaction.balanceChanges ?? []).filter((b) => normalizeSuiAddress(b.address) === normalizeSuiAddress(h.address) && sameType(b.coinType, to === 'SUI' ? COIN.SUI.type : n.usdc)).reduce((a, b) => a + BigInt(b.amount), 0n)
    if (bought < minOut) return refused('The amount is below the smallest swap DeepBook takes, so nothing would be swapped. Try a little more.')
    preview.effects = (dry.Transaction.balanceChanges ?? [])
      .filter((b) => normalizeSuiAddress(b.address) === normalizeSuiAddress(h.address))
      .map((b) => (sameType(b.coinType, COIN.SUI.type) ? { asset: 'SUI', delta: fromUnits(BigInt(b.amount), 9) } : { asset: sameType(b.coinType, n.usdc) ? 'USDC' : b.coinType.split('::').pop()!, delta: fromUnits(BigInt(b.amount), 6) }))
    const id = randomToken(16)
    const challenge = challengeFor(bytes)
    const request = { kind: 'swap' as const, publicKey: i.publicKey, wallet: i.wallet, from: i.from, amount: i.amount, minOut: i.minOut, fee: { to: feeTo, units: fee.toString() } }
    await ctx.redis.set(`sui:prep:${id}`, JSON.stringify({ bytes: toBase64(bytes), sender: h.address, challenge: b64url(challenge), request: { ...request, asset: i.from }, preview, plan: h.plan }), 'EX', 120)
    return { id, challenge: b64url(challenge), txBytes: toBase64(bytes), preview, blocked: false, plan: h.plan, sender: h.address, fee: request.fee }
  }

  /**
   * Money as a link: `asset` from the wallet's Sui account goes into a one-time link for `key`, whose secret stays on the person's
   * device. Klyro's fee is the gas of making it and of opening it.
   */
  async linkPrepare(wallet: string, body: Reader) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = body(linkSchema)
    const { h } = await this.signer(n, wallet, i.publicKey)
    const units = toUnits(i.amount, places(i.asset))
    if (units <= 0n) throw bad('Enter an amount.')
    const preview = { title: `Make a ${i.amount} ${i.asset} link`, summary: '', network: `sui-${n.name}`, risks: [] as Risk[], effects: [] as { asset: string; delta: string }[], feePaidBy: 'klyro' as 'klyro' | 'you' }
    const blocked = (code: string, title: string, explain: string) => (preview.risks.push({ level: 'block', code, title, explain }), { id: null, challenge: null, preview, blocked: true })
    const night = await nightRisk(ctx, wallet, { cents: () => centsOf(ctx, i.amount, i.asset === 'SUI' ? 'sui' : null) })
    if (night) preview.risks.push(night)
    if (night?.level === 'block') return { id: null, challenge: null, preview, blocked: true }
    const suiUsd = await usdPrice(ctx, 'sui')
    if (suiUsd === null) throw unavailable('Prices are unavailable, so the Sui fee can’t be worked out. Try again in a minute.', 'no_price')
    // Making a link costs about 0.004 SUI after the storage refund; opening it gives gas back. LINK_GAS leaves room.
    const usd = Math.max(ctx.cfg.EVM_FEE_MIN_USD, LINK_GAS_SUI * suiUsd * (1 + ctx.cfg.EVM_FEE_MARKUP_BPS / 10_000))
    const fee = { to: ctx.cfg.SUI_FEE_COLLECTOR ?? n.sponsor.toSuiAddress(), amount: i.asset === 'SUI' ? toUnits((usd / suiUsd).toFixed(9), 9) : toUnits(usd.toFixed(6), 6) }
    const have = toUnits((await balances(n, h.address))[i.asset] ?? '0', places(i.asset))
    if (have < units + fee.amount) return blocked('balance', `Not enough ${i.asset}`, `This needs ${fromUnits(units + fee.amount, places(i.asset))} ${i.asset} with the fee. The account holds ${fromUnits(have, places(i.asset))}.`)
    preview.summary = `The first person to open the link gets ${i.amount} ${i.asset} on Sui. Until then you can take it back. Fee: ${fromUnits(fee.amount, places(i.asset))} ${i.asset} (about $${usd.toFixed(usd < 0.1 ? 3 : 2)}).`
    const bytes = await buildLink(n, h.address, i.key, i.asset, units, fee)
    const dry = await this.dryRun(n, bytes, h.address)
    if (!dry.effects) return blocked('simulation', 'The network would refuse this', dry.why)
    preview.effects = dry.effects
    await keepLink(ctx, { key: i.key, wallet, sender: h.address, network: n.name, asset: i.asset, amount: i.amount, note: i.note?.trim() || null })
    const request = { kind: 'link' as const, link: i.key, publicKey: i.publicKey, wallet, to: i.key, asset: i.asset, amount: i.amount, fee: { to: fee.to, units: fee.amount.toString() } }
    return { ...(await this.keep(bytes, h.address, h.plan, request, preview)), fee: request.fee }
  }

  /** Takes an unclaimed link's money back into the wallet's Sui account. Signed by the account that made it, even an earlier one. */
  async linkCancel(wallet: string, key: string, body: Reader) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = body(z.object({ publicKey: z.string().min(40).max(100) }))
    const row = await findLink(ctx, n, linkKey(key))
    if (!row || row.wallet !== wallet) throw new ApiError(404, 'not_found', 'That link is not yours.')
    const { link, bag } = await settleLink(ctx, n, row)
    if (link.status === 'claimed') throw new ApiError(409, 'claimed', 'Someone already claimed this link, so there is nothing to take back.')
    if (!bag) throw new ApiError(409, 'cancelled', 'This link is already closed.')
    const { h, me } = await this.signer(n, wallet, i.publicKey)
    const from = h.address === link.sender ? { address: h.address, plan: h.plan } : h.earlier.find((e) => e.address === link.sender)
    if (!from?.plan?.devices.includes(me)) throw new ApiError(403, 'forbidden', 'This device was added after the link was made, so it can’t cancel it. Use the device that made it.')
    const preview = { title: `Cancel the ${link.amount} ${link.asset} link`, summary: 'Nobody can claim it after this. The money goes back to your Sui account. Klyro pays the gas.', network: `sui-${n.name}`, risks: [] as Risk[], effects: [] as { asset: string; delta: string }[], feePaidBy: 'klyro' as const }
    const bytes = await buildClaim(n, link.key, bag, h.address, { sender: from.address })
    const request = { kind: 'unlink' as const, link: link.key, publicKey: i.publicKey, wallet, to: h.address, asset: link.asset, amount: link.amount }
    return { ...(await this.keep(bytes, from.address, from.plan, request, preview)), to: h.address }
  }

  /** Keeps the wallet's Sui address after its devices changed: one step of it, for a device that signs there now. `done` when nothing is out of date. */
  async keepAddress(wallet: string, body: Reader) {
    const n = this.net()
    await assertChainEnabled(this.ctx, 'sui', n.name)
    const i = body(z.object({ publicKey: z.string().min(40).max(100) }))
    await assertNotLocked(this.ctx, wallet)
    const h = await suiHome(this.ctx, n, wallet)
    if (!h) throw bad('That wallet has no passkeys on Stellar.')
    const me = compressedB64(decodeB64(i.publicKey))
    if (!h.now.devices.includes(me)) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
    const p = await prepareKeep(this.ctx, n, h, me)
    if (!p) return { done: true as const, id: null, challenge: null, blocked: false }
    if (p.blocked) return { id: null, challenge: null, blocked: true, preview: p.preview }
    const fee = { to: p.fee.to, units: p.fee.amount.toString() }
    const request = { kind: 'keep' as const, publicKey: i.publicKey, wallet, asset: p.fee.asset, amount: p.preview.fee.amount, signer: p.signer, code: p.code, fee }
    return { ...(await this.keep(p.bytes, p.address, p.plan!, request, p.preview)), fee, asset: p.fee.asset, signer: p.signer, code: p.code }
  }

  /** One step of naming the recovery code on the wallet's Sui address (`owner`), or taking it off (null). */
  async coverWithCode(wallet: string, body: Reader) {
    const n = this.net()
    await assertChainEnabled(this.ctx, 'sui', n.name)
    const i = body(z.object({ publicKey: z.string().min(40).max(100), owner: suiAddr.nullable() }))
    await assertNotLocked(this.ctx, wallet)
    const { h } = await this.signer(n, wallet, i.publicKey)
    const owner = i.owner?.toLowerCase() ?? null
    if (owner && !(await this.ctx.db.query('select 1 from recovery_vaults where wallet = $1 and sui_owner = $2', [wallet, owner])).rowCount) throw bad('That is not your current recovery code.')
    const p = await prepareCode(this.ctx, n, h, owner)
    if (!p) return { done: true as const, id: null, challenge: null, blocked: false }
    if (p.blocked) return { id: null, challenge: null, blocked: true, preview: p.preview }
    const fee = { to: p.fee.to, units: p.fee.amount.toString() }
    const request = { kind: 'keep' as const, publicKey: i.publicKey, wallet, asset: p.fee.asset, amount: p.preview.fee.amount, signer: p.signer, code: p.code, fee }
    return { ...(await this.keep(p.bytes, p.address, p.plan, request, p.preview)), fee, asset: p.fee.asset, signer: p.signer, code: p.code }
  }

  links(wallet: string) {
    return linksOf(this.ctx, this.net(), wallet)
  }

  link(key: string) {
    return publicLink(this.ctx, this.net(), linkKey(key))
  }

  async claimPrepare(key: string, body: Reader) {
    const n = this.net()
    await assertChainEnabled(this.ctx, 'sui', n.name)
    return prepareClaim(this.ctx, n, linkKey(key), body(z.object({ to: suiAddr })).to)
  }

  async claimSubmit(key: string, body: Reader) {
    const n = this.net()
    await assertChainEnabled(this.ctx, 'sui', n.name)
    const i = body(z.object({ id: z.string().max(64), signature: b64Field }))
    return submitClaim(this.ctx, n, linkKey(key), i.id, i.signature)
  }

  /** The wallet's Sui account, when this passkey is one of its keys. */
  private async signer(n: SuiNet, wallet: string, publicKey: string) {
    const h = await suiHome(this.ctx, n, wallet)
    if (!h) throw bad('That wallet has no passkeys on Stellar.')
    const me = compressedB64(decodeB64(publicKey))
    if (!h.plan.devices.includes(me)) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
    return { h, me }
  }

  /** What Sui says this would do to `who`, or why it would refuse it. */
  private async dryRun(n: SuiNet, bytes: Uint8Array, who: string): Promise<{ effects: { asset: string; delta: string }[]; why?: undefined } | { why: string; effects?: undefined }> {
    const dry = await n.client.simulateTransaction({ transaction: bytes, include: { balanceChanges: true } })
    if (dry.$kind !== 'Transaction' || !dry.Transaction.status.success) {
      const st = dry.Transaction?.status ?? dry.FailedTransaction?.status
      return { why: st && !st.success ? st.error.message : 'Simulation failed.' }
    }
    return {
      effects: (dry.Transaction.balanceChanges ?? [])
        .filter((b) => normalizeSuiAddress(b.address) === normalizeSuiAddress(who))
        .map((b) => ({ asset: sameType(b.coinType, COIN.SUI.type) ? 'SUI' : sameType(b.coinType, n.usdc) ? 'USDC' : b.coinType.split('::').pop()!, delta: fromUnits(BigInt(b.amount), sameType(b.coinType, COIN.SUI.type) ? 9 : 6) })),
    }
  }

  /** Holds a built transaction for two minutes, for the passkey to sign here or on the phone. */
  private async keep(bytes: Uint8Array, sender: string, plan: SuiPlan, request: object, preview: object) {
    const id = randomToken(16)
    const challenge = b64url(challengeFor(bytes))
    await this.ctx.redis.set(`sui:prep:${id}`, JSON.stringify({ bytes: toBase64(bytes), sender, challenge, request, preview, plan }), 'EX', 120)
    return { id, challenge, txBytes: toBase64(bytes), preview, blocked: false, plan, sender }
  }

  async account(q: z.infer<typeof accountQuery>) {
    const address = suiAddress(decodeB64(q.publicKey))
    return { address, balances: await balances(this.net(), address) }
  }

  /** The body is read after the network check, so a disabled deployment says so first. */
  async prepare(req: Request) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = parseBody(req, prepareSchema)
    const mine = decodeB64(i.publicKey)
    // The account: sent from its multisig address by one of its devices. Moving out of an earlier
    // address: only into the wallet's current account, signed by one of that address's devices.
    let plan: SuiPlan | null = null
    let sender = suiAddress(mine)
    if (i.wallet) {
      const h = await suiHome(ctx, n, i.wallet)
      if (!h) throw bad('That wallet has no passkeys on Stellar.')
      const me = compressedB64(mine)
      if (i.from === 'legacy') {
        if (i.to.toLowerCase() !== h.address.toLowerCase()) throw bad('Funds at an earlier Sui address can only move to your Sui account.')
        const from = i.fromAddress ? h.earlier.find((e) => e.address.toLowerCase() === i.fromAddress!.toLowerCase()) : null
        if (i.fromAddress && !from) throw bad('That is not one of your earlier Sui addresses.')
        if (from?.plan) {
          if (!from.plan.devices.includes(me)) throw new ApiError(403, 'forbidden', 'This passkey cannot move funds from that address. Your guardians can.')
          plan = from.plan
          sender = from.address
        }
      } else {
        if (!h.plan.devices.includes(me)) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
        plan = h.plan
        sender = h.address
      }
    }
    const risks: { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[] = []
    if (i.to.toLowerCase() === sender.toLowerCase()) risks.push({ level: 'block', code: 'self', title: 'Sending to yourself', explain: 'The recipient is this same account.' })
    const units = toUnits(i.amount, i.asset === 'SUI' ? 9 : 6)
    if (units <= 0n) throw bad('Enter an amount.')
    const bal = await balances(n, sender)
    if (toUnits(bal[i.asset], i.asset === 'SUI' ? 9 : 6) < units) risks.push({ level: 'block', code: 'balance', title: `Not enough ${i.asset}`, explain: `The account holds ${bal[i.asset]} ${i.asset}.` })
    if (i.wallet && i.from !== 'legacy') {
      const night = await nightRisk(ctx, i.wallet, { cents: () => centsOf(ctx, i.amount, i.asset === 'SUI' ? 'sui' : null) })
      if (night) risks.push(night)
    }
    const preview = { title: `Send ${i.amount} ${i.asset}`, summary: `You're sending ${i.amount} ${i.asset} to ${i.to.slice(0, 6)}…${i.to.slice(-4)} on Sui ${n.name}. Klyro pays the gas.`, network: `sui-${n.name}`, risks, effects: [] as { asset: string; delta: string }[], feePaidBy: 'Klyro' }
    if (risks.some((x) => x.level === 'block')) return ({ id: null, challenge: null, preview, blocked: true })
    // Klyro's fee on a send (not on recovery moves): the gas Klyro fronts, measured by a dry run, plus
    // EVM_FEE_MARKUP_BPS, at least EVM_FEE_MIN_USD, in the asset sent and inside the same transaction.
    let fee: { to: string; amount: bigint; usd: number } | undefined
    // Klyro's percentage, when this pays one of the wallet's own bridge orders.
    let cut = 0n
    if (i.from !== 'legacy') {
      const probe = await buildTransfer(n, sender, i.to, i.asset, units)
      if (!selfPaid(probe, sender)) {
        const dry0 = await n.client.simulateTransaction({ transaction: probe, include: { effects: true } })
        const g = dry0.Transaction?.effects?.gasUsed
        const gasMist = g ? BigInt(g.computationCost) + BigInt(g.storageCost) - BigInt(g.storageRebate) : 3_000_000n
        const suiUsd = await usdPrice(ctx, 'sui')
        if (suiUsd === null) throw unavailable('Prices are unavailable, so the Sui fee can’t be worked out. Try again in a minute.', 'no_price')
        const usd = Math.max(ctx.cfg.EVM_FEE_MIN_USD, (Number(gasMist > 0n ? gasMist : 0n) / 1e9) * suiUsd * (1 + ctx.cfg.EVM_FEE_MARKUP_BPS / 10_000))
        const amount = i.asset === 'SUI' ? toUnits((usd / suiUsd).toFixed(9), 9) : toUnits(usd.toFixed(6), 6)
        if (i.wallet && (await paysBridge(ctx, i.wallet, i.to, i.asset))) cut = walletBridgeFee(ctx, units)
        const cutUsd = (Number(cut) / 10 ** places(i.asset)) * (i.asset === 'SUI' ? suiUsd : 1)
        fee = { to: ctx.cfg.SUI_FEE_COLLECTOR ?? n.sponsor.toSuiAddress(), amount: amount + cut, usd: usd + cutUsd }
        const have = toUnits(bal[i.asset], i.asset === 'SUI' ? 9 : 6)
        if (have < units + fee.amount) {
          preview.risks.push({ level: 'block', code: 'balance', title: `Not enough ${i.asset} for the fee`, explain: `The send plus Klyro's ${fromUnits(fee.amount, i.asset === 'SUI' ? 9 : 6)} ${i.asset} fee is more than the ${bal[i.asset]} ${i.asset} this account holds. ${have > fee.amount ? `Send at most ${fromUnits(have - fee.amount, i.asset === 'SUI' ? 9 : 6)} ${i.asset}.` : 'That is less than the fee.'}` })
          return { id: null, challenge: null, preview, blocked: true }
        }
      }
    }
    const bytes = await buildTransfer(n, sender, i.to, i.asset, units, fee ? { fee } : {})
    if (fee) {
      const f = fromUnits(fee.amount, i.asset === 'SUI' ? 9 : 6)
      preview.summary = preview.summary.replace('Klyro pays the gas.', `Fee: ${f} ${i.asset} (about $${fee.usd.toFixed(fee.usd < 0.1 ? 3 : 2)}), paid in this transaction.${cut > 0n ? ` It includes Klyro's ${ctx.cfg.STELLAR_BRIDGE_FEE_BPS / 100}% for moving it to another network.` : ''}`)
      ;(preview as Record<string, unknown>).fee = { amount: f, units: fee.amount.toString(), asset: i.asset, usd: Number(fee.usd.toFixed(4)), to: fee.to }
      preview.feePaidBy = 'you'
    }
    if (selfPaid(bytes, sender)) {
      preview.summary = preview.summary.replace('Klyro pays the gas.', 'Klyro cannot front the gas right now, so this account pays it: at most 0.01 SUI.')
      preview.feePaidBy = 'you'
    }
    // No fee line replaced it (legacy account): say what is true instead of "Klyro pays".
    preview.summary = preview.summary.replace('Klyro pays the gas.', 'Network gas applies.')
    // A real dry run: the balance changes the network reports, not ones we infer.
    const dry = await n.client.simulateTransaction({ transaction: bytes, include: { balanceChanges: true } })
    if (dry.$kind !== 'Transaction' || !dry.Transaction.status.success) {
      const st = dry.Transaction?.status ?? dry.FailedTransaction?.status
      preview.risks.push({ level: 'block', code: 'simulation', title: 'The network would refuse this', explain: st && !st.success ? st.error.message : 'Simulation failed.' })
      return ({ id: null, challenge: null, preview, blocked: true })
    }
    preview.effects = (dry.Transaction.balanceChanges ?? [])
      .filter((b) => normalizeSuiAddress(b.address) === normalizeSuiAddress(sender))
      .map((b) => ({ asset: sameType(b.coinType, COIN.SUI.type) ? 'SUI' : sameType(b.coinType, n.usdc) ? 'USDC' : b.coinType.split('::').pop()!, delta: fromUnits(BigInt(b.amount), sameType(b.coinType, COIN.SUI.type) ? 9 : 6) }))
    const id = randomToken(16)
    const challenge = challengeFor(bytes)
    await ctx.redis.set(`sui:prep:${id}`, JSON.stringify({ bytes: toBase64(bytes), sender, challenge: b64url(challenge), request: { publicKey: i.publicKey, to: i.to, asset: i.asset, amount: i.amount, wallet: i.wallet, from: i.from, fromAddress: i.fromAddress, ...(fee ? { fee: { to: fee.to, units: fee.amount.toString() } } : {}) }, preview, plan }), 'EX', 300)
    // `txBytes` lets the client recompute the challenge and check the transfer before signing (T-1).
    return ({ id, challenge: b64url(challenge), txBytes: toBase64(bytes), preview, blocked: false, plan, sender, ...(fee ? { fee: { to: fee.to, units: fee.amount.toString() } } : {}) })
  }

  async submit(req: Request) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = parseBody(req, submitSchema)
    const raw = await ctx.redis.getdel(`sui:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { bytes: string; sender: string; challenge: string; plan?: SuiPlan | null; request?: { kind?: 'swap' | 'link' | 'unlink' | 'keep'; signer?: string | null; link?: string; from?: string; wallet?: string; to?: string; asset: string; amount: string } }
    const key = decodeB64(i.publicKey)
    const compressed = key.length === 33 ? key : p256.Point.fromHex(Buffer.from(key).toString('hex')).toBytes(true)
    const ms = prep.plan ? planMultisig(prep.plan) : null
    if (ms) {
      // An address kept from before is signed for by the account its aliases name on Sui.
      if (ms.address !== prep.sender && !(await aliasesOf(n, prep.sender))?.includes(ms.address)) throw bad('That account does not sign for this address.')
      if (!ms.devices.some((k) => Buffer.from(k).equals(Buffer.from(compressed)))) throw bad('That passkey is not one of the account’s keys.')
    } else if (suiAddress(compressed) !== prep.sender) throw bad('That passkey is not the sender.')
    const a = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    const v = verifyAssertion(a, { publicKey: compressed, challenge: decodeB64(prep.challenge), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
    if (!v.ok) throw new ApiError(401, 'unauthorized', `The passkey signature was refused: ${v.reason}.`)
    const bytes = decodeB64(prep.bytes)
    const own = passkeySignature(compressed, a.authenticatorData, a.clientDataJSON, normalizeSignature(a.signature)!)
    // A multisig account: one device's passkey signature, wrapped as the multisig's (a device's weight meets the threshold).
    const userSig = ms ? ms.publicKey.combinePartialSignatures([own]) : own
    const signatures = selfPaid(bytes, prep.sender) ? [userSig] : [userSig, (await n.sponsor.signTransaction(bytes)).signature]
    const q = prep.request
    // A swap, or a move from an earlier address of the same wallet, takes nothing out of it.
    const giveBack = q?.wallet && q.kind !== 'swap' && q.kind !== 'unlink' && q.kind !== 'keep' && q.from !== 'legacy' ? await takeNight(ctx, q.wallet, { cents: () => centsOf(ctx, q.amount, q.asset === 'SUI' ? 'sui' : null) }) : null
    const res = await n.client.executeTransaction({ transaction: bytes, signatures })
    const sent = res.Transaction ?? res.FailedTransaction!
    if (q?.kind === 'keep') await event(ctx, { address: q.wallet!, kind: 'device', title: q.signer ? 'Devices updated on Sui' : 'Sui address made ready to keep', txHash: sent.digest, status: res.$kind === 'Transaction' && sent.status.success ? 'confirmed' : 'failed' }).catch(() => {})
    else await chainEvent(ctx, { chain: 'sui', network: n.name, wallet: q?.wallet ?? prep.sender, from: prep.sender, to: q?.kind === 'unlink' ? undefined : q?.to, asset: q?.asset, amount: q?.amount, txHash: sent.digest, status: res.$kind === 'Transaction' && sent.status.success ? 'confirmed' : 'failed' })
    const t = res.Transaction ?? res.FailedTransaction!
    if (res.$kind !== 'Transaction' || !t.status.success) {
      const why = !t.status.success ? t.status.error.message : 'Sui refused the transaction.'
      await giveBack?.()
      await settleApproval(ctx, i.id, { status: 'failed', error: why })
      throw new ApiError(422, 'refused', why)
    }
    await n.client.waitForTransaction({ digest: t.digest })
    // Sui already holds the money: a miss here is put right the next time the link is read.
    if (q?.link) await (q.kind === 'link' ? linkMade(ctx, q.link) : linkCancelled(ctx, q.link, t.digest)).catch((e: Error) => ctx.log.warn({ link: q.link, err: e.message }, 'sui link not updated'))
    if (!selfPaid(bytes, prep.sender)) await countOp(ctx, 'sui')
    const result = { digest: t.digest, explorer: `https://suiscan.xyz/${n.name}/tx/${t.digest}` }
    // Approved on a phone for a computer: the computer learns the outcome from the approval.
    await settleApproval(ctx, i.id, { status: 'approved', result })
    return result
  }

  /**
   * A computer asks the phone to approve a prepared Sui transfer, filed with the wallet's other
   * approvals so the phone's inbox finds it. The phone gets what the computer asked for and the bytes
   * the server built, and checks them itself before its passkey signs (verify-sui).
   */
  async approval(wallet: string, ua: string | undefined, body: Reader) {
    const ctx = this.ctx
    const n = this.net()
    await assertChainEnabled(ctx, 'sui', n.name)
    const i = body(z.object({ prepId: z.string().max(64) }))
    const key = `sui:prep:${i.prepId}`
    const raw = await ctx.redis.get(key)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { bytes: string; sender: string; challenge: string; request?: unknown; preview?: unknown; plan?: SuiPlan | null }
    if (!prep.request) throw bad('This request cannot be approved on a phone. Review it again.', 'expired')
    // Only this wallet's own Sui account, or an earlier one while its funds move over.
    const h = await suiHome(ctx, n, wallet)
    const own = h ? [h.address, ...h.earlier.map((e) => e.address)].map((x) => x.toLowerCase()) : []
    if (!own.includes(prep.sender.toLowerCase())) throw new ApiError(403, 'forbidden', 'That Sui account is not this wallet’s.')
    const id = randomToken(12)
    const ttl = Math.max(60, await ctx.redis.ttl(key))
    const device = describeAgent(ua ?? '')
    const a = {
      address: wallet,
      prepId: i.prepId,
      kind: 'sui',
      status: 'pending',
      device,
      at: Date.now(),
      preview: prep.preview ?? null,
      payload: prep.challenge,
      validUntil: 0,
      parts: [{ network: 'sui', id: i.prepId, payload: prep.challenge, txBytes: prep.bytes, request: prep.request, plan: prep.plan ?? null, sender: prep.sender }],
    }
    await ctx.redis.set(approvalKey(id), JSON.stringify(a), 'EX', ttl)
    await ctx.redis.set(`st:appr:prep:${i.prepId}`, id, 'EX', ttl)
    await ctx.redis.zadd(`st:appr:list:${wallet}`, Date.now(), id)
    await ctx.redis.expire(`st:appr:list:${wallet}`, 600)
    const title = (prep.preview as { title?: string } | undefined)?.title ?? 'A Sui transfer'
    await pushTo(ctx, wallet, { title: 'Approve in Klyro', body: `${title} on Sui, from ${device}. Tap to review.`, url: `/app?approve=${id}`, tag: `approve-${id}`, ttl })
    return { id, expiresIn: ttl }
  }
}

/** True when the sender pays its own gas (Klyro's sponsor was empty when the transfer was built). */
function selfPaid(bytes: Uint8Array, sender: string) {
  const owner = Transaction.from(bytes).getData().gasData.owner
  return !!owner && normalizeSuiAddress(owner) === normalizeSuiAddress(sender)
}
