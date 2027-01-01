import { Injectable } from '@nestjs/common'
import { chainEvent } from './chain-events'
import type { Request } from 'express'
import { p256 } from '@noble/curves/nist.js'
import { formatUnits, getAddress, isAddress, parseUnits, recoverAddress, type Address, type Hex } from 'viem'
import { cctpBurnCalls, cctpMaxFee, kyberSwapCalls, swapToUsdcCall } from '@klyro/sdk/verify/evm'
import { burnOff, burnsOf, recordBurn } from './cctp/evm-burn'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { parseBody } from '../decorators/params.decorator'
import { b64Field } from '../dtos/common.dto'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { askGas, creationExtra, dearGas, gasCredit, mostGasCost, operationResult, feeCollector, addressOwner, addressSignature, balancesOn, buildOperation, expectedGas, handleOpsGas, isAddressOwner, opIn, opOut, evmNet, evmNets, ownerOf, ownersOn, ownerSync, paymasterDeposit, publicClient, sponsor, submitOperation, transferCall, walletAddressOf, walletSignature, type EvmNet, type Op06, type Sponsor, type Asset, symbolOn, decimalsOf, holds, heldOf } from '../gateway/evm-wallet'
import { BundlerError } from '../gateway/bundler'
import { quoteUsdc } from '../gateway/evm-dex'
import { decodeB64, randomToken } from '../utils/encoding'
import { normalizeSignature, verifyAssertion } from './auth/webauthn'
import { identityOf } from './identity.service'
import { countOp } from './treasury/volume'
import { fairRoute, kyberCall, kyberOn, leastOf } from '../gateway/kyber'
import { usdPrice } from '../gateway/market'
import { assertChainEnabled } from '../chains/switches'
import { event } from './stellar/events'
import { assertNotLocked } from './stellar/locks'
import { centsOf, nightRisk, takeNight } from './stellar/night-guard'
import { stellarNet } from './stellar/net'
import { walletKeys } from './stellar/state'
import { depositSent } from './stellar/bridge-in'
import { evmLinkAddress, evmLinkCancel } from '@klyro/sdk/verify/evm'
import { findLink, keepLink, linkClosed, linkMade, linksOf, prepareClaim, publicLink, settleLink, submitClaim } from './evm-links'

const amount = z.string().regex(/^\d{1,15}(\.\d{1,18})?$/)
const prepareSchema = z.object({
  wallet: z.string().regex(/^C[A-Z2-7]{55}$/),
  publicKey: z.string().min(40).max(100),
  network: z.string().max(20),
  // Not needed for a burn to Stellar, which only ever goes to the caller's own account.
  to: z.string().refine(isAddress, 'must be a 0x address').optional(),
  asset: z.enum(['native', 'USDC', 'USDT']),
  amount,
  burn: z.object({ recipient: z.string().regex(/^C[A-Z2-7]{55}$/) }).optional(),
  /** USDC to the network's own coin, staying in this wallet. `amount` is all the USDC that leaves, the network fee included. */
  toNative: z.literal(true).optional(),
})
const submitSchema = z.object({ id: z.string().max(64), publicKey: z.string().min(40).max(100), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) })

const evmAddress = z.string().refine(isAddress, 'must be a 0x address')
const passkeyBody = z.object({ publicKey: z.string().min(40).max(100) })
const linkSchema = passkeyBody.extend({
  network: z.string().max(20),
  /** The address of the link's key. The key itself is never sent. */
  key: evmAddress,
  asset: z.enum(['native', 'USDC']),
  amount,
  note: z.string().max(80).optional(),
})
const claimSchema = z.object({ to: evmAddress })
const claimSubmitSchema = z.object({ id: z.string().max(64), signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) })
/** Sets the recovery code's address on one network, or takes it off (null). Signed by one of the wallet's passkeys. */
const devicesSchema = z.object({ wallet: z.string().regex(/^C[A-Z2-7]{55}$/), publicKey: z.string().min(40).max(100), network: z.string().max(20) })
const recoverySchema = z.object({ wallet: z.string().regex(/^C[A-Z2-7]{55}$/), publicKey: z.string().min(40).max(100), network: z.string().max(20), owner: evmAddress.nullable() })
/** With the recovery code: everything of one coin to `to`, or (without `to`) the wallet's current devices put back as owners. */
const codeSchema = z.object({ id: z.string().regex(/^[0-9a-f]{64}$/), network: z.string().max(20), to: evmAddress.optional(), asset: z.enum(['native', 'USDC', 'USDT']).default('USDC') })
const codeSubmitSchema = z.object({ id: z.string().max(64), signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) })

interface Prep {
  op: Record<keyof Op06, string>
  hash: Hex
  ownerIndex: number
  network: string
  wallet: string
  /** Set when the recovery code signs, not a passkey. */
  code?: string
  request: { publicKey?: string; to: string; asset: string; amount: string; burn?: { recipient: string }; swap?: { minOut: string; tier: number }; toNative?: { minOut: string }; owners?: 'set' | 'off' | 'restored' | 'devices'; /** A claim link being made, or cancelled (`unlink`): its key's address. */ link?: string; unlink?: string }
}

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
    const st = await walletKeys(this.ctx, n, wallet)
    if (!st.passkeys.length) throw bad('That wallet has no passkeys on Stellar.')
    const passkeys = st.passkeys.map((k) => new Uint8Array(Buffer.from(k, 'base64')))
    // The address is fixed by the passkey the wallet was created with, even after it is replaced.
    const who = await identityOf(this.ctx, wallet)
    const first = who ? new Uint8Array(who.publicKey) : passkeys[0]
    return { passkeys, first, address: walletAddressOf(first) }
  }

  config() {
    const sp = this.ctx.cfg.EVM_WALLETS_ENABLED ? sponsor(this.ctx) : null
    return sp ? { enabled: true, paymaster: sp.paymaster, networks: evmNets(this.ctx).map((n) => ({ id: n.id, name: n.name, chainId: n.chain.id, native: n.native.symbol, usdc: n.usdc, ...(n.usdt ? { usdt: n.usdt } : {}), explorer: n.explorer, ...(n.userGas ? { userGas: true } : {}), toStellar: !n.userGas && !burnOff(this.ctx, n.id, n.chain.id), toNative: !n.userGas && kyberOn(this.ctx, n.chain.id) })) } : { enabled: false }
  }

  /** Address, and per network: balances, whether it is deployed, and whether its owners match the wallet's passkeys. */
  async home(wallet: string) {
    const sp = this.on()
    const k = await this.keys(wallet)
    const want = k.passkeys.map(ownerOf).map((o) => o.toLowerCase())
    const networks = await Promise.all(
      evmNets(this.ctx).map(async (n) => {
        try {
          const [bal, owners, dep] = await Promise.all([balancesOn(n, k.address), ownersOn(n, k.address), n.userGas ? 0n : n.noPaymaster ? publicClient(n).getBalance({ address: sp.signer.address }) : paymasterDeposit(n, sp.paymaster)])
          const live = owners?.filter((o) => o !== '0x' && !isAddressOwner(o)).map((o) => o.toLowerCase()) ?? null
          return {
            id: n.id,
            name: n.name,
            chainId: n.chain.id,
            deployed: owners !== null,
            inSync: live ? want.every((o) => live.includes(o)) && live.every((o) => want.includes(o)) : null,
            owners: live?.length ?? 0,
            /** The recovery code's address here, or null when there is none. */
            recovery: owners?.filter(isAddressOwner).map((o) => `0x${o.slice(26)}`.toLowerCase())[0] ?? null,
            balances: { [n.native.symbol]: formatUnits(bal.native, 18), USDC: formatUnits(bal.usdc, 6), ...(n.usdt ? { USDT: formatUnits(bal.usdt, 6) } : {}) },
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

  /**
   * An operation the person pays the gas for, with their own coin on that network (EVM_USER_GAS_NETWORKS). Klyro takes no fee. `fee` is the
   * most it can cost, which the phone holds it to. `leaving`: how much of that same coin the payment itself takes.
   */
  private async selfPaid(n: EvmNet, sp: Sponsor, w: { wallet: string; address: Address; first: Hex }, deployed: boolean, calls: { to: Address; value: bigint; data: Hex }[], held: bigint, leaving = 0n) {
    const coin = n.native.symbol
    const [first, credit, usd, waiting] = await Promise.all([buildOperation(n, sp, w.address, w.first, deployed, calls), gasCredit(n, w.address), usdPrice(this.ctx, n.native.gecko), this.waiting(n, w.wallet)])
    if (usd === null) throw unavailable(`Prices are unavailable, so the ${n.name} fee can't be worked out. Try again in a minute.`, 'no_price')
    const shortBy = (op: Op06) => leaving + (mostGasCost(op) > credit ? mostGasCost(op) - credit : 0n) - held
    let { op, hash } = first
    // The bundler is only asked once the wallet could pay: until then it can't try the operation.
    if (shortBy(op) <= 0n && !waiting) {
      const asked = await askGas(n, op).catch((e: unknown) => {
        this.ctx.log.warn({ network: n.id, err: (e as Error).message }, 'evm bundler gave no gas estimate')
        // Its own trouble (AA2x is about gas money, 4xx about us) is not the payment's.
        if (e instanceof BundlerError && e.refused && /revert/i.test(e.message) && !/AA\d\d/.test(e.message)) throw bad(`${n.name} would refuse this payment, so nothing was prepared. Check the address and the amount.`, 'would_fail')
        throw unavailable(`${n.name} can't take a send right now. Nothing was sent. Try again in a minute.`, 'bundler')
      })
      ;({ op, hash } = asked)
    }
    const most = mostGasCost(op)
    const short = shortBy(op)
    const text = (v: bigint) => trim(formatUnits(v, 18))
    const usdOf = (v: bigint) => Number(((Number(v) / 1e18) * usd).toFixed(4))
    const risks: { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[] = []
    if (waiting) risks.push({ level: 'block', code: 'pending', title: 'Your last send is still going through', explain: `${n.name} has not confirmed it yet. Wait for it before sending again, so nothing is paid twice.` })
    else if (short > 0n)
      risks.push({
        level: 'block',
        code: 'gas',
        title: `Not enough ${coin} for the network fee`,
        explain: leaving > 0n && held > most - credit ? `Send at most ${text(held - (most > credit ? most - credit : 0n))} ${coin}: the rest pays ${n.name}'s fee.` : `${n.name} charges its fee in ${coin}, up to ${text(most)} ${coin} (about $${usdOf(most).toFixed(2)}). You are about ${text(short)} ${coin} short. Top it up, then send.`,
      })
    return {
      op,
      hash,
      blocked: risks.length > 0,
      risks,
      fee: { amount: text(most), asset: coin, usd: usdOf(most) },
      /** `credit`: paid before and not used, kept for this wallet by the network's EntryPoint contract. `short`: what has to be added first. */
      gas: { max: text(most), credit: text(credit), ...(short > 0n ? { short: text(short), shortUsd: usdOf(short) } : {}) },
      says: `Network fee: up to ${text(most)} ${coin} (about $${usdOf(most).toFixed(2)}), paid from your ${coin} on ${n.name}. What it doesn't use is kept for your next fee there.`,
    }
  }

  /** Whether this wallet's last self-paid send there is still unknown. After half an hour it no longer stops a new one: both carry the same number, so only one can go through. */
  private async waiting(n: EvmNet, wallet: string) {
    const key = `evm:pending:${wallet}:${n.id}`
    const hash = (await this.ctx.redis.get(key)) as Hex | null
    if (!hash) return false
    if (!(await operationResult(n, hash))) return true
    await this.ctx.redis.del(key)
    return false
  }

  /** What an operation costs the person: the expected network cost, marked up, never under the minimum, in the coin sent. */
  private async feeFor(n: EvmNet, deploying: boolean, calls: number, extraGas = 0n, owners = 0, link = false) {
    const cfg = this.ctx.cfg
    const [gasPrice, nativeUsd, creation] = await Promise.all([publicClientFees(n), usdPrice(this.ctx, n.native.gecko), creationExtra(n)])
    // A claim link also pays for the wallet its claim creates.
    const costWei = (expectedGas(deploying, calls) + extraGas + dearGas(creation, deploying, owners) + dearGas(creation, link, 0)) * gasPrice
    if (nativeUsd === null) throw unavailable(`Prices are unavailable, so the ${n.name} fee can't be worked out. Try again in a minute.`, 'no_price')
    const feeUsd = Math.max(cfg.EVM_FEE_MIN_USD, (Number(costWei) / 1e18) * nativeUsd * (1 + cfg.EVM_FEE_MARKUP_BPS / 10_000))
    return (asset: Asset) => ({ feeUsd, fee: asset === 'native' ? parseUnits((feeUsd / nativeUsd).toFixed(18), 18) : parseUnits(feeUsd.toFixed(6), 6) })
  }

  private async assertDeposit(n: EvmNet, sp: Sponsor, op: Op06) {
    if (n.userGas) return // checked against the person's own balance in selfPaid
    const relayerBalance = publicClient(n).getBalance({ address: sp.signer.address })
    // No deposit to check, and the operation carries no price: the relayer alone pays, at the network's own.
    const [dep, relayerHas, price] = await Promise.all(n.noPaymaster ? [null, relayerBalance, publicClientFees(n)] : [paymasterDeposit(n, sp.paymaster), relayerBalance, op.maxFeePerGas])
    const worst = (op.callGasLimit + op.verificationGasLimit * 3n + op.preVerificationGas) * op.maxFeePerGas
    if (!n.noPaymaster && (dep === null || dep < worst)) throw unavailable(`Klyro cannot pay the network fee on ${n.name} right now. Try again later.`, 'sponsor_empty')
    // The relayer sends the transaction, so it must hold the gas limit up front (`price` is the network's own, plus 20%).
    if (relayerHas < (handleOpsGas(op) * price * 10n) / 12n) {
      this.ctx.log.error({ network: n.id, relayer: sp.signer.address, balance: relayerHas.toString() }, `The ${n.name} relayer cannot cover the gas for a send. Fund it with ${n.native.symbol}.`)
      throw unavailable(`Klyro cannot pay the network fee on ${n.name} right now. Try again later.`, 'sponsor_empty')
    }
  }

  /**
   * An operation that only changes who controls the wallet, plus its fee, paid from whichever coin the wallet
   * holds enough of here. `done` when there is nothing to change.
   */
  private async prepareOwners(n: EvmNet, sp: Sponsor, w: { wallet: string; address: Address; first: Hex }, owners: Hex[] | null, sync: ReturnType<typeof ownerSync>, ownerIndex: number, kind: 'set' | 'off' | 'restored' | 'devices', who: { publicKey?: string; code?: string }) {
    if (!sync.length) return { done: true as const, id: null, challenge: null, blocked: false }
    const title = { set: `Protect ${n.name}`, off: `Remove the code from ${n.name}`, restored: `Restore ${n.name}`, devices: `Update your devices on ${n.name}` }[kind]
    const what = { set: `Your recovery code will be able to open your ${n.name} wallet. Anyone who has the code can move the money in it.`, off: `Your recovery code will no longer open your ${n.name} wallet.`, restored: `Your current Klyro devices will control your ${n.name} wallet again, and the old ones will not.`, devices: `The devices on your Klyro account, and only those, will be able to use your ${n.name} wallet.` }[kind]
    if (n.userGas) {
      const own = await this.selfPaid(n, sp, w, owners !== null, sync, (await balancesOn(n, w.address)).native)
      const preview = { title, summary: `${what} ${own.says}`, network: n.id, risks: own.risks, effects: [{ asset: own.fee.asset, delta: `-${own.fee.amount}` }], fee: own.fee, gas: own.gas, feePaidBy: 'you' }
      if (own.blocked) return { id: null, challenge: null, preview, blocked: true }
      return this.keep({ op: opOut(own.op), hash: own.hash, ownerIndex, network: n.id, wallet: w.wallet, code: who.code, request: { publicKey: who.publicKey, to: w.address, asset: 'native', amount: '0', owners: kind } }, n, preview)
    }
    const [bal, quote] = await Promise.all([balancesOn(n, w.address), this.feeFor(n, owners === null, sync.length + 1, 0n, sync.length)])
    // USDT only when nothing else can pay: an app from before it cannot check a fee in USDT.
    const asset = (['USDC', 'native', ...(n.usdt ? (['USDT'] as const) : [])] as Asset[]).find((a) => heldOf(bal, a) >= quote(a).fee) ?? 'native'
    const { fee, feeUsd } = quote(asset)
    const symbol = symbolOn(n, asset)
    const amount = trim(formatUnits(fee, decimalsOf(asset)))
    const collector = feeCollector(this.ctx, n, sp)
    const short = heldOf(bal, asset) < fee
    const preview = {
      title,
      summary: `${what} Fee: ${amount} ${symbol} (about $${feeUsd.toFixed(feeUsd < 0.1 ? 3 : 2)}), paid from this wallet.`,
      network: n.id,
      risks: short ? [{ level: 'block' as const, code: 'balance', title: `Not enough on ${n.name} for the fee`, explain: `The fee is about $${feeUsd.toFixed(2)}, paid in USDC, ${n.usdt ? 'USDT ' : ''}or ${n.native.symbol} from your ${n.name} wallet.` }] : [],
      effects: [{ asset: symbol, delta: `-${amount}` }],
      fee: { amount, asset: symbol, usd: Number(feeUsd.toFixed(4)), to: collector },
      feePaidBy: 'you',
    }
    if (short) return { id: null, challenge: null, preview, blocked: true }
    const { op, hash } = await buildOperation(n, sp, w.address, w.first, owners !== null, [...sync, transferCall(n, asset, collector, fee)])
    await this.assertDeposit(n, sp, op)
    return this.keep({ op: opOut(op), hash, ownerIndex, network: n.id, wallet: w.wallet, code: who.code, request: { publicKey: who.publicKey, to: collector, asset, amount, owners: kind } }, n, preview)
  }

  private async keep(prep: Prep, n: EvmNet, preview: object) {
    const id = randomToken(16)
    await this.ctx.redis.set(`evm:prep:${id}`, JSON.stringify(prep), 'EX', 240)
    return { id, challenge: prep.hash, op: prep.op, chainId: n.chain.id, ownerIndex: prep.ownerIndex, preview, blocked: false, request: prep.request }
  }

  /** One network's owners made the same as the wallet's passkeys now, without waiting for the next payment there. */
  async prepareDevices(req: Request) {
    const sp = this.on()
    const i = parseBody(req, devicesSchema)
    const n = evmNet(this.ctx, i.network)
    if (!n) throw bad('That network is not available.', 'network_mismatch')
    await assertChainEnabled(this.ctx, 'evm', n.id)
    await assertNotLocked(this.ctx, i.wallet)
    const s = await this.signerOn(n, i.wallet, i.publicKey)
    return this.prepareOwners(n, sp, { wallet: i.wallet, address: s.address, first: s.first }, s.owners, s.sync, s.ownerIndex, 'devices', { publicKey: i.publicKey })
  }

  /** The recovery code's address set on one network, or taken off. */
  async prepareRecovery(req: Request) {
    const sp = this.on()
    const i = parseBody(req, recoverySchema)
    const n = evmNet(this.ctx, i.network)
    if (!n) throw bad('That network is not available.', 'network_mismatch')
    await assertChainEnabled(this.ctx, 'evm', n.id)
    await assertNotLocked(this.ctx, i.wallet)
    const k = await this.keys(i.wallet)
    const mine = decodeB64(i.publicKey)
    if (!k.passkeys.some((p) => sameKey(p, mine))) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
    const me = ownerOf(mine)
    const first = ownerOf(k.first)
    const owners = await ownersOn(n, k.address)
    if (!owners && !i.owner) return { done: true as const, id: null, challenge: null, blocked: false }
    const ownerIndex = owners ? owners.findIndex((o) => o.toLowerCase() === me.toLowerCase()) : me.toLowerCase() === first.toLowerCase() ? 0 : -1
    if (ownerIndex < 0) throw new ApiError(409, 'not_owner', `This device isn't on your ${n.name} wallet yet. Do this from the device you first set Klyro up on.`)
    const recovery = i.owner ? (i.owner.toLowerCase() as Address) : null
    // Nothing to do for the code: leave the devices for the next send, so a check costs no fee.
    const codes = (owners ?? []).filter(isAddressOwner).map((o) => o.toLowerCase())
    if (recovery ? codes.length === 1 && codes[0] === addressOwner(recovery) : !codes.length) return { done: true as const, id: null, challenge: null, blocked: false }
    const sync = ownerSync(k.address, owners ?? [first], k.passkeys.map(ownerOf), me, recovery)
    return this.prepareOwners(n, sp, { wallet: i.wallet, address: k.address, first }, owners, sync, ownerIndex, recovery ? 'set' : 'off', { publicKey: i.publicKey })
  }

  private async vault(id: string) {
    const v = (await this.ctx.db.query<{ wallet: string; evm_owner: string }>('select wallet, evm_owner from recovery_vaults where id = $1', [id])).rows[0]
    if (!v) throw notFound('No wallet uses that recovery code.')
    return v
  }

  /** What the code can open: the wallet's address and what it holds on each network the code was set on. */
  async byCode(id: string) {
    const v = await this.vault(id)
    if (!this.ctx.cfg.EVM_WALLETS_ENABLED || !sponsor(this.ctx)) return { address: null, networks: [] }
    const h = await this.home(v.wallet)
    return { address: h.address, networks: h.networks.map((n) => ('error' in n ? n : { ...n, covered: n.recovery === v.evm_owner })) }
  }

  /** Prepared for the recovery code to sign. */
  async prepareByCode(req: Request) {
    const sp = this.on()
    const i = parseBody(req, codeSchema)
    const n = evmNet(this.ctx, i.network)
    if (!n) throw bad('That network is not available.', 'network_mismatch')
    const v = await this.vault(i.id)
    await assertChainEnabled(this.ctx, 'evm', n.id)
    await assertNotLocked(this.ctx, v.wallet)
    const k = await this.keys(v.wallet)
    const owners = await ownersOn(n, k.address)
    const me = addressOwner(v.evm_owner as Address)
    const ownerIndex = owners?.findIndex((o) => o.toLowerCase() === me) ?? -1
    if (!owners || ownerIndex < 0) throw new ApiError(409, 'not_owner', `This code was not set up on ${n.name}, so it cannot open the wallet there.`)
    const w = { wallet: v.wallet, address: k.address, first: ownerOf(k.first) }
    if (!holds(n, i.asset)) throw bad(`USDT is not on ${n.name}.`, 'unsupported')
    if (!i.to) return this.prepareOwners(n, sp, w, owners, ownerSync(k.address, owners, k.passkeys.map(ownerOf), me), ownerIndex, 'restored', { code: v.evm_owner })

    const to = getAddress(i.to)
    if (to.toLowerCase() === k.address.toLowerCase()) throw bad('Enter a different address: that is the wallet you are moving money out of.')
    const symbol = symbolOn(n, i.asset)
    const decimals = decimalsOf(i.asset)
    if (n.userGas) return this.codeMoveSelfPaid(n, sp, w, v.evm_owner, ownerIndex, to, i.asset)
    const [bal, quote] = await Promise.all([balancesOn(n, k.address), this.feeFor(n, false, 2)])
    const { fee, feeUsd } = quote(i.asset)
    const units = heldOf(bal, i.asset) - fee
    if (units <= 0n) throw bad(`The ${symbol} on ${n.name} is less than the fee to move it.`, 'balance')
    const amount = trim(formatUnits(units, decimals))
    const feeText = trim(formatUnits(fee, decimals))
    const collector = feeCollector(this.ctx, n, sp)
    const { op, hash } = await buildOperation(n, sp, k.address, w.first, true, [transferCall(n, i.asset, to, units), transferCall(n, i.asset, collector, fee)])
    await this.assertDeposit(n, sp, op)
    const preview = {
      title: `Move ${amount} ${symbol}`,
      summary: `All the ${symbol} in this wallet on ${n.name} goes to ${to}. Fee: ${feeText} ${symbol} (about $${feeUsd.toFixed(feeUsd < 0.1 ? 3 : 2)}), paid in this transaction.`,
      network: n.id,
      risks: [],
      effects: [{ asset: symbol, delta: `-${trim(formatUnits(units + fee, decimals))}` }],
      fee: { amount: feeText, asset: symbol, usd: Number(feeUsd.toFixed(4)), to: collector },
      feePaidBy: 'you',
    }
    return this.keep({ op: opOut(op), hash, ownerIndex, network: n.id, wallet: v.wallet, code: v.evm_owner, request: { to, asset: i.asset, amount } }, n, preview)
  }

  /** Everything of one coin moved out with the recovery code, where the wallet pays its own gas. Of that coin itself, the most the gas can cost stays. */
  private async codeMoveSelfPaid(n: EvmNet, sp: Sponsor, w: { wallet: string; address: Address; first: Hex }, code: string, ownerIndex: number, to: Address, asset: Asset) {
    const symbol = symbolOn(n, asset)
    const bal = await balancesOn(n, w.address)
    let units = heldOf(bal, asset)
    if (units <= 0n) throw bad(`There is no ${symbol} on ${n.name} to move.`, 'balance')
    const native = asset === 'native'
    if (native) {
      // Priced for a token amount first, then a tenth is kept over that, since the price can move before the second look.
      const [{ op }, credit] = await Promise.all([buildOperation(n, sp, w.address, w.first, true, [transferCall(n, asset, to, 1n)]), gasCredit(n, w.address)])
      const most = (mostGasCost(op) * 11n) / 10n
      units -= most > credit ? most - credit : 0n
      if (units <= 0n) throw bad(`The ${symbol} on ${n.name} is less than the fee to move it.`, 'balance')
    }
    const own = await this.selfPaid(n, sp, w, true, [transferCall(n, asset, to, units)], bal.native, native ? units : 0n)
    const amount = trim(formatUnits(units, decimalsOf(asset)))
    const preview = { title: `Move ${amount} ${symbol}`, summary: `${native ? `The ${symbol} in this wallet on ${n.name}, less what the fee can take,` : `All the ${symbol} in this wallet on ${n.name}`} goes to ${to}. ${own.says}`, network: n.id, risks: own.risks, effects: [{ asset: symbol, delta: `-${amount}` }, { asset: own.fee.asset, delta: `-${own.fee.amount}` }], fee: own.fee, gas: own.gas, feePaidBy: 'you' }
    if (own.blocked) return { id: null, challenge: null, preview, blocked: true }
    return this.keep({ op: opOut(own.op), hash: own.hash, ownerIndex, network: n.id, wallet: w.wallet, code, request: { to, asset, amount } }, n, preview)
  }

  async submitByCode(req: Request) {
    this.on()
    const i = parseBody(req, codeSubmitSchema)
    const prep = await this.taken(i.id)
    if (!prep.code) throw bad('That request is for a passkey to sign.')
    const by = await recoverAddress({ hash: prep.hash, signature: i.signature as Hex }).catch(() => null)
    if (by?.toLowerCase() !== prep.code) throw new ApiError(401, 'unauthorized', 'That recovery code does not open this wallet.')
    return this.send(prep, addressSignature(prep.ownerIndex, i.signature as Hex))
  }

  /** The prepared request, once. */
  private async taken(id: string): Promise<Prep> {
    const raw = await this.ctx.redis.getdel(`evm:prep:${id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    return JSON.parse(raw) as Prep
  }

  /** The network's coin to USDC on that network's own exchange, and Klyro's fee for it. Refused when the price is poor, so the app uses the bridge. */
  private async swapQuote(n: EvmNet, units: bigint) {
    const cfg = this.ctx.cfg
    const [q, usd] = await Promise.all([quoteUsdc(n, units), usdPrice(this.ctx, n.native.gecko)])
    if (!q) throw unavailable(`No exchange on ${n.name} can swap that amount right now.`, 'no_route')
    if (usd === null) throw unavailable('Prices are unavailable, so this swap cannot be checked. Try again in a minute.', 'no_price')
    const minOut = (q.out * 995n) / 1000n
    const worth = (Number(units) / 1e18) * usd
    if (minOut <= 0n || Number(q.out) / 1e6 < worth * 0.97) throw unavailable(`The price on ${n.name} is more than 3% below the market right now.`, 'poor_price')
    this.burnSize(Number(minOut) / 1e6, `${n.native.symbol} worth`)
    const klyroUsd = cfg.CROSS_CHAIN_FLAT_FEE_USDC + (worth * cfg.STELLAR_BRIDGE_FEE_BPS) / 10_000
    const klyroFee = (units * BigInt(cfg.STELLAR_BRIDGE_FEE_BPS)) / 10_000n + parseUnits((cfg.CROSS_CHAIN_FLAT_FEE_USDC / usd).toFixed(18), 18)
    return { ...q, minOut, least: minOut - cctpMaxFee(n.chain.id, minOut), klyroFee, klyroUsd }
  }

  /** USDC to the network's coin at KyberSwap's price, refused when that is well below the market. */
  private toNativeRoute(n: EvmNet, units: bigint) {
    return fairRoute(this.ctx, { id: n.chain.id, name: n.name, gecko: n.native.gecko }, units)
  }

  private async toNativeCall(n: EvmNet, units: bigint, wallet: Address) {
    const route = await this.toNativeRoute(n, units)
    return { ...(await kyberCall(this.ctx, n.chain.id, route, units, wallet)), out: route.out }
  }

  /** GET /v1/evm/wallet/swap/quote: a price only. */
  async swapPrice(req: Request) {
    const i = z.object({ network: z.string().max(20), amount: z.string().regex(/^\d{1,9}(\.\d{1,6})?$/) }).safeParse(req.query)
    if (!i.success) throw bad('Send network and amount.')
    this.on()
    const n = evmNet(this.ctx, i.data.network)
    if (!n) throw bad('That network is not available.', 'network_mismatch')
    const { out } = await this.toNativeRoute(n, parseUnits(i.data.amount, 6))
    return { asset: n.native.symbol, amountOut: trim(formatUnits(out, 18)), minOut: trim(formatUnits(leastOf(out), 18)) }
  }

  /** Klyro's limits on one Circle transfer. `what` reads before the amount: "Swap MON worth at least 1 USDC". */
  private burnSize(usdc: number, what = '') {
    const { CCTP_MIN_USDC: min, CCTP_MAX_USDC: max } = this.ctx.cfg
    if (usdc < min) throw bad(`${what ? `Swap ${what}` : 'Send'} at least ${min} USDC.`, 'too_small')
    if (usdc > max) throw bad(`${what ? `Swap ${what}` : 'Send'} at most ${max} USDC at a time.`, 'too_big')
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
    if (!holds(n, i.asset)) throw bad(`USDT is not on ${n.name}.`, 'unsupported')
    if (i.burn) {
      if (i.asset === 'USDT') throw bad('Circle only moves USDC. Swap USDT to USDC instead.', 'unsupported')
      // To this wallet's own Stellar account, burned through Circle as USDC. The network's own coin is swapped to USDC first, in
      // the same operation. Anything else is refused here, and again on the phone.
      if (i.burn.recipient !== i.wallet) throw bad('USDC can only be sent to your own Stellar account this way.')
      const off = burnOff(ctx, n.id, n.chain.id)
      if (off) throw unavailable(off, 'cctp_off')
    } else if (i.toNative) {
      if (i.asset !== 'USDC') throw bad('Only USDC is swapped this way.')
      await assertChainEnabled(ctx, 'evm', n.id)
      await assertNotLocked(ctx, i.wallet)
    } else if (!i.to) throw bad('Enter who to send to.')
    // A swap and a burn to Stellar both stay with the person: nobody else is named.
    const mineOnly = !!i.burn || !!i.toNative
    if (n.userGas && mineOnly) throw unavailable(`That is not available on ${n.name}.`, 'unsupported')
    const to = getAddress(mineOnly ? k.address : i.to!)

    const [owners, bal] = await Promise.all([ownersOn(n, k.address), balancesOn(n, k.address)])
    // Who signs: an owner on-chain, or (before the wallet exists there) the passkey it is created with.
    const ownerIndex = owners ? owners.findIndex((o) => o.toLowerCase() === me.toLowerCase()) : me.toLowerCase() === first.toLowerCase() ? 0 : -1
    if (ownerIndex < 0) throw new ApiError(409, 'not_owner', `This device isn't on your ${n.name} wallet yet. Send once from the device you first set Klyro up on, and it adds this one.`)

    const risks: { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[] = []
    const symbol = symbolOn(n, i.asset)
    const decimals = decimalsOf(i.asset)
    const units = parseUnits(i.amount, decimals)
    if (units <= 0n) throw bad('Enter an amount.')
    if (!mineOnly && to.toLowerCase() === k.address.toLowerCase()) risks.push({ level: 'block', code: 'self', title: 'Sending to yourself', explain: 'The recipient is this same wallet.' })
    const have = heldOf(bal, i.asset)
    if (have < units) risks.push({ level: 'block', code: 'balance', title: `Not enough ${symbol}`, explain: `The wallet holds ${formatUnits(have, decimals)} ${symbol} on ${n.name}.` })
    const used = Number((await ctx.redis.get(`evm:ops:${i.wallet}:${n.id}:${today()}`)) ?? 0)
    if (used >= ctx.cfg.EVM_SPONSOR_DAILY_OPS) risks.push({ level: 'block', code: 'limit', title: 'Daily limit reached', explain: `A wallet can make ${ctx.cfg.EVM_SPONSOR_DAILY_OPS} ${n.name} transactions a day. Try again tomorrow.` })

    if (!mineOnly) {
      const night = await nightRisk(ctx, i.wallet, { cents: () => centsOf(ctx, i.amount, i.asset === 'native' ? n.native.gecko : null) })
      if (night) risks.push(night)
    }

    // Devices added or removed on Stellar since the last operation: brought in line in this one.
    const sync = ownerSync(k.address, owners ?? [first], k.passkeys.map(ownerOf), me)
    if (n.userGas) {
      const own = await this.selfPaid(n, sp, { wallet: i.wallet, address: k.address, first }, owners !== null, [...sync, transferCall(n, i.asset, to, units)], bal.native, i.asset === 'native' && have >= units ? units : 0n)
      // Short of the coin itself is the first thing to say.
      risks.push(...own.risks.filter((r) => r.code !== 'gas' || have >= units))
      const extra = `${sync.length ? ` Your devices are brought up to date on ${n.name} too.` : ''}${owners ? '' : ` This first send also sets up your ${n.name} wallet.`}`
      const preview = {
        title: `Send ${i.amount} ${symbol}`,
        summary: `You're sending ${i.amount} ${symbol} to ${to.slice(0, 6)}…${to.slice(-4)} on ${n.name}. ${own.says}${extra}`,
        network: n.id,
        risks,
        effects: [{ asset: symbol, delta: `-${i.amount}` }, { asset: own.fee.asset, delta: `-${own.fee.amount}` }],
        fee: own.fee,
        gas: own.gas,
        feePaidBy: 'you',
      }
      if (risks.some((x) => x.level === 'block')) return { id: null, challenge: null, preview, blocked: true }
      return this.keep({ op: opOut(own.op), hash: own.hash, ownerIndex, network: n.id, wallet: i.wallet, request: { publicKey: i.publicKey, to, asset: i.asset, amount: i.amount } }, n, preview)
    }
    // Klyro fronts the network fee and is paid back inside the same operation, in the asset sent:
    // the expected network cost, marked up, never under the minimum. The first send also pays for the wallet's creation.
    if (i.burn && i.asset === 'USDC') this.burnSize(Number(i.amount))
    const swapping = !!i.burn && i.asset === 'native'
    // Priced for all of it first, to know the gas; the call is then built for what is left after the fee.
    const whole = i.toNative ? await this.toNativeRoute(n, units) : null
    const [swap, feeOf] = await Promise.all([swapping ? this.swapQuote(n, units) : null, this.feeFor(n, owners === null, sync.length + 2, whole ? whole.gas : swapping ? 500_000n : i.burn ? 200_000n : 0n, sync.length)])
    const gasFee = feeOf(i.asset)
    // Klyro's fee on a swap is the same as through the bridge: the percentage and the flat amount, here in the coin swapped.
    const fee = gasFee.fee + (swap?.klyroFee ?? 0n)
    const feeUsd = gasFee.feeUsd + (swap?.klyroUsd ?? 0)
    if (!i.toNative && have >= units && have < units + fee) risks.push({ level: 'block', code: 'balance', title: `Not enough ${symbol} for the fee`, explain: `The send plus Klyro's ${formatUnits(fee, decimals)} ${symbol} fee is more than the ${formatUnits(have, decimals)} ${symbol} this wallet holds on ${n.name}. ${have > fee ? `Send at most ${trim(formatUnits(have - fee, decimals))} ${symbol}.` : `That is less than the fee.`}` })
    const collector = feeCollector(ctx, n, sp)
    const kyber = i.toNative ? await this.toNativeCall(n, units - fee, k.address) : null
    const least = kyber ? trim(formatUnits(kyber.minOut, 18)) : ''
    const calls = [...sync, ...(kyber
      ? kyberSwapCalls(n.chain.id, units - fee, kyber.data).map((c, x) => ({ to: c.target, value: c.value, data: c.data, gas: x === 1 ? (kyber.gas * 13n) / 10n + 100_000n : undefined }))
      : i.burn
        ? [
            ...(swap ? [{ ...swapToUsdcCall(n.chain.id, units, swap.minOut, swap.tier, k.address), gas: 350_000n }] : []),
            ...cctpBurnCalls(n.chain.id, swap?.minOut ?? units, i.burn.recipient).map((c, x) => ({ ...c, gas: x === 1 ? 260_000n : undefined })),
          ].map((c) => ({ to: c.target, value: c.value, data: c.data, gas: c.gas }))
        : [transferCall(n, i.asset, to, units)]), transferCall(n, i.asset, collector, fee)]
    const feeText = `${trim(formatUnits(fee, decimals))} ${symbol}`
    const preview = {
      title: kyber ? `Swap ${i.amount} USDC to ${n.native.symbol}` : swap ? `Swap ${i.amount} ${symbol} to USDC` : i.burn ? `Send ${i.amount} USDC to your Stellar account` : `Send ${i.amount} ${symbol}`,
      summary: kyber
        ? `You're swapping ${i.amount} USDC on ${n.name} for at least ${least} ${n.native.symbol}, in your own ${n.name} wallet. Network fee: ${feeText} (about $${feeUsd.toFixed(feeUsd < 0.1 ? 3 : 2)}), taken from that USDC. If the price drops below the minimum, nothing is swapped.${sync.length ? ` Your devices are brought up to date on ${n.name} too.` : ''}`
        : swap
        ? `You're swapping ${i.amount} ${symbol} on ${n.name} for at least ${formatUnits(swap.least, 6)} USDC in your Klyro balance on Stellar. Fee: ${feeText} (about $${feeUsd.toFixed(2)}): the network fee and Klyro's ${(ctx.cfg.STELLAR_BRIDGE_FEE_BPS / 100).toFixed(2)}% + ${ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC} USDC.${sync.length ? ` Your devices are brought up to date on ${n.name} too.` : ''}`
        : i.burn ? `You're sending ${i.amount} USDC from ${n.name} to your own Klyro account on Stellar through Circle. ${cctpMaxFee(n.chain.id, units) > 0n ? `Circle may keep up to ${formatUnits(cctpMaxFee(n.chain.id, units), 6)} USDC.` : 'There is no bridge fee.'} Network fee: ${feeText} (about $${feeUsd.toFixed(feeUsd < 0.1 ? 3 : 2)}), paid in this transaction. It usually arrives in about a minute.${sync.length ? ` Your devices are brought up to date on ${n.name} too.` : ''}` : `You're sending ${i.amount} ${symbol} to ${to.slice(0, 6)}…${to.slice(-4)} on ${n.name}. Fee: ${feeText} (about $${feeUsd.toFixed(feeUsd < 0.1 ? 3 : 2)}), paid in this transaction.${sync.length ? ` Your devices are brought up to date on ${n.name} too.` : ''}${owners ? '' : ` This first send also sets up your ${n.name} wallet.`}`,
      network: n.id,
      risks,
      effects: [{ asset: symbol, delta: `-${trim(formatUnits(kyber ? units : units + fee, decimals))}` }, ...(kyber ? [{ asset: n.native.symbol, delta: `+${least}` }] : [])],
      fee: { amount: trim(formatUnits(fee, decimals)), asset: symbol, usd: Number(feeUsd.toFixed(4)), to: collector },
      feePaidBy: 'you',
    }
    if (risks.some((x) => x.level === 'block')) return { id: null, challenge: null, preview, blocked: true }

    const { op, hash } = await buildOperation(n, sp, k.address, first, owners !== null, calls)
    await this.assertDeposit(n, sp, op)

    const id = randomToken(16)
    const request = { wallet: i.wallet, publicKey: i.publicKey, network: n.id, to, asset: i.asset, amount: i.amount, ...(i.burn ? { burn: i.burn } : {}), ...(kyber ? { toNative: { minOut: least } } : {}), ...(swap ? { swap: { minOut: formatUnits(swap.minOut, 6), tier: swap.tier } } : {}) }
    await ctx.redis.set(`evm:prep:${id}`, JSON.stringify({ op: opOut(op), hash, ownerIndex, network: n.id, wallet: i.wallet, request, preview }), 'EX', 240)
    // The operation itself, so the device can recompute the hash and check the calls before it signs (T-1).
    return { id, challenge: hash, op: opOut(op), chainId: n.chain.id, ownerIndex, preview, blocked: false, request, ...(swap ? { swap: { ...request.swap, least: formatUnits(swap.least, 6), expected: formatUnits(swap.out, 6) } } : {}), ...(kyber ? { toNative: { minOut: least, expected: trim(formatUnits(kyber.out, 18)) } } : {}) }
  }

  async submit(req: Request) {
    const ctx = this.ctx
    this.on()
    const i = parseBody(req, submitSchema)
    const prep = await this.taken(i.id)
    if (prep.code || !prep.request.publicKey) throw bad('That request is for a recovery code to sign.')
    const key = decodeB64(i.publicKey)
    if (!sameKey(key, decodeB64(prep.request.publicKey))) throw bad('That passkey is not the one this was prepared for.')
    const a = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    const v = verifyAssertion(a, { publicKey: compressed(key), challenge: Buffer.from(prep.hash.slice(2), 'hex'), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
    if (!v.ok) throw new ApiError(401, 'unauthorized', `The passkey signature was refused: ${v.reason}.`)
    const rs = normalizeSignature(a.signature)
    if (!rs) throw bad('That passkey signature could not be read.')
    // USDC to the owner's own Stellar account, and changes to the wallet's keys, take nothing out of it.
    const r = prep.request
    const native = r.asset === 'native' ? (evmNet(ctx, prep.network) as EvmNet).native.gecko : null
    const giveBack = r.burn || r.toNative || r.owners || r.unlink ? null : await takeNight(ctx, prep.wallet, { cents: () => centsOf(ctx, r.amount, native) })
    try {
      return await this.send(prep, walletSignature(prep.ownerIndex, a.authenticatorData, a.clientDataJSON, rs))
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'refused' || e.code === 'limit')) await giveBack?.()
      throw e
    }
  }

  /** Sends a prepared operation whose signature was checked, and records it. */
  private async send(prep: Prep, signature: Hex) {
    const ctx = this.ctx
    const n = evmNet(ctx, prep.network) as EvmNet
    const op = { ...opIn(prep.op), signature }
    const sent = { chain: n.id.split('-')[0]!, network: n.id, wallet: prep.wallet, to: prep.request.to, ...(prep.request.unlink ? { from: prep.request.to } : {}), asset: prep.request.asset === 'native' ? n.native.symbol : prep.request.asset, amount: prep.request.amount }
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
    if (!n.userGas) await countOp(ctx, n.id)
    // Kept until its end is known, so a second send can't be made on top of it.
    else if (res.pending && res.opHash) await ctx.redis.set(`evm:pending:${prep.wallet}:${n.id}`, res.opHash, 'EX', 1800)
    await chainEvent(ctx, { ...sent, txHash: res.hash, opHash: res.pending ? res.opHash : null, status: res.pending ? 'pending' : res.success ? 'confirmed' : 'failed' })
    if (!res.success && !res.pending) throw new ApiError(422, 'refused', `The transaction ran on ${n.name} but did not go through. Nothing was sent${n.userGas ? ', though the network kept its fee' : ''}. ${res.explorer}`)
    const { link, unlink } = prep.request
    // The network is asked again whenever the link is looked at, so a miss here only delays the label.
    if (link || unlink) await (unlink ? linkClosed(ctx, unlink, { to: prep.request.to, tx: res.hash, pending: res.pending }) : res.pending ? Promise.resolve() : linkMade(ctx, link!)).catch((e: Error) => ctx.log.warn({ link: link ?? unlink, err: e.message }, 'evm link not updated'))
    // A swap out of this wallet pays the bridge's one-time address: tell it now. Not waited for.
    if (res.success && !link && !unlink && !prep.request.burn && !prep.request.toNative && !prep.request.owners) void depositSent(ctx, { to: sent.to, symbol: sent.asset, amount: sent.amount, hash: res.hash })
    if (prep.request.burn) {
      // The money is burned now: record it so the mint is followed through. Retried, and loud if it still fails (the burn tx is in the chain event).
      const swapped = prep.request.swap
      const burned = { address: prep.wallet, network: n.id, amount: swapped?.minOut ?? prep.request.amount, burnTx: res.hash, ...(swapped ? { from: { amount: prep.request.amount, asset: n.native.symbol } } : {}) }
      let saved = false
      for (let t = 0; t < 3 && !saved; t++) {
        saved = await recordBurn(ctx, burned).then(() => true, () => false)
      }
      // Kept in Redis for the burn worker to record, so a database blip cannot leave the burn untracked.
      if (!saved) await ctx.redis.rpush('cctp:unrecorded', JSON.stringify(burned)).catch(() => {})
      if (!saved) ctx.log.error({ wallet: prep.wallet, network: n.id, burnTx: res.hash, amount: prep.request.amount }, 'cctp: a USDC burn to Stellar was sent but could not be recorded')
    }
    const did = prep.request.owners
    if (did || prep.code)
      await event(ctx, { address: prep.wallet, kind: 'recovery', txHash: res.hash || null, status: res.pending ? 'pending' : 'confirmed', title: did === 'set' ? `Recovery code set on ${n.name}` : did === 'off' ? `Recovery code removed from ${n.name}` : did === 'devices' ? `Devices updated on ${n.name}` : did ? `Recovery code used to restore ${n.name}` : `Recovery code used to move money out on ${n.name}` }).catch(() => {})
    return { hash: res.hash, explorer: res.explorer, network: n.id, ...(res.pending ? { pending: true } : {}) }
  }

  /** Who is signing: the passkey must be one of the wallet's, and already an owner on this network (or the one it is created with). */
  private async signerOn(n: EvmNet, wallet: string, publicKey: string) {
    const k = await this.keys(wallet)
    const mine = decodeB64(publicKey)
    if (!k.passkeys.some((p) => sameKey(p, mine))) throw new ApiError(403, 'forbidden', 'This passkey is not one of the wallet’s.')
    const me = ownerOf(mine)
    const first = ownerOf(k.first)
    const owners = await ownersOn(n, k.address)
    const ownerIndex = owners ? owners.findIndex((o) => o.toLowerCase() === me.toLowerCase()) : me.toLowerCase() === first.toLowerCase() ? 0 : -1
    if (ownerIndex < 0) throw new ApiError(409, 'not_owner', `This device isn't on your ${n.name} wallet yet. On the device you first set Klyro up on, open Security, then Devices, to add it.`)
    return { address: k.address, first, owners, deployed: owners !== null, ownerIndex, sync: ownerSync(k.address, owners ?? [first], k.passkeys.map(ownerOf), me) }
  }

  private async overDaily(n: EvmNet, wallet: string) {
    return Number((await this.ctx.redis.get(`evm:ops:${wallet}:${n.id}:${today()}`)) ?? 0) >= this.ctx.cfg.EVM_SPONSOR_DAILY_OPS
  }

  /** Money into a claim link: a payment to the link's own wallet. The fee also covers the gas of claiming it, or of taking it back. */
  async linkPrepare(wallet: string, req: Request) {
    const ctx = this.ctx
    const sp = this.on()
    const i = parseBody(req, linkSchema)
    const n = evmNet(ctx, i.network)
    if (!n) throw bad('That network is not available.', 'network_mismatch')
    await assertChainEnabled(ctx, 'evm', n.id)
    await assertNotLocked(ctx, wallet)
    const native = i.asset === 'native'
    if (n.userGas) throw unavailable(`Links can't be made on ${n.name}: whoever opens one would need ${n.native.symbol} for the fee.`, 'unsupported')
    const symbol = native ? n.native.symbol : 'USDC'
    const decimals = native ? 18 : 6
    if ((i.amount.split('.')[1] ?? '').length > decimals) throw bad(`${symbol} has at most ${decimals} decimals.`)
    const units = parseUnits(i.amount, decimals)
    if (units <= 0n) throw bad('Enter an amount.')
    const s = await this.signerOn(n, wallet, i.publicKey)
    const [bal, feeOf, night, over] = await Promise.all([
      balancesOn(n, s.address),
      this.feeFor(n, !s.deployed, s.sync.length + 2, expectedGas(true, 1), s.sync.length, true),
      nightRisk(ctx, wallet, { cents: () => centsOf(ctx, i.amount, native ? n.native.gecko : null) }),
      this.overDaily(n, wallet),
    ])
    const { fee, feeUsd } = feeOf(i.asset)
    const have = native ? bal.native : bal.usdc
    const text = (v: bigint) => trim(formatUnits(v, decimals))
    const collector = feeCollector(ctx, n, sp)
    const risks: { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[] = night ? [night] : []
    if (have < units + fee) risks.push({ level: 'block', code: 'balance', title: `Not enough ${symbol}`, explain: `This needs ${text(units + fee)} ${symbol} with the fee. The wallet holds ${text(have)} on ${n.name}.` })
    if (over) risks.push({ level: 'block', code: 'limit', title: 'Daily limit reached', explain: `A wallet can make ${ctx.cfg.EVM_SPONSOR_DAILY_OPS} ${n.name} transactions a day. Try again tomorrow.` })
    const preview = {
      title: `Make a ${i.amount} ${symbol} link`,
      summary: `The first person to open the link gets ${i.amount} ${symbol} on ${n.name}. Until then you can take it back. Fee: ${text(fee)} ${symbol} (about $${feeUsd.toFixed(feeUsd < 0.1 ? 3 : 2)}), which also covers the claim.`,
      network: n.id,
      risks,
      effects: [{ asset: symbol, delta: `-${text(units + fee)}` }],
      fee: { amount: text(fee), asset: symbol, usd: Number(feeUsd.toFixed(4)), to: collector },
      feePaidBy: 'you',
    }
    if (risks.some((r) => r.level === 'block')) return { id: null, challenge: null, preview, blocked: true }
    const key = i.key.toLowerCase()
    const address = evmLinkAddress(key, s.address)
    const { op, hash } = await buildOperation(n, sp, s.address, s.first, s.deployed, [...s.sync, transferCall(n, i.asset, address, units), transferCall(n, i.asset, collector, fee)])
    await this.assertDeposit(n, sp, op)
    await keepLink(ctx, { key, address: address.toLowerCase(), wallet, sender: s.address.toLowerCase(), network: n.id, asset: i.asset, amount: i.amount, note: i.note?.trim() || null })
    return this.keep({ op: opOut(op), hash, ownerIndex: s.ownerIndex, network: n.id, wallet, request: { publicKey: i.publicKey, to: address, asset: i.asset, amount: i.amount, link: key } }, n, preview)
  }

  /** Takes an unclaimed link's money back into the wallet that made it. Any of the wallet's devices can. */
  async linkCancel(wallet: string, key: string, req: Request) {
    const ctx = this.ctx
    const sp = this.on()
    const i = parseBody(req, passkeyBody)
    const row = await findLink(ctx, key)
    if (!row || row.wallet !== wallet) throw notFound('That link is not yours.')
    const n = evmNet(ctx, row.network)
    if (!n) throw bad('That network is not available.', 'network_mismatch')
    await assertChainEnabled(ctx, 'evm', n.id)
    if (n.userGas) throw unavailable(`Links on ${n.name} can't be changed right now. The money is still in the link.`, 'unsupported')
    const { link, held } = await settleLink(ctx, n, row)
    if (link.status === 'claimed') throw new ApiError(409, 'claimed', 'Someone already claimed this link, so there is nothing to take back.')
    if (!held) throw new ApiError(409, 'cancelled', 'This link is already closed.')
    if (await this.overDaily(n, wallet)) throw new ApiError(429, 'limit', `A wallet can make ${ctx.cfg.EVM_SPONSOR_DAILY_OPS} ${n.name} transactions a day. Try again tomorrow.`)
    const s = await this.signerOn(n, wallet, i.publicKey)
    if (s.address.toLowerCase() !== link.sender) throw new ApiError(403, 'forbidden', `This link was made by another ${n.name} wallet.`)
    const symbol = link.asset === 'native' ? n.native.symbol : 'USDC'
    const back = evmLinkCancel({ key: link.key, owner: link.sender, asset: link.asset, amount: link.amount, usdc: n.usdc }).map((c, x) => ({ to: c.target, value: c.value, data: c.data, gas: x === 0 ? 320_000n : 140_000n }))
    const { op, hash } = await buildOperation(n, sp, s.address, s.first, s.deployed, [...s.sync, ...back])
    await this.assertDeposit(n, sp, op)
    const preview = { title: `Cancel the ${link.amount} ${symbol} link`, summary: `Nobody can claim it after this. The money goes back to your ${n.name} wallet. There is no fee.`, network: n.id, risks: [], effects: [{ asset: symbol, delta: `+${link.amount}` }], fee: { amount: '0', asset: symbol, usd: 0 }, feePaidBy: 'klyro' }
    return this.keep({ op: opOut(op), hash, ownerIndex: s.ownerIndex, network: n.id, wallet, request: { publicKey: i.publicKey, to: s.address, asset: link.asset, amount: link.amount, unlink: link.key } }, n, preview)
  }

  links(wallet: string) {
    return linksOf(this.ctx, wallet)
  }

  link(key: string) {
    return publicLink(this.ctx, key)
  }

  async claimPrepare(key: string, req: Request) {
    const sp = this.on()
    const { to } = parseBody(req, claimSchema)
    return prepareClaim(this.ctx, sp, key, getAddress(to), (n, op) => this.assertDeposit(n, sp, op))
  }

  async claimSubmit(key: string, req: Request) {
    this.on()
    const i = parseBody(req, claimSubmitSchema)
    return submitClaim(this.ctx, key, i.id, i.signature as Hex)
  }

  /** This account's USDC sent to it from an EVM wallet through Circle, and where each one is. */
  async burns(wallet: string) {
    return { items: await burnsOf(this.ctx, wallet) }
  }
}
