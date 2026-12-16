import { Injectable } from '@nestjs/common'
import { chainEvent } from './chain-events'
import type { Request } from 'express'
import { p256 } from '@noble/curves/nist.js'
import { formatUnits, getAddress, isAddress, parseUnits, type Hex } from 'viem'
import { cctpBurnCalls } from '@klyro/sdk/verify/evm'
import { burnOff, burnsOf, recordBurn } from './cctp/evm-burn'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { parseBody } from '../decorators/params.decorator'
import { b64Field } from '../dtos/common.dto'
import { ApiError, bad, unavailable } from '../exception/errors'
import {
  balancesOn,
  buildOperation,
  expectedGas,
  evmNet,
  evmNets,
  ownerOf,
  ownersOn,
  ownerSync,
  paymasterDeposit,
  publicClient,
  sponsor,
  submitOperation,
  transferCall,
  walletAddressOf,
  walletSignature,
  type EvmNet,
  type Op06,
} from '../gateway/evm-wallet'
import { decodeB64, randomToken } from '../utils/encoding'
import { normalizeSignature, verifyAssertion } from './auth/webauthn'
import { identityOf } from './identity.service'
import { countOp } from './treasury/volume'
import { usdPrice } from '../gateway/market'
import { stellarNet } from './stellar/net'
import { readAccount } from './stellar/state'

const amount = z.string().regex(/^\d{1,15}(\.\d{1,18})?$/)
const prepareSchema = z.object({
  wallet: z.string().regex(/^C[A-Z2-7]{55}$/),
  publicKey: z.string().min(40).max(100),
  network: z.string().max(20),
  // Not needed for a burn to Stellar, which only ever goes to the caller's own account.
  to: z.string().refine(isAddress, 'must be a 0x address').optional(),
  asset: z.enum(['native', 'USDC']),
  amount,
  burn: z.object({ recipient: z.string().regex(/^C[A-Z2-7]{55}$/) }).optional(),
})
const submitSchema = z.object({ id: z.string().max(64), publicKey: z.string().min(40).max(100), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) })

/** bigint ⇄ string for Redis and JSON. */
const opOut = (op: Op06) => Object.fromEntries(Object.entries(op).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])) as Record<keyof Op06, string>
const opIn = (o: Record<keyof Op06, string>): Op06 => ({ ...o, nonce: BigInt(o.nonce), callGasLimit: BigInt(o.callGasLimit), verificationGasLimit: BigInt(o.verificationGasLimit), preVerificationGas: BigInt(o.preVerificationGas), maxFeePerGas: BigInt(o.maxFeePerGas), maxPriorityFeePerGas: BigInt(o.maxPriorityFeePerGas) }) as Op06
const compressed = (k: Uint8Array) => (k.length === 33 ? k : p256.Point.fromHex(Buffer.from(k).toString('hex')).toBytes(true))
const sameKey = (a: Uint8Array, b: Uint8Array) => Buffer.from(compressed(a)).equals(Buffer.from(compressed(b)))
const today = () => new Date().toISOString().slice(0, 10)
/** '0.012300' → '0.0123' */
const trim = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s)
/** The max fee per gas an operation will carry (as buildOperation sets it). */
async function publicClientFees(n: EvmNet) {
  const f = await publicClient(n).estimateFeesPerGas()
  return ((f.maxFeePerGas ?? f.gasPrice ?? 0n) * 12n) / 10n
}

/**
 * The wallet's smart wallet on Ethereum, Base and Monad: one address everywhere, its passkeys (from
 * Stellar) as owners, gas paid by Klyro. Prepare builds and sponsors the operation; the device checks
 * and signs its hash with a passkey; submit verifies that and sends it.
 */
@Injectable()
export class EvmWalletService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  private on() {
    if (!this.ctx.cfg.EVM_WALLETS_ENABLED) throw unavailable('Ethereum, Base and Monad wallets are not enabled on this deployment.', 'not_configured')
    const sp = sponsor(this.ctx)
    if (!sp) throw unavailable('Klyro cannot pay gas on Ethereum, Base or Monad right now.', 'not_configured')
    return sp
  }

  /** The wallet's passkeys on Stellar, and the first one, whose wallet address this is. */
  private async keys(wallet: string) {
    const n = stellarNet(this.ctx)
    if (!n) throw unavailable('Stellar is not configured.', 'not_configured')
    const st = await readAccount(n, wallet)
    if (!st.passkeys.length) throw bad('That wallet has no passkeys on Stellar.')
    const passkeys = st.passkeys.map((k) => new Uint8Array(Buffer.from(k, 'base64')))
    // The address is fixed by the passkey the wallet was created with, even after it is replaced.
    const who = await identityOf(this.ctx, wallet)
    const first = who ? new Uint8Array(who.publicKey) : passkeys[0]
    return { passkeys, first, address: walletAddressOf(first) }
  }

  config() {
    const sp = this.ctx.cfg.EVM_WALLETS_ENABLED ? sponsor(this.ctx) : null
    return sp ? { enabled: true, paymaster: sp.paymaster, networks: evmNets(this.ctx).map((n) => ({ id: n.id, name: n.name, chainId: n.chain.id, native: n.native.symbol, usdc: n.usdc, explorer: n.explorer, toStellar: !burnOff(this.ctx, n.id, n.chain.id) })) } : { enabled: false }
  }

  /** Address, and per network: balances, whether it is deployed, and whether its owners match the wallet's passkeys. */
  async home(wallet: string) {
    const sp = this.on()
    const k = await this.keys(wallet)
    const want = k.passkeys.map(ownerOf).map((o) => o.toLowerCase())
    const networks = await Promise.all(
      evmNets(this.ctx).map(async (n) => {
        try {
          const [bal, owners, dep] = await Promise.all([balancesOn(n, k.address), ownersOn(n, k.address), paymasterDeposit(n, sp.paymaster)])
          const live = owners?.filter((o) => o !== '0x').map((o) => o.toLowerCase()) ?? null
          return {
            id: n.id,
            name: n.name,
            chainId: n.chain.id,
            deployed: owners !== null,
            inSync: live ? want.every((o) => live.includes(o)) && live.every((o) => want.includes(o)) : null,
            owners: live?.length ?? 0,
            balances: { [n.native.symbol]: formatUnits(bal.native, 18), USDC: formatUnits(bal.usdc, 6) },
            sponsored: dep !== null && dep > 0n,
            explorer: `${n.explorer}/address/${k.address}`,
          }
        } catch (e) {
          return { id: n.id, name: n.name, error: (e as Error).message.slice(0, 120) }
        }
      }),
    )
    return { address: getAddress(k.address), networks }
  }

  async prepare(req: Request) {
    const ctx = this.ctx
    const sp = this.on()
    const i = parseBody(req, prepareSchema)
    const n = evmNet(ctx, i.network)
    if (!n) throw bad('That network is not available.', 'network_mismatch')
    const k = await this.keys(i.wallet)
    const mine = decodeB64(i.publicKey)
    if (!k.passkeys.some((p) => sameKey(p, mine))) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
    const me = ownerOf(mine)
    const first = ownerOf(k.first)
    if (i.burn) {
      // USDC to this wallet's own Stellar account, burned through Circle. Anything else is refused here, and again on the phone.
      if (i.asset !== 'USDC') throw bad('Only USDC can be sent to Stellar this way.')
      if (i.burn.recipient !== i.wallet) throw bad('USDC can only be sent to your own Stellar account this way.')
      const off = burnOff(ctx, n.id, n.chain.id)
      if (off) throw unavailable(off, 'cctp_off')
    } else if (!i.to) throw bad('Enter who to send to.')
    const to = getAddress(i.burn ? k.address : i.to!)

    const owners = await ownersOn(n, k.address)
    // Who signs: an owner on-chain, or (before the wallet exists there) the passkey it is created with.
    const ownerIndex = owners ? owners.findIndex((o) => o.toLowerCase() === me.toLowerCase()) : me.toLowerCase() === first.toLowerCase() ? 0 : -1
    if (ownerIndex < 0) throw new ApiError(409, 'not_owner', `This device isn't on your ${n.name} wallet yet. Send once from the device you first set Klyro up on, and it adds this one.`)

    const risks: { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[] = []
    const symbol = i.asset === 'native' ? n.native.symbol : 'USDC'
    const decimals = i.asset === 'native' ? 18 : 6
    const units = parseUnits(i.amount, decimals)
    if (units <= 0n) throw bad('Enter an amount.')
    if (!i.burn && to.toLowerCase() === k.address.toLowerCase()) risks.push({ level: 'block', code: 'self', title: 'Sending to yourself', explain: 'The recipient is this same wallet.' })
    const bal = await balancesOn(n, k.address)
    const have = i.asset === 'native' ? bal.native : bal.usdc
    if (have < units) risks.push({ level: 'block', code: 'balance', title: `Not enough ${symbol}`, explain: `The wallet holds ${formatUnits(have, decimals)} ${symbol} on ${n.name}.` })
    const used = Number((await ctx.redis.get(`evm:ops:${i.wallet}:${n.id}:${today()}`)) ?? 0)
    if (used >= ctx.cfg.EVM_SPONSOR_DAILY_OPS) risks.push({ level: 'block', code: 'limit', title: 'Daily limit reached', explain: `A wallet can make ${ctx.cfg.EVM_SPONSOR_DAILY_OPS} ${n.name} transactions a day. Try again tomorrow.` })

    // Devices added or removed on Stellar since the last operation: brought in line in this one.
    const sync = ownerSync(k.address, owners ?? [first], k.passkeys.map(ownerOf), me)
    // Klyro fronts the network fee and is paid back inside the same operation, in the asset sent:
    // the expected network cost, marked up, never under the minimum. The first send also pays for the wallet's creation.
    const fees = await publicClientFees(n)
    const costWei = expectedGas(owners === null, sync.length + 2) * fees
    const nativeUsd = await usdPrice(ctx, n.native.gecko)
    if (nativeUsd === null) throw unavailable(`Prices are unavailable, so the ${n.name} fee can't be worked out. Try again in a minute.`, 'no_price')
    const costUsd = (Number(costWei) / 1e18) * nativeUsd
    const feeUsd = Math.max(ctx.cfg.EVM_FEE_MIN_USD, costUsd * (1 + ctx.cfg.EVM_FEE_MARKUP_BPS / 10_000))
    const fee = i.asset === 'native' ? parseUnits((feeUsd / nativeUsd).toFixed(18), 18) : parseUnits(feeUsd.toFixed(6), 6)
    if (have >= units && have < units + fee) risks.push({ level: 'block', code: 'balance', title: `Not enough ${symbol} for the fee`, explain: `The send plus Klyro's ${formatUnits(fee, decimals)} ${symbol} fee is more than the ${formatUnits(have, decimals)} ${symbol} this wallet holds on ${n.name}. ${have > fee ? `Send at most ${trim(formatUnits(have - fee, decimals))} ${symbol}.` : `That is less than the fee.`}` })
    const collector = getAddress(ctx.cfg.EVM_FEE_COLLECTOR ?? sp.signer.address)
    const calls = [...sync, ...(i.burn ? cctpBurnCalls(n.chain.id, units, i.burn.recipient).map((c) => ({ to: c.target, value: c.value, data: c.data })) : [transferCall(n, i.asset, to, units)]), transferCall(n, i.asset, collector, fee)]
    const feeText = `${trim(formatUnits(fee, decimals))} ${symbol}`
    const preview = {
      title: i.burn ? `Send ${i.amount} USDC to your Stellar account` : `Send ${i.amount} ${symbol}`,
      summary: i.burn ? `You're sending ${i.amount} USDC from ${n.name} to your own Klyro account on Stellar through Circle. There is no bridge fee. Network fee: ${feeText} (about $${feeUsd.toFixed(feeUsd < 0.1 ? 3 : 2)}), paid in this transaction. It usually arrives within a few minutes to an hour.${sync.length ? ` Your devices are brought up to date on ${n.name} too.` : ''}` : `You're sending ${i.amount} ${symbol} to ${to.slice(0, 6)}…${to.slice(-4)} on ${n.name}. Fee: ${feeText} (about $${feeUsd.toFixed(feeUsd < 0.1 ? 3 : 2)}), paid in this transaction.${sync.length ? ` Your devices are brought up to date on ${n.name} too.` : ''}${owners ? '' : ` This first send also sets up your ${n.name} wallet.`}`,
      network: n.id,
      risks,
      effects: [{ asset: symbol, delta: `-${trim(formatUnits(units + fee, decimals))}` }],
      fee: { amount: trim(formatUnits(fee, decimals)), asset: symbol, usd: Number(feeUsd.toFixed(4)), to: collector },
      feePaidBy: 'you',
    }
    if (risks.some((x) => x.level === 'block')) return { id: null, challenge: null, preview, blocked: true }

    const { op, hash } = await buildOperation(n, sp, k.address, first, owners !== null, calls)
    const dep = await paymasterDeposit(n, sp.paymaster)
    const worst = (op.callGasLimit + op.verificationGasLimit * 3n + op.preVerificationGas) * op.maxFeePerGas
    if (dep === null || dep < worst) throw unavailable(`Klyro cannot pay the network fee on ${n.name} right now. Try again later.`, 'sponsor_empty')

    const id = randomToken(16)
    const request = { wallet: i.wallet, publicKey: i.publicKey, network: n.id, to, asset: i.asset, amount: i.amount, ...(i.burn ? { burn: i.burn } : {}) }
    await ctx.redis.set(`evm:prep:${id}`, JSON.stringify({ op: opOut(op), hash, ownerIndex, network: n.id, wallet: i.wallet, request, preview }), 'EX', 240)
    // The operation itself, so the device can recompute the hash and check the calls before it signs (T-1).
    return { id, challenge: hash, op: opOut(op), chainId: n.chain.id, ownerIndex, preview, blocked: false, request }
  }

  async submit(req: Request) {
    const ctx = this.ctx
    this.on()
    const i = parseBody(req, submitSchema)
    const raw = await ctx.redis.getdel(`evm:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { op: Record<keyof Op06, string>; hash: Hex; ownerIndex: number; network: string; wallet: string; request: { publicKey: string; to: string; asset: string; amount: string; burn?: { recipient: string } } }
    const n = evmNet(ctx, prep.network) as EvmNet
    const key = decodeB64(i.publicKey)
    if (!sameKey(key, decodeB64(prep.request.publicKey))) throw bad('That passkey is not the one this was prepared for.')
    const a = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    const v = verifyAssertion(a, { publicKey: compressed(key), challenge: Buffer.from(prep.hash.slice(2), 'hex'), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
    if (!v.ok) throw new ApiError(401, 'unauthorized', `The passkey signature was refused: ${v.reason}.`)
    const rs = normalizeSignature(a.signature)
    if (!rs) throw bad('That passkey signature could not be read.')
    const op = { ...opIn(prep.op), signature: walletSignature(prep.ownerIndex, a.authenticatorData, a.clientDataJSON, rs) }
    const sent = { chain: n.id.split('-')[0]!, network: n.id, wallet: prep.wallet, to: prep.request.to, asset: prep.request.asset === 'native' ? n.native.symbol : prep.request.asset, amount: prep.request.amount }
    // The daily limit is taken here, before anything is sent, so many prepared requests cannot all pass a check made earlier.
    const day = `evm:ops:${prep.wallet}:${n.id}:${today()}`
    const taken = Number((await ctx.redis.multi().incr(day).expire(day, 2 * 86_400).exec())?.[0]?.[1] ?? 0)
    if (taken > ctx.cfg.EVM_SPONSOR_DAILY_OPS) {
      await ctx.redis.decr(day)
      throw new ApiError(429, 'limit', `A wallet can make ${ctx.cfg.EVM_SPONSOR_DAILY_OPS} ${n.name} transactions a day. Try again tomorrow.`)
    }
    let res: Awaited<ReturnType<typeof submitOperation>>
    try {
      res = await submitOperation(ctx, n, op)
    } catch (e) {
      await ctx.redis.decr(day) // refused before it was sent: nothing was spent, so the slot is given back
      ctx.log.warn({ err: (e as Error).message, network: n.id, wallet: prep.wallet }, 'evm operation refused')
      await chainEvent(ctx, { ...sent, status: 'failed', error: (e as Error).message })
      throw new ApiError(422, 'refused', `${n.name} refused the transaction. Nothing was sent.`)
    }
    await countOp(ctx, n.id)
    await chainEvent(ctx, { ...sent, txHash: res.hash, status: res.pending ? 'pending' : res.success ? 'confirmed' : 'failed' })
    if (!res.success && !res.pending) throw new ApiError(422, 'refused', `The transaction ran on ${n.name} but did not go through. Nothing was sent. ${res.explorer}`)
    if (prep.request.burn) {
      // The money is burned now: record it so the mint is followed through. Retried, and loud if it still fails (the burn tx is in the chain event).
      let saved = false
      for (let t = 0; t < 3 && !saved; t++) {
        saved = await recordBurn(ctx, { address: prep.wallet, network: n.id, amount: prep.request.amount, burnTx: res.hash }).then(() => true, () => false)
      }
      // Kept in Redis for the burn worker to record, so a database blip cannot leave the burn untracked.
      if (!saved) await ctx.redis.rpush('cctp:unrecorded', JSON.stringify({ address: prep.wallet, network: n.id, amount: prep.request.amount, burnTx: res.hash })).catch(() => {})
      if (!saved) ctx.log.error({ wallet: prep.wallet, network: n.id, burnTx: res.hash, amount: prep.request.amount }, 'cctp: a USDC burn to Stellar was sent but could not be recorded')
    }
    return { hash: res.hash, explorer: res.explorer, network: n.id, ...(res.pending ? { pending: true } : {}) }
  }

  /** This account's USDC sent to it from an EVM wallet through Circle, and where each one is. */
  async burns(wallet: string) {
    return { items: await burnsOf(this.ctx, wallet) }
  }
}
