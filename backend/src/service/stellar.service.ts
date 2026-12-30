/**
 * /v1/stellar: the Klyro passkey account on Stellar (Soroban).
 *
 *   prepare  structured action -> the one invocation it maps to, simulated, explained and
 *            risk-checked; returns the 32-byte payload the passkey signs
 *   submit   the passkey's WebAuthn assertion -> checked here (origin, rpId, key on the
 *            account), attached to the auth entry and sent; the contract checks it again
 *
 * The paymaster is the source of every transaction, so users never hold XLM for fees.
 */

import { CHAINS } from './stellar/bridge'
import { arrivesFor, paidFromAbroad } from './stellar/arrives'
import { coin } from './cctp/swap'
import { assertNotLocked } from './stellar/locks'
import { loginChallenge } from './auth/login-challenge'
import { provision } from './identity.service'
import { assertChainEnabled } from '../chains/switches'
import { Injectable } from '@nestjs/common'
import type { Response } from 'express'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { createHash, randomBytes } from 'node:crypto'
import { Address, Keypair, StrKey, nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound, unauthorized, unavailable } from '../exception/errors'
import { b64Field } from '../dtos/common.dto'
import { rateLimit } from '../utils/ratelimit'
import { b64url, decodeB64, randomToken } from '../utils/encoding'
import { isLegacyOrigin, matchRpId, normalizeSignature, verifyAssertion } from './auth/webauthn'
import { PRICING } from './connect/connect'
import { feeOn, hasFee, type FeePaidBy } from './connect/amounts'
import { approveSchedule } from './connect/schedules'
import { share, sharedWith, unshare } from './connect/shared'
import { accountAddressOffline, createAccount, jointSignature, passkeySignature, prepare, read, server, sessionSignature, submit, uncompressed } from './stellar/core'
import { explorerTx, stellarNet, tokens } from './stellar/net'
import { readAccount, readSession, health, view } from './stellar/state'
import { scanIncoming } from './stellar/incoming'
import { reasons } from './stellar/from-klyro'
import { sendsOf } from './chain-events'
import { claimGiveaway, createGiveaway, giveawayInput, listGiveaways, publicGiveaway, stopGiveaway } from './stellar/giveaways'
import { createRule, listRules, ruleInput, stopRule } from './stellar/automations'
import { cancelPayday, payday, paydayInput, setPayday } from './stellar/payday'
import { cancelHeld, heldInput, holdPayment, nightGuard, nightInput, nightRisk, setNightGuard, settleHeld, surelyRefused, takeNight } from './stellar/night-guard'
import { build, buildWithFees, counterparties, describe, effects, fromUnits, short, stellarAction, stellarAddress, amount as amountField, toUnits, tokenOf, type FeeTransfer, type StellarAction } from './stellar/actions'
import { assess } from './stellar/risk'
import { MIN_STARTING_XLM, openActivation } from './stellar/activations'
import { insights, monthSummary, search, wrapped } from './stellar/insights'
import { lastUpkeep } from './stellar/upkeep'
import { memoRequired } from './stellar/memo-required'
import { transparency } from './stellar/transparency'
import { createStarknetAccount, walletAccount } from './starknet/wallet'
import { jointChallenge } from '../gateway/joint'
import { approvalKey, settleApproval as settleShared } from './approvals'
import { starknetNet } from './starknet/net'
import { verifiedMerchants } from './stellar/merchants'
import { encryptSecret } from './stellar/secrets'
import { event, seenDevice } from './stellar/events'
import { findName } from './ids/registry'
import { assertConfirmed, isConfirmed, markConfirmed } from './auth/confirmed'
import { safeWebhookUrl } from './stellar/webhooks'
import { pushEnabled, pushTo, removePushSubscription, savePushSubscription } from './stellar/push'
import { usdPrice } from '../gateway/market'
import { PREP_TTL, TOKEN_TTL, accountExists, afterSuccess, checkRequest, describeAgent, explainChainError, knownRecipients, markPaid, net, pubKeyField, sponsoredToday, settingsToday, swapFeeOn, usdcFee, feesOwed, changeFeesOwed } from './stellar/wallet'

/** A computer's payment waiting for the phone's approval. */
/** What the approving device needs to check one part itself: the action and what was built for it. */
type CheckablePart = { network: 'stellar' | 'starknet'; id: string; payload: string; action: unknown; entry?: string; validUntil?: number; account?: string; calls?: unknown; nonce?: string; expiresAt?: number }
type Approval = { address: string; prepId: string; kind?: 'stellar' | 'starknet' | 'joint'; jointId?: string; status: 'pending' | 'approved' | 'declined' | 'failed'; device: string; at: number; preview: unknown; payload: string; validUntil: number; action?: unknown; entry?: string; parts?: CheckablePart[]; hashes?: string[]; result?: unknown; error?: string }

/** A prepared part as the approving device checks it, or null when it expired. */
async function checkablePart(ctx: Ctx, network: 'stellar' | 'starknet', id: string): Promise<CheckablePart | null> {
  const raw = await ctx.redis.get(network === 'starknet' ? `sn:prep:${id}` : `st:prep:${id}`)
  if (!raw) return null
  const p = JSON.parse(raw) as { payload: string; action: unknown; entry?: string; validUntil?: number; address?: string; calls?: unknown; nonce?: string; expiresAt?: number }
  return network === 'stellar'
    ? { network, id, payload: p.payload, action: p.action, entry: p.entry, validUntil: p.validUntil }
    : { network, id, payload: p.payload, action: p.action, account: p.address, calls: p.calls, nonce: p.nonce, expiresAt: p.expiresAt }
}

/** Helpers shared by this service's routes. */
/** An address from the URL. A bad one is the caller's mistake (400), not a server error. */
const anAddress = (s: string) => {
  const r = stellarAddress.safeParse(s)
  if (!r.success) throw bad('That is not a Stellar address.', 'bad_address')
  return r.data
}

const helpers = (ctx: Ctx) => {

  /**
   * Signing a computer in from a phone (like WhatsApp Web). The computer opens a request and shows
   * it as a QR code; the phone, signed in with its passkey, approves it; the computer, polling, gets
   * a session for that account once. The computer holds no key: every payment still needs the
   * passkey. Requests last 10 minutes and are good for one approval and one pickup.
   */
  const HANDOFF_TTL = 600

  /**
   * Approving a computer's payment on the phone. The computer (signed in without a key) prepares
   * the payment as usual and files the prepared transaction here; the phone lists it, shows the
   * server's own preview, signs the exact payload with its passkey and submits it through /submit,
   * which records the outcome. The computer only learns what /submit actually did.
   */
  const apKey = approvalKey
  const settleApproval = (prepId: string, out: { status: 'approved' | 'failed'; result?: unknown; error?: string }) => settleShared(ctx, prepId, out)
  async function readApproval(address: string, id: string) {
    const raw = await ctx.redis.get(apKey(id))
    if (!raw) return null
    const a = JSON.parse(raw) as Approval
    return a.address === address ? a : null
  }

  return { HANDOFF_TTL, apKey, settleApproval, readApproval }
}

/**
 * Checked again just before sending: a request can lapse while its review is open (a cash-out's
 * Linq order lasts 10 minutes), and paying a lapsed one would send money nobody will pay out.
 */
async function requestStillOpen(ctx: Ctx, id: string) {
  const { rows } = await ctx.db.query(
    `select p.status, p.expires_at, c.status as cashout_status from payment_requests p left join cashout_orders c on c.request_id = p.id where p.id = $1`,
    [id],
  )
  const r = rows[0]
  const lapsed = !r || r.status !== 'open' || (r.expires_at && new Date(r.expires_at) < new Date()) || (r.cashout_status && r.cashout_status !== 'awaiting_deposit')
  if (lapsed) throw bad(r?.cashout_status ? 'This cash-out timed out before it was sent, so nothing was taken. Start the cash-out again.' : 'This payment request has closed, so nothing was sent.', 'request_closed')
}

@Injectable()
export class StellarService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** Price for an XLM ⇄ USDC swap through Soroswap, and the minimum out at the given slippage. */
  async getSwapQuote(query: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const q = query(z.object({ from: z.enum(['XLM', 'USDC']), to: z.enum(['XLM', 'USDC']), amount: amountField, slippageBps: z.coerce.number().int().min(10).max(500).default(50) }))
    if (q.from === q.to) throw bad('Pick two different tokens.')
    const t = tokens(n)
    // Klyro's fee comes out of the amount; the pool gets the rest.
    const fee = swapFeeOn(ctx, toUnits(q.amount))
    const swapped = toUnits(q.amount) - fee
    if (swapped <= 0n) throw bad('That amount is too small to swap.')
    let out: bigint
    try {
      const amounts = (await read(n, n.swapRouter, 'router_get_amounts_out', [nativeToScVal(swapped, { type: 'i128' }), xdr.ScVal.scvVec([new Address(t[q.from].contract).toScVal(), new Address(t[q.to].contract).toScVal()])])) as bigint[]
      out = BigInt(amounts[amounts.length - 1])
    } catch (e) {
      throw new ApiError(422, 'no_route', 'Soroswap has no route for this swap right now.', { simulation: (e as Error).message.slice(0, 200) })
    }
    const min = (out * BigInt(10_000 - q.slippageBps)) / 10_000n
    return { from: q.from, to: q.to, amount: q.amount, fee: fromUnits(fee), feeBps: ctx.cfg.STELLAR_SWAP_FEE_BPS, amountOut: fromUnits(out), minOut: fromUnits(min), slippageBps: q.slippageBps, price: Number(out) / Number(swapped), router: n.swapRouter, network: n.name, deadline: Math.floor(Date.now() / 1000) + 600 }
  }

  async getConfig(res: Response) {
    const ctx = this.ctx
    const n = stellarNet(ctx)
    if (!n) return ({ enabled: false })
    const latest = await ctx.redis.get('st:latestWasm').catch(() => null) ?? (await view(n, n.factoryId, 'account_wasm').then((h) => Buffer.from(h as Uint8Array).toString('hex'), () => null))
    if (latest) await ctx.redis.set('st:latestWasm', latest, 'EX', 600).catch(() => {})
    return ({
      enabled: true,
      network: n.name,
      factory: n.factoryId,
      paymaster: n.paymaster.publicKey(),
      rpId: ctx.cfg.WEBAUTHN_RP_ID,
      tokens: Object.values(tokens(n)),
      usdcIssuer: n.usdcIssuer,
      latestWasm: latest,
      sponsoredPerDay: ctx.cfg.STELLAR_SPONSORED_PER_DAY,
      explorer: n.name === 'mainnet' ? 'https://stellar.expert/explorer/public' : 'https://stellar.expert/explorer/testnet',
    })
  }

  /** Public figures for /transparency: contracts, fee payer, totals. Nothing about any one person. */
  async getTransparency() {
    const t = await transparency(this.ctx)
    if (!t) throw unavailable('Stellar is not configured on this server.')
    return t
  }

  async getHealth() {
    const ctx = this.ctx
    const up = await lastUpkeep(ctx)
    // Contract rent and paymaster funds from the hourly upkeep (no secrets: balances are public on-chain).
    return { network: net(ctx).name, ...(await health(net(ctx))), upkeep: up ? { at: up.at, rent: up.rent, paymaster: up.paymaster } : null }
  }

  async postAccounts(ipHash: string, body: Reader, origin?: string) {
    const ctx = this.ctx
    // A legacy domain still signs for its existing wallets, but a wallet made there would be bound to
    // the current rpId while its passkey belongs to the old one: it could never sign. Refuse it.
    if (isLegacyOrigin(origin, ctx.cfg.rpIds)) throw bad(`Klyro has moved. Create your wallet at https://${ctx.cfg.WEBAUTHN_RP_ID}.`, 'moved')
    const n = net(ctx)
    const i = body(z.object({ publicKey: pubKeyField, credentialId: z.string().min(1).max(1024), label: z.string().min(1).max(60).default('First device'), ref: z.string().trim().max(60).optional(), app: z.string().max(64).optional(), device: z.string().min(8).max(64).optional() }))
    const key = uncompressed(decodeB64(i.publicKey))
    /*
     * Lazy creation: the address is derived from the passkey and can receive money at once, but
     * the contract is deployed (paid by Klyro) only at the first outgoing transaction, and only
     * once the account holds money. A sign-up that never transacts costs Klyro nothing, which
     * also makes fake sign-ups free to ignore.
     */
    let address
    try {
      address = accountAddressOffline(n, key, ctx.cfg.WEBAUTHN_RP_ID)
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message }, 'stellar address failed')
      throw unavailable('Could not reach Stellar right now. Try again in a minute.')
    }
    const fresh = await ctx.db.query('insert into stellar_accounts (address, network, public_key, credential_id) values ($1,$2,$3,$4) on conflict (address) do nothing returning address', [address, n.name, Buffer.from(key), i.credentialId])
    await ctx.db.query('insert into stellar_devices (address, public_key, credential_id, label) values ($1,$2,$3,$4) on conflict do nothing', [address, Buffer.from(key), i.credentialId, i.label])
    if (fresh.rowCount) {
      if (i.ref) await this.recordReferral(address, i.ref).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'referral not recorded'))
      // Which developer's app brought them, for staff. An unknown app is ignored.
      if (i.app) await ctx.db.query('update stellar_accounts set app_id = (select id from dev_apps where id = $2 and revoked_at is null) where address = $1', [address, i.app])
      await event(ctx, { address, kind: 'account', title: 'Account created', detail: { device: i.label, feeMode: 'creation' }, ipHash: ipHash })
    }
    await seenDevice(ctx, address, i.device)
    // The identity and its Stellar account were made by the insert above (migrations 052, 053); derive
    // the rest. Never fails sign-up: each chain records its own trouble.
    await provision(ctx, address).catch((e) => ctx.log.warn({ err: (e as Error).message, address }, 'provisioning failed'))
    // One Klyro wallet, two accounts: the Starknet one is registered now and deployed in the background.
    let starknet: string | null = null
    try {
      starknet = await this.starknetFor(address)
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message, address }, 'starknet account not registered')
    }
    return { address, starknet, tx: null, explorer: null, deployed: await accountExists(n, address) }
  }

  /** Registers the wallet's Starknet account and deploys it without waiting (retried on later reads). */
  private async starknetFor(wallet: string) {
    const ctx = this.ctx
    const sn = starknetNet(ctx)
    if (!sn) return null
    const a = await walletAccount(ctx, sn, wallet)
    if (!a.deployed) void createStarknetAccount(ctx, wallet).catch((e) => ctx.log.warn({ err: (e as Error).message, wallet }, 'starknet deploy failed'))
    return a.address
  }

  /**
   * Remembers who invited a new wallet, from the invite link's @username or address. Only for a
   * wallet with no inviter yet, and never itself; an unknown invite is ignored.
   */
  private async recordReferral(address: string, ref: string) {
    const ctx = this.ctx
    const r = ref.replace(/^@/, '').toLowerCase()
    const { rows } = /^g[a-z2-7]{55}$/.test(r)
      ? await ctx.db.query('select address from stellar_accounts where address = $1', [r.toUpperCase()])
      : /^[a-z0-9_]{3,20}$/.test(r)
        ? await findName(ctx.db, r).then((u) => ({ rows: u ? [u] : [] }))
        : { rows: [] }
    const by = rows[0]?.address as string | undefined
    if (!by || by === address) return
    await ctx.db.query('update stellar_accounts set referred_by = $2 where address = $1 and referred_by is null', [address, by])
  }

  /** The wallets this wallet invited, newest first: their @username if they have one, and when they joined. */
  async getAccountsByAddressReferrals(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query(
      `select a.created_at, u.name
         from stellar_accounts a left join stellar_usernames u on u.address = a.address
        where a.referred_by = $1
        order by a.created_at desc limit 100`,
      [wallet],
    )
    const { rows: count } = await ctx.db.query('select count(*)::int as n from stellar_accounts where referred_by = $1', [wallet])
    return { count: count[0].n as number, items: rows.map((x) => ({ name: (x.name as string | null) ?? null, joinedAt: x.created_at as Date })) }
  }

  /** The account for a passkey on this deployment, deployed or not (sign-in on a new device). */
  async getAccountsLookup(query: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const q = query(z.object({ publicKey: pubKeyField }))
    const key = uncompressed(decodeB64(q.publicKey))
    // A device added to a wallet (or the passkey a wallet was recovered to) finds that wallet.
    const device = (await ctx.db.query<{ address: string }>('select address from stellar_devices where public_key = $1 and removed_at is null order by added_at desc limit 1', [Buffer.from(key)])).rows[0]
    if (device) return { address: device.address, exists: true, deployed: await accountExists(n, device.address) }
    // The current relying party first, then legacy ones (a wallet restored from a backup made on the old domain).
    let first: { address: string; exists: boolean; deployed: boolean } | null = null
    for (const rp of ctx.cfg.rpIds) {
      const address = accountAddressOffline(n, key, rp)
      const deployed = await accountExists(n, address)
      // `exists`: Klyro knows this account (it may not be deployed yet: see postAccounts).
      const known = deployed || (await ctx.db.query('select 1 from stellar_accounts where address = $1', [address])).rowCount! > 0
      if (known) return { address, exists: true, deployed }
      first ??= { address, exists: false, deployed }
    }
    return first!
  }

  async getAccountsByAddressState(addressParam: string) {
    const ctx = this.ctx
    const n = net(ctx)
    const address = anAddress(addressParam)
    const [s, { rows }, owed] = await Promise.all([
      readAccount(n, address),
      ctx.db.query('select public_key, label, credential_id, added_at, last_used_at, removed_at from stellar_devices where address = $1', [address]),
      feesOwed(ctx, address),
    ])
    const labels = new Map(rows.map((d) => [Buffer.from(d.public_key).toString('base64'), d]))
    // Not deployed yet (lazy creation): its one passkey is the one it was created with.
    const passkeys = s.exists ? s.passkeys : rows.filter((d) => !d.removed_at).map((d) => Buffer.from(d.public_key).toString('base64'))
    return ({
      ...s,
      passkeys,
      /** USDC in fees owed from before fees were taken on the spot: the next payment settles them. */
      feesOwed: fromUnits(owed),
      limits: Object.fromEntries(Object.entries(s.limits).map(([k, v]) => [tokenOf(n, k).symbol, { contract: k, perTx: fromUnits(v.perTx), daily: fromUnits(v.daily), spentToday: fromUnits(v.spentToday) }])),
      balances: Object.fromEntries(Object.entries(s.balances).map(([k, v]) => [k, fromUnits(v)])),
      devices: passkeys.map((k) => {
        const d = labels.get(k)
        return { publicKey: k, label: d?.label ?? 'Unnamed passkey', credentialId: d?.credential_id ?? null, addedAt: d?.added_at ?? null, lastUsedAt: d?.last_used_at ?? null }
      }),
    })
  }

  async postAuthChallenge(body: Reader) {
    const ctx = this.ctx
    const i = body(z.object({ address: stellarAddress }))
    // The passkey signs sha256(KLYRO_LOGIN_V1 || nonce), never a raw server value (T-1).
    const nonce = randomBytes(32)
    const challenge = loginChallenge(nonce)
    const id = randomToken(16)
    await ctx.redis.set(`st:ch:${id}`, JSON.stringify({ address: i.address, challenge: b64url(challenge) }), 'EX', 300)
    return { id, nonce: b64url(nonce), challenge: b64url(challenge) }
  }

  /** * Sign-in with a passkey this device has not seen (synced to a new browser or phone): no address
   * is known up front. The server finds the passkey by its credential ID, verifies the signature
   * against the key stored at account creation, and checks the key is still on the account on-chain. */
  async postAuthDiscover() {
    const ctx = this.ctx
    const nonce = randomBytes(32)
    const challenge = loginChallenge(nonce)
    const id = randomToken(16)
    await ctx.redis.set(`st:dch:${id}`, b64url(challenge), 'EX', 300)
    return { id, nonce: b64url(nonce), challenge: b64url(challenge) }
  }

  async postAuthDiscoverVerify(ipHash: string, body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const i = body(z.object({ id: z.string().max(64), assertion: z.object({ credentialId: z.string().min(1).max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }), device: z.string().min(8).max(64).optional() }))
    const challenge = await ctx.redis.getdel(`st:dch:${i.id}`)
    if (!challenge) throw unauthorized('That sign-in request expired. Try again.')
    // Credential IDs were stored as the browser sent them: accept base64url or base64, padded or not.
    const raw = Buffer.from(i.assertion.credentialId.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
    const ids = [...new Set([i.assertion.credentialId, raw.toString('base64url'), raw.toString('base64'), raw.toString('base64').replace(/=+$/, '')])]
    const { rows } = await ctx.db.query(
      `select d.address, d.public_key, d.credential_id, d.label from stellar_devices d join stellar_accounts a on a.address = d.address
       where d.credential_id = any($1) and d.removed_at is null and a.network = $2`,
      [ids, n.name],
    )
    const assertion = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    for (const d of rows) {
      const key = new Uint8Array(d.public_key)
      const rpId = matchRpId(assertion.authenticatorData, ctx.cfg.rpIds)
      const v = verifyAssertion(assertion, { publicKey: key, challenge: decodeB64(challenge), origins: ctx.cfg.webauthnOrigins, rpId, storedSignCount: 0 })
      if (!v.ok) continue
      const st = await readAccount(n, d.address)
      // Not deployed yet: the address is derived from its first passkey, so that proves it.
      if (st.exists ? !st.passkeys.includes(Buffer.from(key).toString('base64')) : accountAddressOffline(n, key, rpId) !== d.address) continue
      const token = randomToken(32)
      await ctx.redis.set(`st:tok:${createHash('sha256').update(token).digest('hex')}`, d.address, 'EX', TOKEN_TTL)
      await markConfirmed(ctx, token)
      await ctx.db.query('update stellar_devices set last_used_at = now() where address = $1 and public_key = $2', [d.address, Buffer.from(key)])
      // The passkey can be synced to this browser, or this browser can be one that signed out: only a
      // browser the wallet has never seen counts as a new device (and gets the security email).
      const known = await seenDevice(ctx, d.address, i.device)
      await event(ctx, { address: d.address, kind: 'sign_in', title: known ? 'Signed in' : 'Signed in on a new device', detail: { device: i.assertion.credentialId.slice(0, 12) }, ipHash: ipHash })
      // The app keeps passkeys as compressed P-256 points (33 bytes): 02/03 by y's parity, then x.
      const compressed = Buffer.concat([Buffer.from([key[64] & 1 ? 3 : 2]), Buffer.from(key.slice(1, 33))])
      return ({ token, address: d.address, publicKey: compressed.toString('base64'), credentialId: d.credential_id, label: d.label, expiresIn: TOKEN_TTL })
    }
    throw unauthorized('No Klyro account uses this passkey. Create an account instead.')
  }

  async postHandoff(userAgentH: string | undefined) {
    const ctx = this.ctx
    const { HANDOFF_TTL } = helpers(ctx)
    const id = randomToken(18)
    const ua = (userAgentH ?? '').slice(0, 300)
    await ctx.redis.set(`st:ho:${id}`, JSON.stringify({ status: 'pending', ua, at: Date.now() }), 'EX', HANDOFF_TTL)
    return { id, expiresIn: HANDOFF_TTL }
  }

  async getHandoffById(id: string) {
    const ctx = this.ctx
    const key = `st:ho:${id}`
    const raw = await ctx.redis.get(key)
    if (!raw) return ({ status: 'expired' })
    const h = JSON.parse(raw) as { status: string; session?: Record<string, unknown> }
    if (h.status !== 'approved') return ({ status: h.status })
    // Handed over once: the first poll after approval takes the session, later ones see nothing.
    if (!(await ctx.redis.getdel(key))) return ({ status: 'expired' })
    return { status: 'approved', ...h.session }
  }

  /** What the phone shows before approving: which browser is asking. */
  async getHandoffByIdInfo(id: string) {
    const ctx = this.ctx
    const raw = await ctx.redis.get(`st:ho:${id}`)
    if (!raw) return ({ status: 'expired' })
    const h = JSON.parse(raw) as { status: string; ua: string; at: number }
    return { status: h.status, device: describeAgent(h.ua), requestedAt: new Date(h.at).toISOString() }
  }

  async postAccountsByAddressHandoffByIdApprove(id: string, wallet: string, ipHash: string, body: Reader, authorizationH?: string) {
    const ctx = this.ctx
    const address = wallet
    const i = body(z.object({ publicKey: pubKeyField }))
    const key = `st:ho:${id}`
    const raw = await ctx.redis.get(key)
    if (!raw) throw new ApiError(410, 'handoff_expired', 'That sign-in code expired. Show a new one on your computer.')
    const h = JSON.parse(raw) as { status: string; ua: string; at: number }
    if (h.status !== 'pending') throw new ApiError(409, 'handoff_used', 'That sign-in code was already used.')
    // The passkey the computer will use to ask for signatures: one of this account's own devices.
    const pk = Buffer.from(uncompressed(decodeB64(i.publicKey)))
    const d = (await ctx.db.query('select credential_id, label from stellar_devices where address = $1 and public_key = $2 and removed_at is null', [address, pk])).rows[0]
    if (!d) throw bad('That passkey is not on this account.')
    const token = randomToken(32)
    await ctx.redis.set(`st:tok:${createHash('sha256').update(token).digest('hex')}`, address, 'EX', TOKEN_TTL)
    // The computer counts as just confirmed only if the phone approving it was: an old sign-in can't make a fresh one.
    if (await isConfirmed(ctx, authorizationH)) await markConfirmed(ctx, token)
    const compressed = Buffer.concat([Buffer.from([pk[64] & 1 ? 3 : 2]), pk.subarray(1, 33)])
    const session = { token, address, publicKey: compressed.toString('base64'), credentialId: d.credential_id, label: d.label, expiresIn: TOKEN_TTL }
    const ttl = await ctx.redis.ttl(key)
    await ctx.redis.set(key, JSON.stringify({ ...h, status: 'approved', session }), 'EX', Math.max(60, ttl))
    await event(ctx, { address, kind: 'sign_in', title: `Signed in on ${describeAgent(h.ua)} from your phone`, detail: { device: describeAgent(h.ua) }, ipHash: ipHash })
    return { approved: true, device: describeAgent(h.ua) }
  }

  async postAuthVerify(ipHash: string, body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const i = body(z.object({ id: z.string().max(64), publicKey: pubKeyField, assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }), device: z.string().min(8).max(64).optional() }))
    const raw = await ctx.redis.getdel(`st:ch:${i.id}`)
    if (!raw) throw unauthorized('That sign-in request expired. Try again.')
    const ch = JSON.parse(raw) as { address: string; challenge: string }
    const key = uncompressed(decodeB64(i.publicKey))
    const authenticatorData = decodeB64(i.assertion.authenticatorData)
    const rpId = matchRpId(authenticatorData, ctx.cfg.rpIds)
    const v = verifyAssertion(
      { credentialId: i.assertion.credentialId, authenticatorData, clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) },
      { publicKey: key, challenge: decodeB64(ch.challenge), origins: ctx.cfg.webauthnOrigins, rpId, storedSignCount: 0 },
    )
    if (!v.ok) {
      await event(ctx, { address: ch.address, kind: 'sign_in', title: 'Sign-in refused', detail: { reason: v.reason }, status: 'failed', ipHash: ipHash })
      throw unauthorized('The passkey signature did not verify.')
    }
    const s = await readAccount(n, ch.address)
    // Not deployed yet: the address itself is derived from its first passkey, so that proves it.
    const onAccount = s.exists ? s.passkeys.includes(Buffer.from(key).toString('base64')) : accountAddressOffline(n, key, rpId) === ch.address
    if (!onAccount) throw unauthorized('That passkey is not on this account.')
    const token = randomToken(32)
    await ctx.redis.set(`st:tok:${createHash('sha256').update(token).digest('hex')}`, ch.address, 'EX', TOKEN_TTL)
    await markConfirmed(ctx, token)
    await ctx.db.query('update stellar_devices set last_used_at = now() where address = $1 and public_key = $2', [ch.address, Buffer.from(key)])
    await seenDevice(ctx, ch.address, i.device)
    await event(ctx, { address: ch.address, kind: 'sign_in', title: 'Signed in', detail: { device: i.assertion.credentialId.slice(0, 12) }, ipHash: ipHash })
    return { token, address: ch.address, expiresIn: TOKEN_TTL }
  }

  /**
   * Deploys an account at its first outgoing transaction (Klyro pays: the one creation fee).
   * Refused while the account holds nothing, so only funded accounts ever cost Klyro anything.
   * Returns a blocked review when it refuses, null once the account is live.
   */
  private async activate(address: string) {
    const ctx = this.ctx
    const n = net(ctx)
    const row = (await ctx.db.query<{ public_key: Buffer }>('select public_key from stellar_accounts where address = $1', [address])).rows[0]
    if (!row) throw notFound('No Klyro account at that address.')
    const s = await readAccount(n, address)
    if (!Object.values(s.balances).some((b) => BigInt(b) > 0n)) {
      const preview = { kind: 'account', title: 'Add money first', summary: 'Your account goes live on Stellar with its first payment. Add money to it first.', network: n.name, effects: [], risks: [{ level: 'block' as const, code: 'fund_first', title: 'Add money first', explain: 'Receive or deposit any amount. Klyro then creates your account on Stellar for free with your first transaction.' }], feePaidBy: 'Klyro' as const, fee: null }
      return { id: null, payload: null, preview, blocked: true }
    }
    // One deploy at a time per account; the factory returns the existing account if it raced.
    const lock = `st:activate:${address}`
    if (!(await ctx.redis.set(lock, '1', 'EX', 120, 'NX'))) throw unavailable('Your account is being set up. Try again in a few seconds.', 'activating')
    try {
      // Deploy with the relying party the address was derived from (a legacy one for a restored old wallet).
      const key = uncompressed(row.public_key)
      let rp = ctx.cfg.rpIds[0]!
      for (const r of ctx.cfg.rpIds) if (accountAddressOffline(n, key, r) === address) { rp = r; break }
      const created = await createAccount(n, key, rp)
      if (created.address !== address) throw new Error(`factory returned ${created.address}`)
      await event(ctx, { address, kind: 'account', title: 'Account activated on Stellar', detail: { feeMode: 'creation' }, txHash: created.hash })
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message, address }, 'stellar activate failed')
      throw unavailable('Could not set up your account on Stellar right now. Try again in a minute.')
    } finally {
      await ctx.redis.del(lock)
    }
    return null
  }

  async postPrepare(body: Reader, res: Response) {
    const ctx = this.ctx
    const n = net(ctx)
    // appFeeFrom 'balance' (its old name): take no Klyro fee on an app's payment. Otherwise the fee comes
    // out of the payment as a second transfer, and a wallet PIN can only sign one.
    const i = body(z.object({ account: stellarAddress, action: stellarAction, requestId: z.string().max(40).optional(), feeMode: z.enum(['auto', 'sponsored', 'usdc', 'later']).default('auto'), appFeeFrom: z.enum(['payment', 'balance']).default('payment') }))
    await assertChainEnabled(ctx, 'stellar', n.name)
    let original = i.action
    let requestId = i.requestId ?? null
    if (i.requestId) await checkRequest(ctx, i.requestId, original)
    // Started now and awaited where it is needed, so the checks and the fee estimate run beside it.
    const readSoon = () => {
      const p = readAccount(n, i.account)
      p.catch(() => {}) // reported where it is awaited
      return p
    }
    let stateSoon = readSoon()
    if (!(await accountExists(n, i.account))) {
      const first = await this.activate(i.account)
      if (first) return first
      stateSoon = readSoon() // the account was just created
    }
    // Cash-outs and bridges are paid to Klyro (amount + fee) through a payment request; say so.
    const bridgeFees: { asset: 'XLM' | 'USDC'; amount: string; kind: 'bridge' | 'cash-out' }[] = []
    // What the person is really doing when the payment goes to Klyro: cashing out, or bridging.
    let toKlyro: { title: string; summary: string; name: string } | null = null
    let cashoutInfo: { amountNgn: string; bankName: string; accountLast4: string; accountName: string } | null = null
    if (i.requestId) {
      const [co, br, xc, bl] = await Promise.all([
        ctx.db.query(`select 'USDC' as asset, fee_usdc as fee, amount_ngn, bank_name, account_last4, account_name from cashout_orders where request_id = $1`, [i.requestId]),
        ctx.db.query(`select asset, fee, dest_chain, dest_symbol, recipient from bridge_orders where request_id = $1`, [i.requestId]),
        ctx.db.query(`select amount, fee, to_chain, recipient, swap_to, swap_asset, swap_min from cctp_transfers where request_id = $1`, [i.requestId]),
        ctx.db.query(`select product_name, customer_id, amount_ngn from bill_orders where request_id = $1`, [i.requestId]),
      ])
      const c = co.rows[0]
      const b = br.rows[0]
      if (c?.fee) bridgeFees.push({ asset: 'USDC', amount: c.fee, kind: 'cash-out' })
      if (b?.fee) bridgeFees.push({ asset: b.asset, amount: b.fee, kind: 'bridge' })
      if (c) {
        const ngn = `₦${Number(c.amount_ngn).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`
        cashoutInfo = { amountNgn: String(c.amount_ngn), bankName: c.bank_name, accountLast4: c.account_last4, accountName: c.account_name }
        toKlyro = {
          title: `Cash out ${ngn}`,
          summary: `Klyro pays ${ngn} into ${c.account_name}, ${c.bank_name} ••${c.account_last4}. Your USDC goes to Klyro, which makes the bank payment; if it fails, you get it all back.`,
          name: 'Klyro cash-out',
        }
      } else if (b) {
        toKlyro = {
          title: `Swap ${b.asset} for ${b.dest_symbol} on ${CHAINS[b.dest_chain as keyof typeof CHAINS]?.name ?? b.dest_chain}`,
          summary: `Your ${b.asset} goes to Klyro, which delivers ${b.dest_symbol} to ${short(b.recipient)} on ${b.dest_chain}; if it fails, you get it all back.`,
          name: 'Klyro bridge',
        }
      } else if (xc.rows[0]) {
        const x = xc.rows[0]
        const where = `${x.to_chain[0].toUpperCase()}${x.to_chain.slice(1)}`
        const got = x.swap_to ?? x.recipient
        const to = `${got.slice(0, 6)}…${got.slice(-4)}`
        toKlyro = x.swap_to ? {
          title: `Swap ${x.amount} USDC for ${x.swap_asset} on ${where}`,
          summary: `Your USDC goes to Klyro, which delivers at least ${coin(x.swap_min)} ${x.swap_asset} to ${to} on ${where}. If it can't, everything you paid comes back to this account. The total includes ${x.fee} USDC in fees.`,
          name: `Klyro swap to ${where}`,
        } : {
          title: `Send ${x.amount} USDC to ${where}`,
          summary: `Your USDC goes to Klyro, which delivers ${x.amount} USDC to ${to} on ${where}; if it fails, you get it all back. The total includes the fees. Klyro pays the Stellar network fee.`,
          name: `${to} on ${where}`,
        }
      } else if (bl.rows[0]) {
        const b = bl.rows[0]
        const ngn = `₦${Number(b.amount_ngn).toLocaleString('en-NG')}`
        toKlyro = {
          title: `${b.product_name}, ${ngn}`,
          summary: `Klyro buys ${ngn} of ${b.product_name} for the number ending ${String(b.customer_id).slice(-4)}. Your USDC goes to Klyro, which pays the provider; if it fails, you get it all back.`,
          name: 'Klyro bills',
        }
      }
    }
    /*
     * XLM to a G account that does not exist yet. A contract cannot create accounts, so the XLM goes
     * to Klyro, and Klyro creates the account with all of it (or pays it back): see activations.ts.
     * Not under 1 XLM (Stellar's minimum), to a known drainer, or with the allowlist on (the
     * account would refuse paying Klyro): those keep the plain transfer, which the checks block.
     */
    let activation: { recipient: string; amount: string } | null = null
    if (!requestId && original.type === 'transfer' && original.asset === 'XLM' && /^G[A-Z2-7]{55}$/.test(original.to) && toUnits(original.amount) >= toUnits(MIN_STARTING_XLM) && !n.denylist.has(original.to) && !(await accountExists(n, original.to)) && !(await stateSoon).allowlistOn) {
      const { to, amount } = original
      const o = await openActivation(ctx, n, i.account, to, amount)
      activation = { recipient: to, amount }
      requestId = o.requestId
      original = { type: 'transfer', asset: 'XLM', to: n.paymaster.publicKey(), amount, ...(original.memo ? { memo: original.memo } : {}) }
      toKlyro = {
        title: `Send ${amount} XLM to a new account`,
        summary: `${short(to)} does not exist on Stellar yet. Your XLM goes to Klyro, which creates the account with all ${amount} XLM in it; if that fails, you get it back. Klyro pays the network fee.`,
        name: `New account ${short(to)}`,
      }
    }
    /*
     * Who pays, and when: in the same transaction wherever it can carry a payment. Klyro pays the network fee
     * for account creation, cash-outs and bridges (their own fee covers it), for lock and unlock, and
     * for STELLAR_SPONSORED_PER_DAY other transactions a day. Past that the user pays it in USDC,
     * carried with the action. A settings change is a call back into the account and cannot carry a
     * payment: its fee is added to the fees owed (STELLAR_SETTINGS_PER_DAY changes a day). A swap also pays Klyro's swap fee (STELLAR_SWAP_FEE_BPS), taken
     * from its input in the same transaction. Fees owed from before ride along when there's USDC.
     */
    const service = toKlyro !== null
    const canCarryFee = original.type === 'transfer' || original.type === 'batch' || original.type === 'swap' || original.type === 'approve'
    const settings = !service && !canCarryFee
    const used = await sponsoredToday(ctx, i.account)
    const overBudget = !service && canCarryFee && used >= ctx.cfg.STELLAR_SPONSORED_PER_DAY
    const userPays = !service && canCarryFee && (i.feeMode === 'usdc' || (i.feeMode === 'auto' && overBudget))
    // 'later': a wallet PIN payment (a session key signs one plain transfer, nothing more). Its fee is
    // owed and paid with the next payment approved on the phone.
    const later = !service && original.type === 'transfer' && i.feeMode === 'later' && overBudget
    const owed = service || !canCarryFee || i.feeMode === 'later' ? 0n : await feesOwed(ctx, i.account)
    const swapFee = original.type === 'swap' && !service ? swapFeeOn(ctx, toUnits(original.amount)) : 0n
    if (original.type === 'swap' && swapFee >= toUnits(original.amount)) throw bad('That amount is too small to swap.')
    let networkFee = 0n
    if (userPays || later) {
      const ob = build(n, i.account, original)
      let est = '0'
      try {
        est = (await prepare(n, i.account, ob.contract, ob.fn, ob.args)).resourceFee
      } catch {
        /* the full simulation below reports the refusal */
      }
      networkFee = toUnits(await usdcFee(ctx, BigInt(est)))
    }
    // Earlier fees ride along only when the account holds the USDC for them, so owing a few
    // cents never stops someone sending what they have.
    const state = await stateSoon
    const sending = original.type === 'transfer' ? [original] : original.type === 'batch' ? original.transfers : original.type === 'swap' ? [{ asset: original.from, amount: original.amount }] : []
    const usdcLeft = BigInt(state.balances.USDC ?? '0') - sending.filter((t) => tokenOf(n, t.asset).symbol === 'USDC').reduce((x, t) => x + toUnits(t.amount), 0n)
    // Without the USDC for it, the network fee is paid in XLM (earlier fees then wait for USDC).
    let feeAsset: 'USDC' | 'XLM' = 'USDC'
    let feeXlm = 0n
    if (userPays && usdcLeft < networkFee) {
      const xlmLeft = BigInt(state.balances.XLM ?? '0') - sending.filter((t) => tokenOf(n, t.asset).symbol === 'XLM').reduce((x, t) => x + toUnits(t.amount), 0n)
      const price = (await usdPrice(ctx, 'stellar')) ?? 0
      const inXlm = price > 0 ? BigInt(Math.ceil(Number(networkFee) / price)) : 0n
      if (inXlm > 0n && xlmLeft >= inXlm) [feeAsset, feeXlm] = ['XLM', inXlm]
    }
    const payOwed = feeAsset === 'USDC' && canCarryFee && owed > 0n && usdcLeft >= owed + (userPays ? networkFee : 0n)
    const carried = feeAsset === 'XLM' ? feeXlm : (userPays ? networkFee : 0n) + (payOwed ? owed : 0n)
    let laterFee = later ? networkFee : 0n
    const feeMode: 'sponsored' | 'usdc' | 'later' | 'service' | 'settings' = service ? 'service' : settings ? 'settings' : userPays ? 'usdc' : later ? 'later' : 'sponsored'
    const fee: { asset: 'USDC' | 'XLM'; amount: string; owed: string | null } | null = carried > 0n ? { asset: feeAsset, amount: fromUnits(carried), owed: payOwed ? fromUnits(owed) : null } : null
    /*
     * Paying an app's payment request: Klyro's fee (PRICING.paymentFeeBps) comes out of the payment.
     * The payer pays the amount asked; the app receives it less the fee, which goes to Klyro in the
     * same transaction. Not when the payer's allowlist is on without Klyro on it (the contract would
     * refuse the fee transfer): then no fee is taken, as with appFeeFrom 'balance'.
     */
    // feePaidBy 'payer' (the request's choice): the fee is added on top and the app receives the full amount.
    let appFee: { asset: string; amount: string; app: string; mode: FeePaidBy; transfer: string } | null = null
    if (i.requestId && original.type === 'transfer' && i.appFeeFrom === 'payment') {
      const { rows } = await ctx.db.query<{ name: string; fee_paid_by: FeePaidBy }>('select a.name, r.fee_paid_by from payment_requests r join dev_apps a on a.id = r.app_id where r.id = $1', [i.requestId])
      const fenced = state.allowlistOn && !state.allowlist.includes(n.paymaster.publicKey())
      if (rows[0] && hasFee(original.amount) && !fenced) {
        const fee = feeOn(original.amount)
        const mode = rows[0].fee_paid_by
        appFee = { asset: original.asset, amount: fee, app: rows[0].name, mode, transfer: mode === 'payer' ? original.amount : fromUnits(toUnits(original.amount) - toUnits(fee)) }
      }
    }
    /*
     * Paying a verified merchant: Klyro's MERCHANT_FEE_BPS comes out of what the merchant receives, in
     * the same transaction; the payer pays exactly what they chose. Not on an app's payment (that has
     * its own fee) nor a wallet PIN payment (one plain transfer only).
     */
    let merchantFee: { asset: string; amount: string; merchant: string; transfer: string } | null = null
    if (!appFee && !service && !later && original.type === 'transfer' && ctx.cfg.MERCHANT_FEE_BPS > 0) {
      const m = (await verifiedMerchants(ctx, [original.to])).get(original.to)
      const cut = (toUnits(original.amount) * BigInt(ctx.cfg.MERCHANT_FEE_BPS)) / 10_000n
      if (m && cut > 0n) merchantFee = { asset: original.asset, amount: fromUnits(cut), merchant: m.name, transfer: fromUnits(toUnits(original.amount) - cut) }
    }
    const cutOut = appFee ?? merchantFee
    let a: StellarAction = original
    // A swap or an approval runs after its fee transfers in one batch; a payment gets them as extra transfers.
    const extra: FeeTransfer[] = []
    if (swapFee > 0n && original.type === 'swap') extra.push({ asset: original.from, to: n.paymaster.publicKey(), amount: fromUnits(swapFee) })
    if (carried > 0n && (original.type === 'swap' || original.type === 'approve')) extra.push({ asset: feeAsset, to: n.paymaster.publicKey(), amount: fromUnits(carried) })
    if ((original.type === 'transfer' || original.type === 'batch') && (carried > 0n || cutOut)) {
      const transfers = original.type === 'transfer' ? [{ asset: original.asset, to: original.to, amount: original.amount, ...(original.memo ? { memo: original.memo } : {}) }] : original.type === 'batch' ? [...original.transfers] : []
      if (cutOut) {
        transfers[0] = { ...transfers[0], amount: cutOut.transfer }
        transfers.push({ asset: cutOut.asset, to: n.paymaster.publicKey(), amount: cutOut.amount })
      }
      a = { type: 'batch', transfers: [...transfers, ...(carried > 0n ? [{ asset: feeAsset, to: n.paymaster.publicKey(), amount: fromUnits(carried) }] : [])] }
    }
    const [known, exists, memos] = await Promise.all([
      knownRecipients(ctx, i.account),
      Promise.all(counterparties(a).map(async (x) => [x, await accountExists(n, x)] as const)).then(Object.fromEntries),
      memoRequired(ctx, n, counterparties(a).filter((x) => x !== n.paymaster.publicKey())),
    ])
    known.add(n.paymaster.publicKey()) // the fee goes to Klyro's paymaster: never a "new recipient"
    const merchants = await verifiedMerchants(ctx, counterparties(a))
    for (const m of merchants.keys()) known.add(m)
    const risks = [
      ...[...merchants.values()].map((m) => ({ level: 'info' as const, code: 'verified_merchant', title: `Verified merchant: ${m.name}`, explain: 'Klyro checked that this address belongs to this business.' })),...assess({ n, account: i.account, state, action: a, knownRecipients: known, exists, memoRequired: memos, feeTo: n.paymaster.publicKey() })]
    const night = await nightRisk(ctx, i.account, original)
    if (night) risks.push(night)
    // Paying Klyro for your own cash-out or bridge: the "large transfer" and "no limit" nudges are
    // about strangers' addresses. The review names the bank account or destination instead.
    if (activation)
      risks.push({ level: 'warn', code: 'new_account', title: `This creates ${short(activation.recipient)} on Stellar`, explain: 'Nobody has used this address on Stellar yet. Check every character: XLM sent to a mistyped address cannot be recovered.' })
    if (toKlyro && !activation) for (let j = risks.length - 1; j >= 0; j--) if (risks[j].code === 'large' || risks[j].code === 'no_limit') risks.splice(j, 1)
    for (const f of bridgeFees)
      risks.push({ level: 'info' as const, code: f.kind === 'bridge' ? 'bridge_fee' : 'cashout_fee', title: `Klyro ${f.kind} fee: ${f.amount} ${f.asset}`, explain: `Klyro's ${(f.kind === 'bridge' ? ctx.cfg.STELLAR_BRIDGE_FEE_BPS : ctx.cfg.STELLAR_CASHOUT_FEE_BPS) / 100}%${f.kind === 'bridge' && ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC ? ` plus ${ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC} USDC` : ''} ${f.kind === 'bridge' ? 'bridge' : 'cash-out'} fee${f.kind === 'cash-out' && f.amount === String(ctx.cfg.STELLAR_CASHOUT_FEE_MIN_USDC) ? ` (at least ${f.amount} USDC)` : ''} comes out of the amount above, and you pay it. It is separate from the network fee. If the ${f.kind === 'bridge' ? 'bridge' : 'cash-out'} fails, you get everything back, fee included.` })
    if (overBudget && i.feeMode === 'sponsored')
      risks.push({ level: 'block', code: 'sponsor_budget', title: 'No free transactions', explain: `Free transactions are ${ctx.cfg.STELLAR_SPONSORED_PER_DAY > 0 ? `limited to ${ctx.cfg.STELLAR_SPONSORED_PER_DAY} a day and used up` : 'not offered'}. Pay this fee in USDC.` })
    if (appFee && original.type === 'transfer')
      risks.push(
        appFee.mode === 'payer'
          ? { level: 'info', code: 'app_fee', title: `You pay ${fromUnits(toUnits(original.amount) + toUnits(appFee.amount))} ${appFee.asset} in total`, explain: `${appFee.app} receives ${original.amount} ${appFee.asset}. Klyro's ${PRICING.paymentFeeBps / 100}% fee (${appFee.amount} ${appFee.asset}) is added to this payment: ${appFee.app} chose to have the payer cover it.` }
          : { level: 'info', code: 'app_fee', title: `${appFee.app} receives ${appFee.transfer} ${appFee.asset}`, explain: `You pay ${original.amount} ${appFee.asset}. Klyro's ${PRICING.paymentFeeBps / 100}% (${appFee.amount} ${appFee.asset}) is ${appFee.app}'s fee, taken from this payment; it costs you nothing extra.` },
      )
    if (merchantFee)
      risks.push({ level: 'info', code: 'merchant_fee', title: `${merchantFee.merchant} receives ${merchantFee.transfer} ${merchantFee.asset}`, explain: `You pay ${(original as { amount: string }).amount} ${merchantFee.asset}. Klyro's ${ctx.cfg.MERCHANT_FEE_BPS / 100}% merchant fee (${merchantFee.amount} ${merchantFee.asset}) comes out of what ${merchantFee.merchant} receives; it costs you nothing extra.` })
    if (fee?.asset === 'XLM') risks.push({ level: 'info', code: 'fee_in_xlm', title: `Network fee: ${fee.amount} XLM`, explain: 'You have no USDC for the network fee, so it is paid in XLM, in this same transaction.' })
    if (later && (await feesOwed(ctx, i.account)) + laterFee > toUnits(String(ctx.cfg.STELLAR_MAX_FEES_OWED_USDC)))
      risks.push({ level: 'block', code: 'fees_owed_cap', title: 'Approve this one on your phone', explain: 'Fees from earlier PIN payments are still unpaid. A payment approved on your phone settles them, then PIN payments work again.' })
    if (laterFee > 0n) risks.push({ level: 'info', code: 'fee_later', title: `Network fee: ${fromUnits(laterFee)} USDC, paid later`, explain: 'A wallet PIN payment cannot carry its fee. It is added to your fees owed and paid with your next payment approved on your phone.' })
    if (fee?.owed) risks.push({ level: 'info', code: 'fees_owed', title: `Includes ${fee.owed} USDC of earlier fees`, explain: 'Fees from earlier settings changes, swaps or approvals were left unpaid. This transaction settles them.' })
    if (swapFee > 0n && original.type === 'swap')
      risks.push({ level: 'info', code: 'swap_fee', title: `Klyro swap fee: ${fromUnits(swapFee)} ${original.from}`, explain: `Klyro's ${ctx.cfg.STELLAR_SWAP_FEE_BPS / 100}% swap fee comes out of the amount above in the same transaction, so ${fromUnits(toUnits(original.amount) - swapFee)} ${original.from} is swapped. If the swap is refused, nothing is taken.` })
    // Settings changes cannot carry their fee (it is owed), so there is a daily number of them. Lock
    // and unlock are free and always go through: someone must always be able to stop a thief.
    if (settings && original.type !== 'lock' && original.type !== 'unlock' && (await settingsToday(ctx, i.account)) >= ctx.cfg.STELLAR_SETTINGS_PER_DAY)
      risks.push({ level: 'block', code: 'settings_budget', title: 'Settings changes used up for today', explain: `You can make ${ctx.cfg.STELLAR_SETTINGS_PER_DAY} settings changes a day. Try again after 00:00 UTC. Lock and unlock always work.` })
    const what = describe(n, original)
    const preview = {
      ...what,
      ...(toKlyro ? { title: toKlyro.title, summary: toKlyro.summary } : userPays ? { summary: what.summary.replace(' Klyro pays the network fee.', ' You pay the network fee in USDC.') } : {}),
      /** Names for addresses the review would otherwise show raw. */
      names: toKlyro ? { [n.paymaster.publicKey()]: toKlyro.name } : cutOut || carried > 0n ? { [n.paymaster.publicKey()]: 'Klyro fee' } : ({} as Record<string, string>),
      /** An app's payment fee taken from this payment (the app receives the rest). */
      appFee,
      /** A cash-out: the naira and the bank account it goes to, for the review and the success screen. */
      cashout: cashoutInfo,
      network: n.name,
      effects: effects(n, original),
      risks,
      feePaidBy: (userPays || later ? 'you' : 'Klyro') as 'you' | 'Klyro',
      fee,
      /** The network fee of a wallet PIN payment or a settings change: owed, and paid with the next payment approved on the phone. */
      feeLater: laterFee > 0n ? { asset: 'USDC', amount: fromUnits(laterFee) } : null,
      /** Klyro's merchant fee, taken from what a verified merchant receives. */
      merchantFee,
      /** Klyro's swap fee, in the swap's input token, taken in the same transaction. */
      swapFee: swapFee > 0n && original.type === 'swap' ? { asset: original.from, amount: fromUnits(swapFee), bps: ctx.cfg.STELLAR_SWAP_FEE_BPS } : null,
      bridgeFees,
      sponsored: { used, perDay: ctx.cfg.STELLAR_SPONSORED_PER_DAY },
      merchants: Object.fromEntries(merchants),
    }
    if (risks.some((x) => x.level === 'block')) return ({ id: null, payload: null, preview, blocked: true })
    const b = buildWithFees(n, i.account, a, extra, original.type === 'swap' ? swapFee : 0n)
    let p
    try {
      p = await prepare(n, i.account, b.contract, b.fn, b.args)
    } catch (e) {
      const msg = (e as Error).message
      preview.risks.push({ level: 'block', code: 'simulation', title: 'The network would refuse this', explain: explainChainError(msg) })
      return ({ id: null, payload: null, preview, blocked: true, simulation: msg.slice(0, 300) })
    }
    // Lock and unlock stay free: nobody should think about money while stopping a thief.
    if (settings && original.type !== 'lock' && original.type !== 'unlock') {
      laterFee = toUnits(await usdcFee(ctx, BigInt(p.resourceFee)))
      preview.feePaidBy = 'you'
      preview.feeLater = { asset: 'USDC', amount: fromUnits(laterFee) }
      preview.risks.push({ level: 'info', code: 'fee_later', title: `Network fee: ${fromUnits(laterFee)} USDC, paid later`, explain: 'A settings change cannot carry its fee. It is added to your next payment.' })
    }
    const id = randomToken(16)
    await ctx.redis.set(
      `st:prep:${id}`,
      JSON.stringify({ account: i.account, action: original, sent: a, fee, feeMode, laterFee: laterFee > 0n ? laterFee.toString() : null, owedPaid: (payOwed ? owed : 0n).toString(), swapFee: swapFee > 0n ? fromUnits(swapFee) : null, func: p.func, entry: p.entry, validUntil: p.validUntil, payload: b64url(p.payload), requestId, appFee, preview }),
      'EX',
      PREP_TTL,
    )
    // `entry` and `validUntil` let the client recompute the payload and check the calls before signing (T-1).
    return { id, payload: b64url(p.payload), entry: p.entry, validUntil: p.validUntil, preview, blocked: false }
  }

  async postAccountsByAddressApprovals(userAgentH: string | undefined, wallet: string, body: Reader) {
    const ctx = this.ctx
    const { apKey } = helpers(ctx)
    const address = wallet
    // A request on one network (Stellar or Starknet), or a change to the whole wallet (`joint`: one
    // challenge over every network's part, filed under its first part's id).
    const i = body(z.object({ prepId: z.string().max(64), network: z.enum(['stellar', 'starknet']).default('stellar'), joint: z.string().max(64).optional() }))
    const prepKey = i.network === 'starknet' ? `sn:prep:${i.prepId}` : `st:prep:${i.prepId}`
    const raw = await ctx.redis.get(prepKey)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { account?: string; wallet?: string; payload: string; validUntil?: number; expiresAt?: number; preview?: unknown; action?: unknown; entry?: string }
    if ((prep.wallet ?? prep.account) !== address) throw new ApiError(403, 'forbidden', 'That payment is for another account.')
    let payload = prep.payload
    let parts: CheckablePart[]
    let hashes: string[] | undefined
    if (i.joint) {
      const j = await ctx.redis.get(`jn:${i.joint}`)
      if (!j) throw bad('This request expired. Review it again.', 'expired')
      const jt = JSON.parse(j) as { parts: { network: 'stellar' | 'starknet'; id: string }[]; payload: string; hashes: string[] }
      if (!jt.parts.some((x) => x.id === i.prepId && x.network === i.network)) throw bad('That request is not part of this change.')
      payload = jt.payload
      hashes = jt.hashes
      const all = await Promise.all(jt.parts.map((x) => checkablePart(ctx, x.network, x.id)))
      if (all.some((x) => !x)) throw bad('This request expired. Review it again.', 'expired')
      parts = all as CheckablePart[]
    } else {
      const one = await checkablePart(ctx, i.network, i.prepId)
      if (!one) throw bad('This request expired. Review it again.', 'expired')
      parts = [one]
    }
    const id = randomToken(12)
    const ttl = Math.max(60, await ctx.redis.ttl(prepKey))
    const a: Approval = { address, prepId: i.prepId, kind: i.joint ? 'joint' : i.network, jointId: i.joint, status: 'pending', device: describeAgent(userAgentH ?? ''), at: Date.now(), preview: prep.preview ?? null, payload, validUntil: prep.validUntil ?? prep.expiresAt ?? 0, ...(i.network === 'stellar' && !i.joint ? { action: prep.action, entry: prep.entry } : {}), parts, ...(hashes ? { hashes } : {}) }
    await ctx.redis.set(apKey(id), JSON.stringify(a), 'EX', ttl)
    await ctx.redis.set(`st:appr:prep:${i.prepId}`, id, 'EX', ttl)
    await ctx.redis.zadd(`st:appr:list:${address}`, Date.now(), id)
    await ctx.redis.expire(`st:appr:list:${address}`, PREP_TTL)
    const title = (prep.preview as { title?: string } | undefined)?.title ?? 'A transaction'
    await pushTo(ctx, address, { title: 'Approve in Klyro', body: `${title}, from ${a.device}. Tap to review.`, url: `/app?approve=${id}`, tag: `approve-${id}`, ttl })
    return { id, expiresIn: ttl }
  }

  getPushKey() {
    const ctx = this.ctx
    return { key: pushEnabled(ctx) ? ctx.cfg.WEB_PUSH_PUBLIC_KEY! : null }
  }

  async putAccountsByAddressPush(userAgentH: string | undefined, wallet: string, body: Reader) {
    const ctx = this.ctx
    if (!pushEnabled(ctx)) throw new ApiError(503, 'push_off', 'Notifications are not set up on this server.')
    const i = body(z.object({ endpoint: z.string().url().max(1024), keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }) }))
    await savePushSubscription(ctx, wallet, { endpoint: i.endpoint, p256dh: i.keys.p256dh, auth: i.keys.auth, device: describeAgent(userAgentH ?? '') })
    return { ok: true as const }
  }

  async deleteAccountsByAddressPush(wallet: string, body: Reader) {
    const i = body(z.object({ endpoint: z.string().max(1024) }))
    await removePushSubscription(this.ctx, wallet, i.endpoint)
    return { ok: true as const }
  }

  async getAccountsByAddressApprovals(wallet: string) {
    const ctx = this.ctx
    const { readApproval } = helpers(ctx)
    const address = wallet
    const ids = await ctx.redis.zrevrange(`st:appr:list:${address}`, 0, 19)
    const items = []
    for (const id of ids) {
      const a = await readApproval(address, id)
      if (!a) await ctx.redis.zrem(`st:appr:list:${address}`, id)
      else if (a.status === 'pending') items.push({ id, device: a.device, at: new Date(a.at).toISOString(), preview: a.preview })
    }
    return { items }
  }

  async getAccountsByAddressApprovalsById(id: string, wallet: string) {
    const ctx = this.ctx
    const { readApproval } = helpers(ctx)
    const a = await readApproval(wallet, id)
    if (!a) return ({ status: 'expired' })
    return { status: a.status, kind: a.kind ?? 'stellar', jointId: a.jointId ?? null, device: a.device, preview: a.preview, prepId: a.prepId, payload: a.payload, validUntil: a.validUntil, action: a.action ?? null, entry: a.entry ?? null, parts: a.parts ?? null, hashes: a.hashes ?? null, result: a.result ?? null, error: a.error ?? null }
  }

  async postAccountsByAddressApprovalsByIdDecline(idParam: string, wallet: string) {
    const ctx = this.ctx
    const { apKey, readApproval } = helpers(ctx)
    const id = idParam
    const a = await readApproval(wallet, id)
    if (!a) return ({ status: 'expired' })
    if (a.status !== 'pending') return ({ status: a.status })
    await ctx.redis.set(apKey(id), JSON.stringify({ ...a, status: 'declined' }), 'EX', Math.max(60, await ctx.redis.ttl(apKey(id))))
    // The prepared transaction can no longer be signed.
    await ctx.redis.del(`st:prep:${a.prepId}`)
    return { status: 'declined' }
  }

  async postSubmit(ipHash: string, body: Reader) {
    const i = body(z.object({ id: z.string().max(64), publicKey: pubKeyField, assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    return this.submitPrepared(ipHash, i)
  }

  /** The 32-byte payload a prepared Stellar action signs, for a joint confirmation (null when expired). */
  async preparedPayload(id: string): Promise<{ payload: Uint8Array; wallet: string } | null> {
    const raw = await this.ctx.redis.get(`st:prep:${id}`)
    if (!raw) return null
    const p = JSON.parse(raw) as { account: string; payload: string }
    return { payload: decodeB64(p.payload), wallet: p.account }
  }

  /**
   * Submits a prepared action with the passkey's assertion. With `joint`, the assertion is one
   * confirmation for several accounts of the wallet: its challenge covers every account's hash, and
   * this account's payload must be at `index` (see gateway/joint.ts).
   */
  async submitPrepared(ipHash: string, i: { id: string; publicKey: string; assertion: { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string } }, joint?: { hashes: Uint8Array[]; index: number }) {
    const ctx = this.ctx
    const { settleApproval } = helpers(ctx)
    const n = net(ctx)
    await assertChainEnabled(ctx, 'stellar', n.name)
    const raw = await ctx.redis.getdel(`st:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { account: string; action: StellarAction; fee: { asset: string; amount: string } | null; feeMode?: string; laterFee?: string | null; owedPaid?: string; swapFee?: string | null; func: string; entry: string; validUntil: number; payload: string; requestId: string | null; appFee?: { amount: string; transfer: string } | null }
    await assertNotLocked(ctx, prep.account)
    const key = uncompressed(decodeB64(i.publicKey))
    const sig = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    // The contract does not see the origin; check it here so a phishing site's signature is refused before it is sent.
    const own = decodeB64(prep.payload)
    if (joint && !(joint.hashes[joint.index] && Buffer.from(joint.hashes[joint.index]!).equals(Buffer.from(own)))) throw bad('This confirmation does not cover this request.', 'joint_mismatch')
    const v = verifyAssertion(sig, { publicKey: key, challenge: joint ? jointChallenge(joint.hashes) : own, origins: ctx.cfg.webauthnOrigins, rpId: matchRpId(sig.authenticatorData, ctx.cfg.rpIds), storedSignCount: 0, onchainShape: true })
    if (!v.ok) throw unauthorized(`The passkey signature was refused: ${v.reason}.`)
    const compact = normalizeSignature(sig.signature)
    if (!compact) throw bad('Bad signature encoding.')
    const signature = joint ? jointSignature(key, sig.authenticatorData, sig.clientDataJSON, compact, joint.hashes, joint.index) : passkeySignature(key, sig.authenticatorData, sig.clientDataJSON, compact)
    const what = describe(n, prep.action)
    const detail = { action: prep.action, effects: effects(n, prep.action), counterparties: counterparties(prep.action), feeMode: prep.feeMode ?? (prep.fee ? 'usdc' : 'sponsored'), feeUsdc: prep.fee?.amount ?? null, swapFee: prep.swapFee ?? null, appFee: prep.appFee ?? null }
    const giveBack = await takeNight(ctx, prep.account, prep.action)
    if (prep.requestId) await requestStillOpen(ctx, prep.requestId).catch(async (e) => {
      await giveBack()
      throw e
    })
    if (prep.requestId && !(await ctx.db.query(`update payment_requests set status = 'pending' where id = $1 and status = 'open'`, [prep.requestId])).rowCount) {
      await giveBack()
      throw bad('This payment request has closed, so nothing was sent.', 'request_closed')
    }
    let sent
    try {
      sent = await submit(n, prep, signature, ctx.cfg.STELLAR_MAX_FEE_STROOPS)
    } catch (e) {
      const msg = (e as Error).message
      if (surelyRefused(msg)) await giveBack()
      await event(ctx, { address: prep.account, kind: what.kind, title: `${what.title} (refused)`, detail: { ...detail, error: explainChainError(msg) }, status: 'failed', ipHash: ipHash })
      await settleApproval(i.id, { status: 'failed', error: explainChainError(msg) })
      if (prep.requestId) await ctx.db.query(`update payment_requests set status = 'open' where id = $1 and status = 'pending'`, [prep.requestId])
      throw new ApiError(422, 'refused', explainChainError(msg), { simulation: msg.slice(0, 300) })
    }
    await ctx.db.query('update stellar_devices set last_used_at = now() where address = $1 and public_key = $2', [prep.account, Buffer.from(key)])
    await afterSuccess(ctx, n, prep.account, prep.action, key)
    await settleHeld(ctx, prep.account, prep.action)
    // Fees owed from before: this transaction settled the ones it carried. A 'later' fee is added.
    await changeFeesOwed(ctx, prep.account, BigInt(prep.laterFee ?? '0') - BigInt(prep.owedPaid ?? '0'))
    await event(ctx, { address: prep.account, kind: what.kind, title: what.kind === 'swap' ? what.title.replace(/^Swap (.+) for (.+)$/, 'Swap successful: $1 to $2') : what.title, detail: { ...detail, feeStroops: sent.feeCharged, ledger: sent.ledger }, txHash: sent.hash, ipHash: ipHash })
    const outcome = prep.requestId ? await markPaid(ctx, n, prep.requestId, prep.account, sent.hash, prep.appFee?.transfer ?? (prep.action.type === 'transfer' ? prep.action.amount : null), prep.appFee?.amount ?? null) : null
    const result = { hash: sent.hash, ledger: sent.ledger, feeStroops: sent.feeCharged, explorer: explorerTx(n, sent.hash), receipt: `/v1/stellar/receipts/${sent.hash}`, outcome }
    await settleApproval(i.id, { status: 'approved', result })
    return (result)
  }

  /** * A transfer signed with a session key instead of the passkey: a computer's wallet PIN unlocks a
   * session key the phone approved, with a spending cap and an expiry the contract enforces. Only a
   * plain transfer of the session's token, with Klyro paying the fee, can be signed this way. */
  async postSubmitSession(ipHash: string, body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const i = body(z.object({ id: z.string().max(64), sessionKey: z.string().regex(/^G[A-Z2-7]{55}$/), signature: b64Field }))
    await assertChainEnabled(ctx, 'stellar', n.name)
    const raw = await ctx.redis.getdel(`st:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { account: string; action: StellarAction; sent: StellarAction; fee: { asset: string; amount: string } | null; feeMode?: string; laterFee?: string | null; func: string; entry: string; validUntil: number; payload: string; requestId: string | null }
    await assertNotLocked(ctx, prep.account)
    const a = prep.sent
    if (a.type !== 'transfer' || prep.fee) throw bad('A wallet PIN can only send a single payment whose fee Klyro pays. Approve this one on your phone.', 'session_unsupported')
    if (!StrKey.isValidEd25519PublicKey(i.sessionKey)) throw bad('Bad session key.')
    const pk = StrKey.decodeEd25519PublicKey(i.sessionKey)
    const sig = decodeB64(i.signature)
    if (sig.length !== 64 || !Keypair.fromPublicKey(i.sessionKey).verify(Buffer.from(decodeB64(prep.payload)), Buffer.from(sig))) throw unauthorized('The wallet PIN signature did not verify.')
    const sess = await readSession(n, prep.account, pk)
    if (!sess) throw unauthorized('That wallet PIN is no longer set up on this account. Set it again.')
    if (sess.expiresAt * 1000 <= Date.now()) throw unauthorized('Your wallet PIN allowance expired. Set it again.')
    if (sess.token !== tokenOf(n, a.asset).contract) throw bad(`Your wallet PIN allowance is for another token. Approve this ${a.asset} payment on your phone.`, 'session_token')
    if (sess.recipient && sess.recipient !== a.to) throw bad('Your wallet PIN allowance is fixed to another recipient.', 'session_recipient')
    if (BigInt(sess.limit) - BigInt(sess.spent) < toUnits(a.amount)) throw bad(`This is more than your wallet PIN allowance has left (${fromUnits(BigInt(sess.limit) - BigInt(sess.spent))} ${a.asset}). Approve it on your phone.`, 'session_limit')
    const what = describe(n, prep.action)
    const detail = { action: prep.action, effects: effects(n, prep.action), counterparties: counterparties(prep.action), feeMode: prep.feeMode === 'later' ? 'later' : 'sponsored', feeUsdc: prep.laterFee ? fromUnits(BigInt(prep.laterFee)) : null, signer: 'wallet_pin' }
    const giveBack = await takeNight(ctx, prep.account, prep.action)
    if (prep.requestId) await requestStillOpen(ctx, prep.requestId).catch(async (e) => {
      await giveBack()
      throw e
    })
    if (prep.requestId && !(await ctx.db.query(`update payment_requests set status = 'pending' where id = $1 and status = 'open'`, [prep.requestId])).rowCount) {
      await giveBack()
      throw bad('This payment request has closed, so nothing was sent.', 'request_closed')
    }
    let sent
    try {
      sent = await submit(n, prep, sessionSignature(pk, sig), ctx.cfg.STELLAR_MAX_FEE_STROOPS)
    } catch (e) {
      const msg = (e as Error).message
      if (surelyRefused(msg)) await giveBack()
      await event(ctx, { address: prep.account, kind: what.kind, title: `${what.title} (refused)`, detail: { ...detail, error: explainChainError(msg) }, status: 'failed', ipHash: ipHash })
      if (prep.requestId) await ctx.db.query(`update payment_requests set status = 'open' where id = $1 and status = 'pending'`, [prep.requestId])
      throw new ApiError(422, 'refused', explainChainError(msg), { simulation: msg.slice(0, 300) })
    }
    await afterSuccess(ctx, n, prep.account, prep.action, pk)
    await settleHeld(ctx, prep.account, prep.action)
    if (prep.laterFee) await changeFeesOwed(ctx, prep.account, BigInt(prep.laterFee))
    await event(ctx, { address: prep.account, kind: what.kind, title: `${what.title} (wallet PIN)`, detail: { ...detail, feeStroops: sent.feeCharged, ledger: sent.ledger }, txHash: sent.hash, ipHash: ipHash })
    const outcome = prep.requestId ? await markPaid(ctx, n, prep.requestId, prep.account, sent.hash, prep.action.type === 'transfer' ? prep.action.amount : null) : null
    return { hash: sent.hash, ledger: sent.ledger, feeStroops: sent.feeCharged, explorer: explorerTx(n, sent.hash), receipt: `/v1/stellar/receipts/${sent.hash}`, outcome }
  }

  async getAccountsByAddressTimeline(wallet: string, query: Reader) {
    const ctx = this.ctx
    const q = query(z.object({ cursor: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), kind: z.string().max(20).optional() }))
    const { rows } = await ctx.db.query(
      `select id, kind, title, detail, tx_hash, status, at from stellar_events where address = $1 and ($2::bigint is null or id < $2) and ($3::text is null or kind = $3) order by id desc limit $4`,
      [wallet, q.cursor ?? null, q.kind ?? null, q.limit],
    )
    return ({
      items: rows.map((e) => ({ id: String(e.id), kind: e.kind, title: e.title, detail: e.detail, tx: e.tx_hash, status: e.status, at: e.at.toISOString(), explorer: e.tx_hash ? explorerTx(net(ctx), e.tx_hash) : null })),
      nextCursor: rows.length === q.limit ? String(rows[rows.length - 1].id) : null,
    })
  }

  /** Sends from this wallet's accounts on other networks. */
  async getAccountsByAddressSends(wallet: string) {
    return await sendsOf(this.ctx, wallet)
  }

  async getAccountsByAddressInsights(wallet: string) {
    const ctx = this.ctx
    return await insights(ctx, wallet)
  }

  async getAccountsByAddressWrapped(wallet: string, query: Reader) {
    const ctx = this.ctx
    const now = new Date().getUTCFullYear()
    const q = query(z.object({ year: z.coerce.number().int().min(2025).max(now).default(now) }))
    // Klyro's own fee payer forwards naira purchases: that is not a person who sent you money.
    const klyro = stellarNet(ctx)?.paymaster.publicKey()
    return await wrapped(ctx, wallet, q.year, klyro ? [klyro] : [])
  }

  async getAccountsByAddressSearch(wallet: string, query: Reader) {
    const ctx = this.ctx
    const q = query(z.object({ q: z.string().min(1).max(200) }))
    return await search(ctx, wallet, q.q)
  }

  /**
   * Payments received in the last 7 days. Read from stellar_incoming, which this keeps up to date
   * from token transfer events. Public RPCs refuse an event query over more than a few thousand
   * ledgers ("exceeded processing limit"), so it scans in slices of SLICE ledgers, carrying on from
   * where the last scan for this wallet stopped (Redis cursor).
   */
  async getAccountsByAddressIncoming(addressParam: string) {
    const ctx = this.ctx
    const n = net(ctx)
    const address = anAddress(addressParam)
    await scanIncoming(ctx, n, address)
    // A forwarded deposit arrives from Klyro's deposit account: name the person who actually paid,
    // as the deposit's own timeline entry does, so the two never show different senders.
    const { rows } = await ctx.db.query<{ asset: string; from_address: string; amount: string; at: Date; tx: string }>(
      `select i.asset, coalesce(d.from_address, i.from_address) as from_address, i.amount, i.at, i.tx
         from stellar_incoming i
         left join lateral (select from_address from stellar_deposits where forward_tx = i.tx and address = i.address and from_address is not null limit 1) d on true
        where i.address = $1 and i.at > now() - interval '7 days' order by i.at desc limit 100`,
      [address],
    )
    // From Klyro's own account: say what it was, so a refund never looks like something else.
    const why = await reasons(ctx, rows.filter((r) => r.from_address === n.paymaster.publicKey()).map((r) => r.tx))
    return { items: rows.map((r) => ({ asset: r.asset, from: r.from_address, amount: r.amount, at: new Date(r.at).toISOString(), tx: r.tx, ...why.get(r.tx) })) }
  }

  /** A session key's live state, read from the contract. */
  async getAccountsByAddressSessionsByKey(key: string, address: string) {
    const ctx = this.ctx
    const n = net(ctx)
    const k = key
    if (!StrKey.isValidEd25519PublicKey(k)) throw bad('Bad session key.')
    const s = await readSession(n, anAddress(address), StrKey.decodeEd25519PublicKey(k))
    if (!s) throw notFound('No such session on this account.')
    return { ...s, limit: fromUnits(s.limit), spent: fromUnits(s.spent), asset: tokenOf(n, s.token).symbol }
  }

  async postPayRequests(body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const i = body(z.object({ to: stellarAddress, asset: z.enum(['XLM', 'USDC']), amount: amountField.optional(), memo: z.string().max(80).optional(), webhookUrl: z.string().url().max(500).optional(), expiresInSecs: z.number().int().min(300).max(90 * 86_400).default(7 * 86_400) }))
    if (i.webhookUrl && !safeWebhookUrl(ctx, i.webhookUrl)) throw bad('Webhook URLs must be https and not point at a private address.')
    const id = randomToken(9)
    const secret = i.webhookUrl ? `whsec_${randomToken(24)}` : null
    await ctx.db.query(
      `insert into payment_requests (id, network, to_address, asset, amount, memo, webhook_url, webhook_secret, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9))`,
      [id, n.name, i.to, i.asset, i.amount ?? null, i.memo ?? null, i.webhookUrl ?? null, secret, i.expiresInSecs],
    )
    return { id, url: `${ctx.cfg.APP_URL}/pay/${id}`, webhookSecret: secret ?? undefined }
  }

  async getPayRequestsById(id: string) {
    const ctx = this.ctx
    await ctx.db.query(`update payment_requests set status = 'expired' where id = $1 and status = 'open' and expires_at < now()`, [id])
    const { rows } = await ctx.db.query('select * from payment_requests where id = $1', [id])
    const p = rows[0]
    if (!p) throw notFound('No such payment request.')
    // A Connect app's request: who pays Klyro's fee, so the payer sees (and is checked for) the right total.
    const appFee = p.app_id ? { paidBy: p.fee_paid_by ?? 'merchant', bps: PRICING.paymentFeeBps } : null
    return { id: p.id, network: p.network, to: p.to_address, asset: p.asset, amount: p.amount, memo: p.memo, status: p.status, paidTx: p.paid_tx, paidBy: p.paid_by, createdAt: p.created_at, expiresAt: p.expires_at, paidAt: p.paid_at, appFee }
  }

  async getPayRequests(query: Reader) {
    const ctx = this.ctx
    const q = query(z.object({ to: stellarAddress }))
    const { rows } = await ctx.db.query('select id, asset, amount, memo, status, paid_tx, created_at, paid_at, expires_at, payer_address, app_id from payment_requests where to_address = $1 order by created_at desc limit 50', [q.to])
    return { items: rows.map((p) => ({ id: p.id, asset: p.asset, amount: p.amount, memo: p.memo, status: p.status === 'open' && p.expires_at < new Date() ? 'expired' : p.status, paidTx: p.paid_tx, createdAt: p.created_at, paidAt: p.paid_at, payer: p.payer_address ?? null, cancellable: !p.app_id && p.status === 'open' && !(p.expires_at < new Date()) })) }
  }

  /** Ask a Klyro wallet for money: the request shows up in their app. Only the signed-in requester can send it. */
  async postAccountsByAddressAsks(wallet: string, body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const me = wallet
    const i = body(z.object({ payer: stellarAddress, asset: z.enum(['XLM', 'USDC']), amount: amountField, memo: z.string().max(80).optional() }))
    if (i.payer === me) throw bad("You can't ask yourself.")
    await rateLimit(ctx.redis, `st:ask:${me}`, 30, 3600)
    // At most three open asks from one wallet to another, so nobody gets flooded.
    const { rows: open } = await ctx.db.query(`select count(*)::int as n from payment_requests where to_address = $1 and payer_address = $2 and status = 'open' and expires_at > now()`, [me, i.payer])
    if (open[0].n >= 3) throw bad('You already have three open requests to this person. Wait for them to answer.', 'too_many_asks')
    const id = randomToken(9)
    await ctx.db.query(
      `insert into payment_requests (id, network, to_address, payer_address, asset, amount, memo, expires_at) values ($1,$2,$3,$4,$5,$6,$7, now() + interval '14 days')`,
      [id, n.name, me, i.payer, i.asset, i.amount, i.memo ?? null],
    )
    return { id, url: `${ctx.cfg.APP_URL}/pay/${id}` }
  }

  /** Requests other wallets sent to this one, still waiting for an answer. */
  async getAccountsByAddressAsksIncoming(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query(
      `select p.id, p.to_address, p.asset, p.amount, p.memo, p.created_at, p.expires_at, u.name
         from payment_requests p left join stellar_usernames u on u.address = p.to_address
        where p.payer_address = $1 and p.status = 'open' and p.expires_at > now()
        order by p.created_at desc limit 20`,
      [wallet],
    )
    return { items: rows.map((p) => ({ id: p.id, from: p.to_address, fromName: p.name ?? null, asset: p.asset, amount: p.amount, memo: p.memo, createdAt: p.created_at, expiresAt: p.expires_at })) }
  }

  /** The requester calls off their own request before anyone pays it. An app's requests are the app's to manage. */
  async postAccountsByAddressRequestsByIdCancel(id: string, wallet: string) {
    const ctx = this.ctx
    const { rowCount } = await ctx.db.query(`update payment_requests set status = 'cancelled' where id = $1 and to_address = $2 and app_id is null and status = 'open'`, [id, wallet])
    if (!rowCount) throw notFound('No open request with that id for this wallet.')
    return { ok: true }
  }

  /** Says no to a request: the requester sees it declined, and it can no longer be paid. */
  async postAccountsByAddressAsksByIdDecline(id: string, wallet: string) {
    const ctx = this.ctx
    const { rowCount } = await ctx.db.query(`update payment_requests set status = 'declined', declined_at = now() where id = $1 and payer_address = $2 and status = 'open'`, [id, wallet])
    if (!rowCount) throw notFound('No open request with that id for this wallet.')
    return { ok: true }
  }

  /** Money in and out for one calendar month, by kind. */
  async getAccountsByAddressMonth(wallet: string, query: Reader) {
    const ctx = this.ctx
    const q = query(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }))
    // This month: pick up money that arrived since the last look (refunds, swap proceeds, payments).
    if (!q.month || q.month === new Date().toISOString().slice(0, 7)) await scanIncoming(ctx, net(ctx), wallet)
    return await monthSummary(ctx, wallet, q.month)
  }

  /** Shareable proof of a payment Klyro relayed. Public by transaction hash. */
  async getReceiptsByHash(hash: string) {
    const ctx = this.ctx
    const n = net(ctx)
    const h = hash
    if (!/^[0-9a-f]{64}$/.test(h)) throw bad('Bad transaction hash.')
    const { rows } = await ctx.db.query(`select address, kind, title, detail, status, at from stellar_events where tx_hash = $1 and kind = 'transfer' order by id limit 1`, [h])
    const abroad = rows[0] ? null : await paidFromAbroad(ctx, h)
    const e = rows[0] ?? (abroad && { address: abroad.from, title: abroad.title, detail: { effects: abroad.payments, feeMode: 'usdc' }, status: 'confirmed', at: abroad.at })
    if (!e) throw notFound('No Klyro payment with that hash.')
    // Not found on the RPC (too old for its retention, or never landed): the stored status stands, never "confirmed".
    let onchain: string = 'unknown'
    try {
      const t = await server(n).getTransaction(h)
      onchain = t.status === rpc.Api.GetTransactionStatus.SUCCESS ? 'confirmed' : t.status === rpc.Api.GetTransactionStatus.FAILED ? 'failed' : 'unknown'
    } catch {
      /* the RPC did not answer; the stored status stands */
    }
    return { hash: h, network: n.name, from: e.address, title: e.title, payments: e.detail?.effects ?? [], status: onchain === 'unknown' ? e.status : onchain, at: e.at.toISOString(), feePaidBy: e.detail?.feeMode === 'usdc' || e.detail?.feeMode === 'later' ? 'you' : 'Klyro', appFee: e.detail?.appFee ?? null, arrives: abroad ? null : await arrivesFor(ctx, h), paidWith: abroad?.paidWith ?? null, explorer: explorerTx(n, h) }
  }

  /** Apps this account lets see its balance and payments. */
  async getAccountsByAddressSharedApps(wallet: string) {
    return sharedWith(this.ctx, wallet)
  }

  async postAccountsByAddressSharedApps(wallet: string, ipHash: string, body: Reader) {
    const { appId, networks } = body(z.object({ appId: z.string().max(40), networks: z.boolean().optional() }))
    const r = await share(this.ctx, wallet, appId, networks)
    await event(this.ctx, { address: wallet, kind: 'session', title: networks ? 'An app can now see your balances on every network, and your payments' : 'An app can now see your balance and payments', detail: { appId }, ipHash })
    return r
  }

  async deleteAccountsByAddressSharedAppsById(id: string, wallet: string, ipHash: string) {
    const r = await unshare(this.ctx, wallet, id)
    await event(this.ctx, { address: wallet, kind: 'session', title: 'An app can no longer see your balance and payments', detail: { appId: id }, ipHash })
    return r
  }

  async getAccountsByAddressRecurring(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select id, to_address, asset, amount, every_secs, next_at, ends_at, session_public, label, active, runs, last_tx, last_error, created_at from stellar_recurring where address = $1 order by created_at desc', [wallet])
    return { items: rows.map((x) => ({ id: x.id, to: x.to_address, asset: x.asset, amount: x.amount, everySecs: x.every_secs, nextAt: x.next_at, endsAt: x.ends_at, sessionKey: x.session_public, label: x.label, active: x.active, runs: x.runs, lastTx: x.last_tx, lastError: x.last_error, createdAt: x.created_at })) }
  }

  /** * Schedules payments made with a session key the passkey already created on-chain, fixed to
   * this recipient. The key can only pay that recipient, up to its limit, until it expires:
   * the server holding it cannot do anything else with the account. */
  async postAccountsByAddressRecurring(wallet: string, ipHash: string, body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const address = wallet
    const i = body(z.object({ to: stellarAddress, asset: z.enum(['XLM', 'USDC']), amount: amountField, everySecs: z.number().int().min(60).max(31 * 86_400), firstAt: z.number().int().positive().optional(), label: z.string().max(60).optional(), sessionSecret: z.string().regex(/^S[A-Z2-7]{55}$/), /** A schedule a Connect app proposed. */ scheduleId: z.string().max(40).optional() }))
    const kp = Keypair.fromSecret(i.sessionSecret)
    const s = await readSession(n, address, kp.rawPublicKey())
    if (!s) throw bad('Create the session key on your account first.')
    if (s.recipient !== i.to) throw bad('The session key must be fixed to this recipient.')
    if (s.token !== tokenOf(n, i.asset).contract) throw bad('The session key is for another token.')
    if (BigInt(s.limit) - BigInt(s.spent) < toUnits(i.amount)) throw bad('The session limit is below one payment.')
    const id = randomToken(9)
    if (i.scheduleId) await approveSchedule(ctx, i.scheduleId, id, address, i)
    const firstAt = new Date((i.firstAt ?? Math.floor(Date.now() / 1000) + 60) * 1000)
    await ctx.db.query(
      'insert into stellar_recurring (id, address, to_address, asset, amount, every_secs, next_at, ends_at, session_public, session_secret_enc, label) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [id, address, i.to, i.asset, i.amount, i.everySecs, firstAt, new Date(s.expiresAt * 1000), kp.publicKey(), encryptSecret(ctx, i.sessionSecret), i.label ?? null],
    )
    await event(ctx, { address, kind: 'session', title: `Recurring payment scheduled: ${i.amount} ${i.asset}`, detail: { to: i.to, everySecs: i.everySecs, sessionKey: kp.publicKey() }, ipHash: ipHash })
    return { id, nextAt: firstAt.toISOString(), endsAt: new Date(s.expiresAt * 1000).toISOString() }
  }

  async getGiveawaysById(id: string) {
    return publicGiveaway(this.ctx, id)
  }

  async getAccountsByAddressGiveaways(wallet: string) {
    return listGiveaways(this.ctx, wallet)
  }

  async postAccountsByAddressGiveaways(wallet: string, ipHash: string, body: Reader) {
    return createGiveaway(this.ctx, wallet, body(giveawayInput), ipHash)
  }

  async postAccountsByAddressGiveawaysClaim(id: string, wallet: string) {
    return claimGiveaway(this.ctx, id, wallet)
  }

  async deleteAccountsByAddressGiveawaysById(id: string, wallet: string, ipHash: string) {
    const r = await stopGiveaway(this.ctx, wallet, id, ipHash)
    if (!r) throw notFound()
    return r
  }

  async getAccountsByAddressAutomations(wallet: string) {
    return listRules(this.ctx, wallet)
  }

  async postAccountsByAddressAutomations(wallet: string, ipHash: string, body: Reader) {
    return { rule: await createRule(this.ctx, wallet, body(ruleInput), ipHash) }
  }

  async deleteAccountsByAddressAutomationsById(id: string, wallet: string, ipHash: string) {
    const r = await stopRule(this.ctx, wallet, id, ipHash)
    if (!r) throw notFound()
    return r
  }

  async getAccountsByAddressPayday(wallet: string) {
    return payday(this.ctx, net(this.ctx), wallet)
  }

  async putAccountsByAddressPayday(wallet: string, ipHash: string, body: Reader) {
    return setPayday(this.ctx, wallet, body(paydayInput).bankPercent, ipHash)
  }

  async deleteAccountsByAddressPayday(wallet: string, ipHash: string) {
    return cancelPayday(this.ctx, wallet, ipHash)
  }

  async getAccountsByAddressNightGuard(wallet: string) {
    return nightGuard(this.ctx, wallet)
  }

  /** A protection against someone holding an unlocked phone: changing it needs the fingerprint or face, not only the sign-in. */
  async putAccountsByAddressNightGuard(wallet: string, authorizationH: string | undefined, ipHash: string, body: Reader) {
    const i = body(nightInput)
    await assertConfirmed(this.ctx, authorizationH)
    return setNightGuard(this.ctx, wallet, i, ipHash)
  }

  async postAccountsByAddressNightGuardHeld(wallet: string, body: Reader) {
    return holdPayment(this.ctx, wallet, body(heldInput))
  }

  async deleteAccountsByAddressNightGuardHeldById(id: string, wallet: string) {
    return cancelHeld(this.ctx, wallet, id)
  }

  async deleteAccountsByAddressRecurringById(id: string, wallet: string, ipHash: string) {
    const ctx = this.ctx
    const { rowCount } = await ctx.db.query(`update stellar_recurring set active = false, session_secret_enc = '' where id = $1 and address = $2`, [id, wallet])
    if (!rowCount) throw notFound()
    await event(ctx, { address: wallet, kind: 'session', title: 'Recurring payment stopped', detail: { id: id }, ipHash: ipHash })
    return { ok: true }
  }
}
