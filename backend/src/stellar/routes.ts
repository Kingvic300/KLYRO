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
import { Router } from '../http/router'
import type { MiddlewareHandler } from '../http/context'
import { createHash, randomBytes } from 'node:crypto'
import { Address, Keypair, StrKey, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { ApiError, bad, notFound, unauthorized, unavailable } from '../lib/errors'
import { body, query, b64Field } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { b64url, decodeB64, randomToken } from '../lib/encoding'
import { normalizeSignature, verifyAssertion } from '../auth/webauthn'
import { accountAddress, classicAccountExists, createAccount, passkeySignature, prepare, read, server, sessionSignature, submit, uncompressed } from './core'
import { explorerTx, stellarNet, tokens, type StellarDeployment } from './net'
import { readAccount, readSession, health, view } from './state'
import { baseAccount, build, counterparties, describe, effects, fromUnits, stellarAction, stellarAddress, amount as amountField, toUnits, tokenOf, type StellarAction } from './actions'
import { assess } from './risk'
import { usdPrice } from '../market/market'
import { kycRoutes, tierRisks } from './kyc'
import { insights, monthSummary, search } from './insights'
import { billsRoutes, fulfilBill } from './bills'
import { bridgeRoutes, fundBridge } from './bridge'
import { cashoutRoutes, fundCashout } from './cashout'
import { onrampRoutes } from './onramp'
import { depositRoutes } from './deposits'
import { developerRoutes } from '../connect/access'
import { closeRoutes } from './close'
import { lastUpkeep } from './upkeep'
import { merchantRoutes, verifiedMerchants } from './merchants'
import { fulfilUsername, usernameRoutes } from './usernames'
import { phoneRoutes } from './phones'
import { devAppRoutes, meter } from '../connect/connect'
import { encryptSecret } from './secrets'
import { enqueueWebhook, safeWebhookUrl } from './webhooks'

const PREP_TTL = 600
const TOKEN_TTL = 12 * 3600
const pubKeyField = z.string().min(40).max(100)

type SEnv = Env & { Variables: Env['Variables'] & { stellarAddress: string } }

function net(ctx: Ctx): StellarDeployment {
  const n = stellarNet(ctx)
  if (!n) throw unavailable('Stellar is not enabled on this deployment.', 'not_configured')
  return n
}

const keyB64 = (k: string) => Buffer.from(uncompressed(decodeB64(k))).toString('base64')

export async function event(ctx: Ctx, e: { address: string; kind: string; title: string; detail?: unknown; txHash?: string | null; status?: 'pending' | 'confirmed' | 'failed'; ipHash?: string }) {
  await ctx.db.query('insert into stellar_events (address, kind, title, detail, tx_hash, status, ip_hash) values ($1,$2,$3,$4,$5,$6,$7)', [
    e.address,
    e.kind,
    e.title,
    e.detail === undefined ? null : JSON.stringify(e.detail),
    e.txHash ?? null,
    e.status ?? 'confirmed',
    e.ipHash ?? null,
  ])
}

/** Contract errors by code, in words. */
const CONTRACT_ERRORS: Record<number, string> = {
  1: 'That key is not a signer on this account.',
  8: 'The app session has expired.',
  9: 'The app session was voided by a recovery.',
  10: 'App sessions can only send their one token.',
  11: 'Over the app session\'s spending limit.',
  12: 'The app session may only pay its one recipient.',
  13: 'Over the per-transfer limit.',
  14: 'Over the daily limit.',
  17: 'You cannot remove your last passkey.',
  18: 'An account can have at most 5 passkeys.',
  19: 'That passkey is already on the account.',
  27: 'Approvals are refused for tokens with a limit.',
  28: 'The account is locked.',
  29: 'The recipient is not on your allowlist.',
  30: 'The allowlist is full (50 addresses).',
  31: 'Unlimited approvals are refused.',
  32: 'That batch is not allowed.',
}
export function explainChainError(msg: string) {
  const m = /Error\(Contract, #(\d+)\)/.exec(msg)
  if (m && CONTRACT_ERRORS[Number(m[1])]) return CONTRACT_ERRORS[Number(m[1])]
  if (/Auth, InvalidAction/.test(msg)) return 'The account refused this: it breaks one of its rules (limit, allowlist or lock), or the signature did not match.'
  if (/Account not found|#13|trustline/i.test(msg)) return 'The recipient cannot receive this asset (no account or no trustline).'
  if (/#10\b|balance/i.test(msg)) return 'Not enough balance.'
  return 'The network refused this transaction.'
}

async function accountExists(n: StellarDeployment, a: string): Promise<boolean> {
  const s = server(n)
  try {
    if (!a.startsWith('C')) return await classicAccountExists(n, baseAccount(a))
    await s.getContractInstance(a)
    return true
  } catch {
    return false
  }
}

/** Transactions Klyro paid the fee for today (UTC). */
async function sponsoredToday(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query(
    `select count(*)::int as n from stellar_events where address = $1 and tx_hash is not null and coalesce(detail->>'feeMode', 'sponsored') = 'sponsored' and at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
    [address],
  )
  return rows[0].n as number
}

/** The fee in USDC for a transaction with this resource fee: XLM cost at the DEX price, plus the inclusion fee, 50% margin, at least 0.01. */
async function usdcFee(ctx: Ctx, resourceStroops: bigint) {
  const xlm = (await usdPrice(ctx, 'stellar')) ?? 0.5
  const usd = (Number(resourceStroops + 200_000n) / 1e7) * xlm * 1.5
  return Math.max(0.01, Math.ceil(usd * 1e4) / 1e4).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
}

async function knownRecipients(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query<{ to: string }>(
    `select distinct jsonb_array_elements_text(detail->'counterparties') as to from stellar_events where address = $1 and kind = 'transfer' and status = 'confirmed'`,
    [address],
  )
  return new Set(rows.map((r) => r.to))
}

export function stellarRoutes(ctx: Ctx) {
  const r = new Router<SEnv>()

  const ipLimit = (name: string, max: number, windowSec: number) => async (c: { get: (k: 'ipHash') => string }, next: () => Promise<void>) => {
    await rateLimit(ctx.redis, `st:${name}:${c.get('ipHash')}`, max, windowSec)
    await next()
  }

  const requireStellar: MiddlewareHandler<SEnv> = async (c, next) => {
    const m = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')
    if (!m) throw unauthorized('Sign in with your passkey first.')
    const address = await ctx.redis.get(`st:tok:${createHash('sha256').update(m[1]).digest('hex')}`)
    if (!address) throw unauthorized()
    const p = c.req.param('address')
    if (p && p !== address) throw new ApiError(403, 'forbidden', 'This sign-in is for another account.')
    c.set('stellarAddress', address)
    await next()
  }

  /** Price for an XLM ⇄ USDC swap through Soroswap, and the minimum out at the given slippage. */
  r.get('/swap/quote', ipLimit('swapq', 60, 60), async (c) => {
    const n = net(ctx)
    const q = query(c, z.object({ from: z.enum(['XLM', 'USDC']), to: z.enum(['XLM', 'USDC']), amount: amountField, slippageBps: z.coerce.number().int().min(10).max(500).default(50) }))
    if (q.from === q.to) throw bad('Pick two different tokens.')
    const t = tokens(n)
    let out: bigint
    try {
      const amounts = (await read(n, n.swapRouter, 'router_get_amounts_out', [nativeToScVal(toUnits(q.amount), { type: 'i128' }), xdr.ScVal.scvVec([new Address(t[q.from].contract).toScVal(), new Address(t[q.to].contract).toScVal()])])) as bigint[]
      out = BigInt(amounts[amounts.length - 1])
    } catch (e) {
      throw new ApiError(422, 'no_route', 'Soroswap has no route for this swap right now.', { simulation: (e as Error).message.slice(0, 200) })
    }
    const min = (out * BigInt(10_000 - q.slippageBps)) / 10_000n
    return c.json({ from: q.from, to: q.to, amount: q.amount, amountOut: fromUnits(out), minOut: fromUnits(min), slippageBps: q.slippageBps, price: Number(out) / Number(toUnits(q.amount)), router: n.swapRouter, network: n.name, deadline: Math.floor(Date.now() / 1000) + 600 })
  })

  r.get('/config', async (c) => {
    const n = stellarNet(ctx)
    if (!n) return c.json({ enabled: false })
    const latest = await ctx.redis.get('st:latestWasm').catch(() => null) ?? (await view(n, n.factoryId, 'account_wasm').then((h) => Buffer.from(h as Uint8Array).toString('hex'), () => null))
    if (latest) await ctx.redis.set('st:latestWasm', latest, 'EX', 600).catch(() => {})
    return c.json({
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
  })

  r.get('/health', async (c) => {
    const up = await lastUpkeep(ctx)
    // Contract rent and paymaster funds from the hourly upkeep (no secrets: balances are public on-chain).
    return c.json({ network: net(ctx).name, ...(await health(net(ctx))), upkeep: up ? { at: up.at, rent: up.rent, paymaster: up.paymaster } : null })
  })

  /* ------------------------------------------------------------ accounts */

  r.post('/accounts', ipLimit('create', ctx.cfg.STELLAR_CREATE_PER_IP_PER_DAY, 86_400), async (c) => {
    const n = net(ctx)
    const i = await body(c, z.object({ publicKey: pubKeyField, credentialId: z.string().min(1).max(1024), label: z.string().min(1).max(60).default('First device') }))
    if ((await lastUpkeep(ctx))?.paymaster.paused) throw unavailable('Klyro is not creating new Stellar accounts for a moment. Try again later.', 'paymaster_low')
    const key = uncompressed(decodeB64(i.publicKey))
    let created
    try {
      created = await createAccount(n, key, ctx.cfg.WEBAUTHN_RP_ID)
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message }, 'stellar create failed')
      if (process.env.DEBUG_ERRORS === '1') console.error('stellar create failed:', e)
      throw unavailable('Could not create the account on Stellar right now. Try again in a minute.')
    }
    await ctx.db.query('insert into stellar_accounts (address, network, public_key, credential_id) values ($1,$2,$3,$4) on conflict (address) do nothing', [created.address, n.name, Buffer.from(key), i.credentialId])
    await ctx.db.query('insert into stellar_devices (address, public_key, credential_id, label) values ($1,$2,$3,$4) on conflict do nothing', [created.address, Buffer.from(key), i.credentialId, i.label])
    await event(ctx, { address: created.address, kind: 'account', title: 'Account created', detail: { device: i.label }, txHash: created.hash, ipHash: c.get('ipHash') })
    return c.json({ address: created.address, tx: created.hash, explorer: explorerTx(n, created.hash) }, 201)
  })

  /** The account for a passkey on this deployment, deployed or not (sign-in on a new device). */
  r.get('/accounts/lookup', ipLimit('lookup', 60, 60), async (c) => {
    const n = net(ctx)
    const q = query(c, z.object({ publicKey: pubKeyField }))
    const address = await accountAddress(n, uncompressed(decodeB64(q.publicKey)), ctx.cfg.WEBAUTHN_RP_ID)
    return c.json({ address, exists: await accountExists(n, address) })
  })

  r.get('/accounts/:address/state', ipLimit('state', 120, 60), async (c) => {
    const n = net(ctx)
    const address = stellarAddress.parse(c.req.param('address'))
    const s = await readAccount(n, address)
    const { rows } = await ctx.db.query('select public_key, label, credential_id, added_at, last_used_at, removed_at from stellar_devices where address = $1', [address])
    const labels = new Map(rows.map((d) => [Buffer.from(d.public_key).toString('base64'), d]))
    return c.json({
      ...s,
      limits: Object.fromEntries(Object.entries(s.limits).map(([k, v]) => [tokenOf(n, k).symbol, { contract: k, perTx: fromUnits(v.perTx), daily: fromUnits(v.daily), spentToday: fromUnits(v.spentToday) }])),
      balances: Object.fromEntries(Object.entries(s.balances).map(([k, v]) => [k, fromUnits(v)])),
      devices: s.passkeys.map((k) => {
        const d = labels.get(k)
        return { publicKey: k, label: d?.label ?? 'Unnamed passkey', credentialId: d?.credential_id ?? null, addedAt: d?.added_at ?? null, lastUsedAt: d?.last_used_at ?? null }
      }),
    })
  })

  /* ------------------------------------------------------------ sign-in */

  r.post('/auth/challenge', ipLimit('challenge', 30, 60), async (c) => {
    const i = await body(c, z.object({ address: stellarAddress }))
    const challenge = randomBytes(32)
    const id = randomToken(16)
    await ctx.redis.set(`st:ch:${id}`, JSON.stringify({ address: i.address, challenge: b64url(challenge) }), 'EX', 300)
    return c.json({ id, challenge: b64url(challenge) })
  })

  /**
   * Sign-in with a passkey this device has not seen (synced to a new browser or phone): no address
   * is known up front. The server finds the passkey by its credential ID, verifies the signature
   * against the key stored at account creation, and checks the key is still on the account on-chain.
   */
  r.post('/auth/discover', ipLimit('challenge', 30, 60), async (c) => {
    const challenge = randomBytes(32)
    const id = randomToken(16)
    await ctx.redis.set(`st:dch:${id}`, b64url(challenge), 'EX', 300)
    return c.json({ id, challenge: b64url(challenge) })
  })

  r.post('/auth/discover/verify', ipLimit('verify', 30, 60), async (c) => {
    const n = net(ctx)
    const i = await body(c, z.object({ id: z.string().max(64), assertion: z.object({ credentialId: z.string().min(1).max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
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
      const v = verifyAssertion(assertion, { publicKey: key, challenge: decodeB64(challenge), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
      if (!v.ok) continue
      const st = await readAccount(n, d.address)
      if (!st.passkeys.includes(Buffer.from(key).toString('base64'))) continue
      const token = randomToken(32)
      await ctx.redis.set(`st:tok:${createHash('sha256').update(token).digest('hex')}`, d.address, 'EX', TOKEN_TTL)
      await ctx.db.query('update stellar_devices set last_used_at = now() where address = $1 and public_key = $2', [d.address, Buffer.from(key)])
      await event(ctx, { address: d.address, kind: 'sign_in', title: 'Signed in on a new device', detail: { device: i.assertion.credentialId.slice(0, 12) }, ipHash: c.get('ipHash') })
      // The app keeps passkeys as compressed P-256 points (33 bytes): 02/03 by y's parity, then x.
      const compressed = Buffer.concat([Buffer.from([key[64] & 1 ? 3 : 2]), Buffer.from(key.slice(1, 33))])
      return c.json({ token, address: d.address, publicKey: compressed.toString('base64'), credentialId: d.credential_id, label: d.label, expiresIn: TOKEN_TTL })
    }
    throw unauthorized('No Klyro account uses this passkey. Create an account instead.')
  })

  /**
   * Signing a computer in from a phone (like WhatsApp Web). The computer opens a request and shows
   * it as a QR code; the phone, signed in with its passkey, approves it; the computer, polling, gets
   * a session for that account once. The computer holds no key: every payment still needs the
   * passkey. Requests last 10 minutes and are good for one approval and one pickup.
   */
  const HANDOFF_TTL = 600
  r.post('/handoff', ipLimit('handoff', 20, 3600), async (c) => {
    const id = randomToken(18)
    const ua = (c.req.header('user-agent') ?? '').slice(0, 300)
    await ctx.redis.set(`st:ho:${id}`, JSON.stringify({ status: 'pending', ua, at: Date.now() }), 'EX', HANDOFF_TTL)
    return c.json({ id, expiresIn: HANDOFF_TTL })
  })

  r.get('/handoff/:id', ipLimit('handoffpoll', 120, 60), async (c) => {
    const key = `st:ho:${c.req.param('id')}`
    const raw = await ctx.redis.get(key)
    if (!raw) return c.json({ status: 'expired' })
    const h = JSON.parse(raw) as { status: string; session?: Record<string, unknown> }
    if (h.status !== 'approved') return c.json({ status: h.status })
    // Handed over once: the first poll after approval takes the session, later ones see nothing.
    if (!(await ctx.redis.getdel(key))) return c.json({ status: 'expired' })
    return c.json({ status: 'approved', ...h.session })
  })

  /** What the phone shows before approving: which browser is asking. */
  r.get('/handoff/:id/info', async (c) => {
    const raw = await ctx.redis.get(`st:ho:${c.req.param('id')}`)
    if (!raw) return c.json({ status: 'expired' })
    const h = JSON.parse(raw) as { status: string; ua: string; at: number }
    return c.json({ status: h.status, device: describeAgent(h.ua), requestedAt: new Date(h.at).toISOString() })
  })

  r.post('/accounts/:address/handoff/:id/approve', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const i = await body(c, z.object({ publicKey: pubKeyField }))
    const key = `st:ho:${c.req.param('id')}`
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
    const compressed = Buffer.concat([Buffer.from([pk[64] & 1 ? 3 : 2]), pk.subarray(1, 33)])
    const session = { token, address, publicKey: compressed.toString('base64'), credentialId: d.credential_id, label: d.label, expiresIn: TOKEN_TTL }
    const ttl = await ctx.redis.ttl(key)
    await ctx.redis.set(key, JSON.stringify({ ...h, status: 'approved', session }), 'EX', Math.max(60, ttl))
    await event(ctx, { address, kind: 'sign_in', title: `Signed in on ${describeAgent(h.ua)} from your phone`, detail: { device: describeAgent(h.ua) }, ipHash: c.get('ipHash') })
    return c.json({ approved: true, device: describeAgent(h.ua) })
  })

  r.post('/auth/verify', ipLimit('verify', 30, 60), async (c) => {
    const n = net(ctx)
    const i = await body(c, z.object({ id: z.string().max(64), publicKey: pubKeyField, assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    const raw = await ctx.redis.getdel(`st:ch:${i.id}`)
    if (!raw) throw unauthorized('That sign-in request expired. Try again.')
    const ch = JSON.parse(raw) as { address: string; challenge: string }
    const key = uncompressed(decodeB64(i.publicKey))
    const v = verifyAssertion(
      { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) },
      { publicKey: key, challenge: decodeB64(ch.challenge), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 },
    )
    if (!v.ok) {
      await event(ctx, { address: ch.address, kind: 'sign_in', title: 'Sign-in refused', detail: { reason: v.reason }, status: 'failed', ipHash: c.get('ipHash') })
      throw unauthorized('The passkey signature did not verify.')
    }
    const s = await readAccount(n, ch.address)
    if (!s.passkeys.includes(Buffer.from(key).toString('base64'))) throw unauthorized('That passkey is not on this account.')
    const token = randomToken(32)
    await ctx.redis.set(`st:tok:${createHash('sha256').update(token).digest('hex')}`, ch.address, 'EX', TOKEN_TTL)
    await ctx.db.query('update stellar_devices set last_used_at = now() where address = $1 and public_key = $2', [ch.address, Buffer.from(key)])
    await event(ctx, { address: ch.address, kind: 'sign_in', title: 'Signed in', detail: { device: i.assertion.credentialId.slice(0, 12) }, ipHash: c.get('ipHash') })
    return c.json({ token, address: ch.address, expiresIn: TOKEN_TTL })
  })

  /* ------------------------------------------------------------ prepare and submit */

  r.post('/prepare', ipLimit('prepare', 60, 60), async (c) => {
    const n = net(ctx)
    const i = await body(c, z.object({ account: stellarAddress, action: stellarAction, requestId: z.string().max(40).optional(), feeMode: z.enum(['auto', 'sponsored', 'usdc']).default('auto') }))
    const original = i.action
    if (i.requestId) await checkRequest(ctx, i.requestId, original)
    const canPayFee = original.type === 'transfer' || original.type === 'batch'
    const used = await sponsoredToday(ctx, i.account)
    const overBudget = used >= ctx.cfg.STELLAR_SPONSORED_PER_DAY
    // Settings changes stay sponsored even over the budget: they are rare and protect the account.
    const payInUsdc = canPayFee && (i.feeMode === 'usdc' || (i.feeMode === 'auto' && overBudget))
    let fee: { asset: 'USDC'; amount: string } | null = null
    let a: StellarAction = original
    if (payInUsdc) {
      const ob = build(n, i.account, original)
      let est = '0'
      try {
        est = (await prepare(n, i.account, ob.contract, ob.fn, ob.args)).resourceFee
      } catch {
        /* the full simulation below reports the refusal */
      }
      fee = { asset: 'USDC', amount: await usdcFee(ctx, BigInt(est)) }
      const transfers = original.type === 'transfer' ? [{ asset: original.asset, to: original.to, amount: original.amount }] : original.type === 'batch' ? original.transfers : []
      a = { type: 'batch', transfers: [...transfers, { asset: 'USDC', to: n.paymaster.publicKey(), amount: fee.amount }] }
    }
    // Cash-outs and bridges are paid to Klyro (amount + fee) through a payment request; say so.
    const bridgeFees: { asset: 'XLM' | 'USDC'; amount: string; kind: 'bridge' | 'cash-out' }[] = []
    if (i.requestId) {
      const [co, br] = await Promise.all([
        ctx.db.query(`select 'USDC' as asset, fee_usdc as fee from cashout_orders where request_id = $1`, [i.requestId]),
        ctx.db.query(`select asset, fee from bridge_orders where request_id = $1`, [i.requestId]),
      ])
      if (co.rows[0]?.fee) bridgeFees.push({ asset: 'USDC', amount: co.rows[0].fee, kind: 'cash-out' })
      if (br.rows[0]?.fee) bridgeFees.push({ asset: br.rows[0].asset, amount: br.rows[0].fee, kind: 'bridge' })
    }
    const [state, known, exists] = await Promise.all([
      readAccount(n, i.account),
      knownRecipients(ctx, i.account),
      Promise.all(counterparties(a).map(async (x) => [x, await accountExists(n, x)] as const)).then(Object.fromEntries),
    ])
    known.add(n.paymaster.publicKey()) // the fee goes to Klyro's paymaster: never a "new recipient"
    const merchants = await verifiedMerchants(ctx, counterparties(a))
    for (const m of merchants.keys()) known.add(m)
    const risks = [
      ...[...merchants.values()].map((m) => ({ level: 'info' as const, code: 'verified_merchant', title: `Verified merchant: ${m.name}`, explain: 'Klyro checked that this address belongs to this business.' })),...(await tierRisks(ctx, n, i.account, original)), ...assess({ n, account: i.account, state, action: a, knownRecipients: known, exists })]
    for (const f of bridgeFees)
      risks.push({ level: 'info' as const, code: f.kind === 'bridge' ? 'bridge_fee' : 'cashout_fee', title: `Klyro ${f.kind} fee: ${f.amount} ${f.asset}`, explain: `Klyro charges ${(f.kind === 'bridge' ? ctx.cfg.STELLAR_BRIDGE_FEE_BPS : ctx.cfg.STELLAR_CASHOUT_FEE_BPS) / 100}% on ${f.kind === 'bridge' ? 'bridges' : 'cash-outs'}. It is included in this payment to Klyro, which sends the rest on. If it fails, you get all of it back.` })
    if (overBudget && !payInUsdc && canPayFee && i.feeMode === 'sponsored')
      risks.push({ level: 'block', code: 'sponsor_budget', title: 'Free transactions used up for today', explain: `Klyro pays the fee for ${ctx.cfg.STELLAR_SPONSORED_PER_DAY} transactions a day. Pay this fee in USDC, or wait until 00:00 UTC.` })
    const what = describe(n, original)
    const preview = {
      ...what,
      network: n.name,
      effects: effects(n, original),
      risks,
      feePaidBy: fee ? ('you' as const) : ('Klyro' as const),
      fee,
      bridgeFees,
      sponsored: { used, perDay: ctx.cfg.STELLAR_SPONSORED_PER_DAY },
      merchants: Object.fromEntries(merchants),
    }
    if (risks.some((x) => x.level === 'block')) return c.json({ id: null, payload: null, preview, blocked: true })

    const b = build(n, i.account, a)
    let p
    try {
      p = await prepare(n, i.account, b.contract, b.fn, b.args)
    } catch (e) {
      const msg = (e as Error).message
      preview.risks.push({ level: 'block', code: 'simulation', title: 'The network would refuse this', explain: explainChainError(msg) })
      return c.json({ id: null, payload: null, preview, blocked: true, simulation: msg.slice(0, 300) })
    }
    const id = randomToken(16)
    await ctx.redis.set(
      `st:prep:${id}`,
      JSON.stringify({ account: i.account, action: original, sent: a, fee, func: p.func, entry: p.entry, validUntil: p.validUntil, payload: b64url(p.payload), requestId: i.requestId ?? null, preview }),
      'EX',
      PREP_TTL,
    )
    return c.json({ id, payload: b64url(p.payload), validUntil: p.validUntil, preview, blocked: false })
  })

  /**
   * Approving a computer's payment on the phone. The computer (signed in without a key) prepares
   * the payment as usual and files the prepared transaction here; the phone lists it, shows the
   * server's own preview, signs the exact payload with its passkey and submits it through /submit,
   * which records the outcome. The computer only learns what /submit actually did.
   */
  type Approval = { address: string; prepId: string; status: 'pending' | 'approved' | 'declined' | 'failed'; device: string; at: number; preview: unknown; payload: string; validUntil: number; result?: unknown; error?: string }
  const apKey = (id: string) => `st:appr:${id}`
  async function settleApproval(prepId: string, out: { status: 'approved' | 'failed'; result?: unknown; error?: string }) {
    const id = await ctx.redis.get(`st:appr:prep:${prepId}`)
    if (!id) return
    const raw = await ctx.redis.get(apKey(id))
    if (!raw) return
    const ttl = await ctx.redis.ttl(apKey(id))
    await ctx.redis.set(apKey(id), JSON.stringify({ ...(JSON.parse(raw) as Approval), ...out }), 'EX', Math.max(120, ttl))
  }
  async function readApproval(address: string, id: string) {
    const raw = await ctx.redis.get(apKey(id))
    if (!raw) return null
    const a = JSON.parse(raw) as Approval
    return a.address === address ? a : null
  }

  r.post('/accounts/:address/approvals', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const i = await body(c, z.object({ prepId: z.string().max(64) }))
    const raw = await ctx.redis.get(`st:prep:${i.prepId}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { account: string; payload: string; validUntil: number; preview?: unknown }
    if (prep.account !== address) throw new ApiError(403, 'forbidden', 'That payment is for another account.')
    const id = randomToken(12)
    const ttl = Math.max(60, await ctx.redis.ttl(`st:prep:${i.prepId}`))
    const a: Approval = { address, prepId: i.prepId, status: 'pending', device: describeAgent(c.req.header('user-agent') ?? ''), at: Date.now(), preview: prep.preview ?? null, payload: prep.payload, validUntil: prep.validUntil }
    await ctx.redis.set(apKey(id), JSON.stringify(a), 'EX', ttl)
    await ctx.redis.set(`st:appr:prep:${i.prepId}`, id, 'EX', ttl)
    await ctx.redis.zadd(`st:appr:list:${address}`, Date.now(), id)
    await ctx.redis.expire(`st:appr:list:${address}`, PREP_TTL)
    return c.json({ id, expiresIn: ttl }, 201)
  })

  r.get('/accounts/:address/approvals', requireStellar, async (c) => {
    const address = c.get('stellarAddress')
    const ids = await ctx.redis.zrevrange(`st:appr:list:${address}`, 0, 19)
    const items = []
    for (const id of ids) {
      const a = await readApproval(address, id)
      if (!a) await ctx.redis.zrem(`st:appr:list:${address}`, id)
      else if (a.status === 'pending') items.push({ id, device: a.device, at: new Date(a.at).toISOString(), preview: a.preview })
    }
    return c.json({ items })
  })

  r.get('/accounts/:address/approvals/:id', requireStellar, async (c) => {
    const a = await readApproval(c.get('stellarAddress'), c.req.param('id'))
    if (!a) return c.json({ status: 'expired' })
    return c.json({ status: a.status, device: a.device, preview: a.preview, prepId: a.prepId, payload: a.payload, validUntil: a.validUntil, result: a.result ?? null, error: a.error ?? null })
  })

  r.post('/accounts/:address/approvals/:id/decline', requireStellar, async (c) => {
    const id = c.req.param('id')
    const a = await readApproval(c.get('stellarAddress'), id)
    if (!a) return c.json({ status: 'expired' })
    if (a.status !== 'pending') return c.json({ status: a.status })
    await ctx.redis.set(apKey(id), JSON.stringify({ ...a, status: 'declined' }), 'EX', Math.max(60, await ctx.redis.ttl(apKey(id))))
    // The prepared transaction can no longer be signed.
    await ctx.redis.del(`st:prep:${a.prepId}`)
    return c.json({ status: 'declined' })
  })

  r.post('/submit', ipLimit('submit', 30, 60), async (c) => {
    const n = net(ctx)
    const i = await body(c, z.object({ id: z.string().max(64), publicKey: pubKeyField, assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    const raw = await ctx.redis.getdel(`st:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { account: string; action: StellarAction; fee: { asset: string; amount: string } | null; func: string; entry: string; validUntil: number; payload: string; requestId: string | null }
    const key = uncompressed(decodeB64(i.publicKey))
    const sig = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    // The contract does not see the origin; check it here so a phishing site's signature is refused before it is sent.
    const v = verifyAssertion(sig, { publicKey: key, challenge: decodeB64(prep.payload), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0, onchainShape: true })
    if (!v.ok) throw unauthorized(`The passkey signature was refused: ${v.reason}.`)
    const compact = normalizeSignature(sig.signature)
    if (!compact) throw bad('Bad signature encoding.')

    const what = describe(n, prep.action)
    const detail = { action: prep.action, effects: effects(n, prep.action), counterparties: counterparties(prep.action), feeMode: prep.fee ? 'usdc' : 'sponsored', feeUsdc: prep.fee?.amount ?? null }
    if (prep.requestId) await ctx.db.query(`update payment_requests set status = 'pending' where id = $1 and status = 'open'`, [prep.requestId])
    let sent
    try {
      sent = await submit(n, prep, passkeySignature(key, sig.authenticatorData, sig.clientDataJSON, compact), ctx.cfg.STELLAR_MAX_FEE_STROOPS)
    } catch (e) {
      const msg = (e as Error).message
      await event(ctx, { address: prep.account, kind: what.kind, title: `${what.title} (refused)`, detail: { ...detail, error: explainChainError(msg) }, status: 'failed', ipHash: c.get('ipHash') })
      await settleApproval(i.id, { status: 'failed', error: explainChainError(msg) })
      if (prep.requestId) await ctx.db.query(`update payment_requests set status = 'open' where id = $1 and status = 'pending'`, [prep.requestId])
      throw new ApiError(422, 'refused', explainChainError(msg), { simulation: msg.slice(0, 300) })
    }
    await ctx.db.query('update stellar_devices set last_used_at = now() where address = $1 and public_key = $2', [prep.account, Buffer.from(key)])
    await afterSuccess(ctx, n, prep.account, prep.action, key)
    await event(ctx, { address: prep.account, kind: what.kind, title: what.title, detail: { ...detail, feeStroops: sent.feeCharged, ledger: sent.ledger }, txHash: sent.hash, ipHash: c.get('ipHash') })
    if (prep.requestId) await markPaid(ctx, n, prep.requestId, prep.account, sent.hash)
    const result = { hash: sent.hash, ledger: sent.ledger, feeStroops: sent.feeCharged, explorer: explorerTx(n, sent.hash), receipt: `/v1/stellar/receipts/${sent.hash}` }
    await settleApproval(i.id, { status: 'approved', result })
    return c.json(result)
  })

  /**
   * A transfer signed with a session key instead of the passkey: a computer's wallet PIN unlocks a
   * session key the phone approved, with a spending cap and an expiry the contract enforces. Only a
   * plain transfer of the session's token, with Klyro paying the fee, can be signed this way.
   */
  r.post('/submit-session', ipLimit('submit', 30, 60), async (c) => {
    const n = net(ctx)
    const i = await body(c, z.object({ id: z.string().max(64), sessionKey: z.string().regex(/^G[A-Z2-7]{55}$/), signature: b64Field }))
    const raw = await ctx.redis.getdel(`st:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { account: string; action: StellarAction; sent: StellarAction; fee: { asset: string; amount: string } | null; func: string; entry: string; validUntil: number; payload: string; requestId: string | null }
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
    const detail = { action: prep.action, effects: effects(n, prep.action), counterparties: counterparties(prep.action), feeMode: 'sponsored', signer: 'wallet_pin' }
    if (prep.requestId) await ctx.db.query(`update payment_requests set status = 'pending' where id = $1 and status = 'open'`, [prep.requestId])
    let sent
    try {
      sent = await submit(n, prep, sessionSignature(pk, sig), ctx.cfg.STELLAR_MAX_FEE_STROOPS)
    } catch (e) {
      const msg = (e as Error).message
      await event(ctx, { address: prep.account, kind: what.kind, title: `${what.title} (refused)`, detail: { ...detail, error: explainChainError(msg) }, status: 'failed', ipHash: c.get('ipHash') })
      if (prep.requestId) await ctx.db.query(`update payment_requests set status = 'open' where id = $1 and status = 'pending'`, [prep.requestId])
      throw new ApiError(422, 'refused', explainChainError(msg), { simulation: msg.slice(0, 300) })
    }
    await afterSuccess(ctx, n, prep.account, prep.action, pk)
    await event(ctx, { address: prep.account, kind: what.kind, title: `${what.title} (wallet PIN)`, detail: { ...detail, feeStroops: sent.feeCharged, ledger: sent.ledger }, txHash: sent.hash, ipHash: c.get('ipHash') })
    if (prep.requestId) await markPaid(ctx, n, prep.requestId, prep.account, sent.hash)
    return c.json({ hash: sent.hash, ledger: sent.ledger, feeStroops: sent.feeCharged, explorer: explorerTx(n, sent.hash), receipt: `/v1/stellar/receipts/${sent.hash}` })
  })

  /* ------------------------------------------------------------ timeline, activity, devices */

  r.get('/accounts/:address/timeline', requireStellar, async (c) => {
    const q = query(c, z.object({ cursor: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), kind: z.string().max(20).optional() }))
    const { rows } = await ctx.db.query(
      `select id, kind, title, detail, tx_hash, status, at from stellar_events where address = $1 and ($2::bigint is null or id < $2) and ($3::text is null or kind = $3) order by id desc limit $4`,
      [c.get('stellarAddress'), q.cursor ?? null, q.kind ?? null, q.limit],
    )
    return c.json({
      items: rows.map((e) => ({ id: String(e.id), kind: e.kind, title: e.title, detail: e.detail, tx: e.tx_hash, status: e.status, at: e.at.toISOString(), explorer: e.tx_hash ? explorerTx(net(ctx), e.tx_hash) : null })),
      nextCursor: rows.length === q.limit ? String(rows[rows.length - 1].id) : null,
    })
  })

  r.get('/accounts/:address/insights', requireStellar, async (c) => c.json(await insights(ctx, c.get('stellarAddress'))))
  r.get('/accounts/:address/search', requireStellar, async (c) => {
    const q = query(c, z.object({ q: z.string().min(1).max(200) }))
    return c.json(await search(ctx, c.get('stellarAddress'), q.q))
  })

  /** Payments received in the RPC's retention window (about 7 days), from token transfer events. */
  r.get('/accounts/:address/incoming', ipLimit('incoming', 30, 60), async (c) => {
    const n = net(ctx)
    const address = stellarAddress.parse(c.req.param('address'))
    const s = server(n)
    const latest = (await s.getLatestLedger()).sequence
    const start = Math.max(latest - 120_000, 1)
    const to = new Address(address).toScVal().toXDR('base64')
    const transfer = xdr.ScVal.scvSymbol('transfer').toXDR('base64')
    const items: { token: string; asset: string; from: string; amount: string; ledger: number; at: string; tx: string }[] = []
    try {
      const ev = await s.getEvents({ startLedger: start, filters: [{ type: 'contract', contractIds: [n.xlmSac, n.usdcSac], topics: [[transfer, '*', to, '*']] }], limit: 100 })
      for (const e of ev.events) {
        const from = scValToNative(e.topic[1]) as string
        const v = scValToNative(e.value) as bigint | { amount: bigint }
        const amt = typeof v === 'bigint' ? v : v.amount
        items.push({ token: e.contractId?.toString() ?? '', asset: tokenOf(n, e.contractId?.toString() ?? '').symbol, from, amount: fromUnits(amt), ledger: e.ledger, at: e.ledgerClosedAt, tx: e.txHash })
      }
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message }, 'incoming events failed')
    }
    // The network keeps about a week of events: remember what arrived for the monthly summary.
    if (items.length)
      await ctx.db
        .query(
          `insert into stellar_incoming (address, tx, asset, from_address, amount, at) select $1, * from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[]) on conflict do nothing`,
          [address, items.map((x) => x.tx), items.map((x) => x.asset), items.map((x) => x.from), items.map((x) => x.amount), items.map((x) => x.at)],
        )
        .catch((e: Error) => ctx.log.warn({ err: e.message }, 'incoming save failed'))
    return c.json({ items: items.reverse() })
  })

  /** A session key's live state, read from the contract. */
  r.get('/accounts/:address/sessions/:key', ipLimit('session', 60, 60), async (c) => {
    const n = net(ctx)
    const k = c.req.param('key')
    if (!StrKey.isValidEd25519PublicKey(k)) throw bad('Bad session key.')
    const s = await readSession(n, stellarAddress.parse(c.req.param('address')), StrKey.decodeEd25519PublicKey(k))
    if (!s) throw notFound('No such session on this account.')
    return c.json({ ...s, limit: fromUnits(s.limit), spent: fromUnits(s.spent), asset: tokenOf(n, s.token).symbol })
  })

  /* ------------------------------------------------------------ payment requests, receipts */

  r.post('/pay/requests', ipLimit('payreq', 30, 3600), async (c) => {
    const n = net(ctx)
    const i = await body(c, z.object({ to: stellarAddress, asset: z.enum(['XLM', 'USDC']), amount: amountField.optional(), memo: z.string().max(80).optional(), webhookUrl: z.string().url().max(500).optional(), expiresInSecs: z.number().int().min(300).max(90 * 86_400).default(7 * 86_400) }))
    if (i.webhookUrl && !safeWebhookUrl(ctx, i.webhookUrl)) throw bad('Webhook URLs must be https and not point at a private address.')
    const id = randomToken(9)
    const secret = i.webhookUrl ? `whsec_${randomToken(24)}` : null
    await ctx.db.query(
      `insert into payment_requests (id, network, to_address, asset, amount, memo, webhook_url, webhook_secret, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9))`,
      [id, n.name, i.to, i.asset, i.amount ?? null, i.memo ?? null, i.webhookUrl ?? null, secret, i.expiresInSecs],
    )
    return c.json({ id, url: `${ctx.cfg.APP_URL}/pay/${id}`, webhookSecret: secret ?? undefined }, 201)
  })

  r.get('/pay/requests/:id', ipLimit('payreq-get', 120, 60), async (c) => {
    await ctx.db.query(`update payment_requests set status = 'expired' where id = $1 and status = 'open' and expires_at < now()`, [c.req.param('id')])
    const { rows } = await ctx.db.query('select * from payment_requests where id = $1', [c.req.param('id')])
    const p = rows[0]
    if (!p) throw notFound('No such payment request.')
    return c.json({ id: p.id, network: p.network, to: p.to_address, asset: p.asset, amount: p.amount, memo: p.memo, status: p.status, paidTx: p.paid_tx, paidBy: p.paid_by, createdAt: p.created_at, expiresAt: p.expires_at, paidAt: p.paid_at })
  })

  r.get('/pay/requests', ipLimit('payreq-list', 60, 60), async (c) => {
    const q = query(c, z.object({ to: stellarAddress }))
    const { rows } = await ctx.db.query('select id, asset, amount, memo, status, paid_tx, created_at, paid_at, expires_at, payer_address from payment_requests where to_address = $1 order by created_at desc limit 50', [q.to])
    return c.json({ items: rows.map((p) => ({ id: p.id, asset: p.asset, amount: p.amount, memo: p.memo, status: p.status === 'open' && p.expires_at < new Date() ? 'expired' : p.status, paidTx: p.paid_tx, createdAt: p.created_at, paidAt: p.paid_at, payer: p.payer_address ?? null })) })
  })

  /* ------------------------------------------------------------ asking another Klyro wallet */

  /** Ask a Klyro wallet for money: the request shows up in their app. Only the signed-in requester can send it. */
  r.post('/accounts/:address/asks', requireStellar, async (c) => {
    const n = net(ctx)
    const me = c.get('stellarAddress')
    const i = await body(c, z.object({ payer: stellarAddress, asset: z.enum(['XLM', 'USDC']), amount: amountField, memo: z.string().max(80).optional() }))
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
    return c.json({ id, url: `${ctx.cfg.APP_URL}/pay/${id}` }, 201)
  })

  /** Requests other wallets sent to this one, still waiting for an answer. */
  r.get('/accounts/:address/asks/incoming', requireStellar, async (c) => {
    const { rows } = await ctx.db.query(
      `select p.id, p.to_address, p.asset, p.amount, p.memo, p.created_at, p.expires_at, u.name
         from payment_requests p left join stellar_usernames u on u.address = p.to_address
        where p.payer_address = $1 and p.status = 'open' and p.expires_at > now()
        order by p.created_at desc limit 20`,
      [c.get('stellarAddress')],
    )
    return c.json({ items: rows.map((p) => ({ id: p.id, from: p.to_address, fromName: p.name ?? null, asset: p.asset, amount: p.amount, memo: p.memo, createdAt: p.created_at, expiresAt: p.expires_at })) })
  })

  /** Says no to a request: the requester sees it declined, and it can no longer be paid. */
  r.post('/accounts/:address/asks/:id/decline', requireStellar, async (c) => {
    const { rowCount } = await ctx.db.query(`update payment_requests set status = 'declined', declined_at = now() where id = $1 and payer_address = $2 and status = 'open'`, [c.req.param('id'), c.get('stellarAddress')])
    if (!rowCount) throw notFound('No open request with that id for this wallet.')
    return c.json({ ok: true })
  })

  /** Money in and out for one calendar month, by kind. */
  r.get('/accounts/:address/month', requireStellar, async (c) => {
    const q = query(c, z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }))
    return c.json(await monthSummary(ctx, c.get('stellarAddress'), q.month))
  })

  /** Shareable proof of a payment Klyro relayed. Public by transaction hash. */
  r.get('/receipts/:hash', ipLimit('receipt', 120, 60), async (c) => {
    const n = net(ctx)
    const h = c.req.param('hash')
    if (!/^[0-9a-f]{64}$/.test(h)) throw bad('Bad transaction hash.')
    const { rows } = await ctx.db.query(`select address, kind, title, detail, status, at from stellar_events where tx_hash = $1 and kind = 'transfer' order by id limit 1`, [h])
    const e = rows[0]
    if (!e) throw notFound('No Klyro payment with that hash.')
    let onchain: string = 'unknown'
    try {
      const t = await server(n).getTransaction(h)
      onchain = t.status === rpc.Api.GetTransactionStatus.SUCCESS ? 'confirmed' : t.status === rpc.Api.GetTransactionStatus.FAILED ? 'failed' : 'confirmed'
    } catch {
      /* rpc retention passed; the stored status stands */
    }
    return c.json({ hash: h, network: n.name, from: e.address, title: e.title, payments: e.detail?.effects ?? [], status: onchain === 'unknown' ? e.status : onchain, at: e.at.toISOString(), feePaidBy: 'Klyro', explorer: explorerTx(n, h) })
  })

  /* ------------------------------------------------------------ recurring payments */

  r.get('/accounts/:address/recurring', requireStellar, async (c) => {
    const { rows } = await ctx.db.query('select id, to_address, asset, amount, every_secs, next_at, ends_at, session_public, label, active, runs, last_tx, last_error, created_at from stellar_recurring where address = $1 order by created_at desc', [c.get('stellarAddress')])
    return c.json({ items: rows.map((x) => ({ id: x.id, to: x.to_address, asset: x.asset, amount: x.amount, everySecs: x.every_secs, nextAt: x.next_at, endsAt: x.ends_at, sessionKey: x.session_public, label: x.label, active: x.active, runs: x.runs, lastTx: x.last_tx, lastError: x.last_error, createdAt: x.created_at })) })
  })

  /**
   * Schedules payments made with a session key the passkey already created on-chain, fixed to
   * this recipient. The key can only pay that recipient, up to its limit, until it expires:
   * the server holding it cannot do anything else with the account.
   */
  r.post('/accounts/:address/recurring', requireStellar, async (c) => {
    const n = net(ctx)
    const address = c.get('stellarAddress')
    const i = await body(c, z.object({ to: stellarAddress, asset: z.enum(['XLM', 'USDC']), amount: amountField, everySecs: z.number().int().min(60).max(31 * 86_400), firstAt: z.number().int().positive().optional(), label: z.string().max(60).optional(), sessionSecret: z.string().regex(/^S[A-Z2-7]{55}$/) }))
    const kp = Keypair.fromSecret(i.sessionSecret)
    const s = await readSession(n, address, kp.rawPublicKey())
    if (!s) throw bad('Create the session key on your account first.')
    if (s.recipient !== i.to) throw bad('The session key must be fixed to this recipient.')
    if (s.token !== tokenOf(n, i.asset).contract) throw bad('The session key is for another token.')
    if (BigInt(s.limit) - BigInt(s.spent) < toUnits(i.amount)) throw bad('The session limit is below one payment.')
    const id = randomToken(9)
    const firstAt = new Date((i.firstAt ?? Math.floor(Date.now() / 1000) + 60) * 1000)
    await ctx.db.query(
      'insert into stellar_recurring (id, address, to_address, asset, amount, every_secs, next_at, ends_at, session_public, session_secret_enc, label) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [id, address, i.to, i.asset, i.amount, i.everySecs, firstAt, new Date(s.expiresAt * 1000), kp.publicKey(), encryptSecret(ctx, i.sessionSecret), i.label ?? null],
    )
    await event(ctx, { address, kind: 'session', title: `Recurring payment scheduled: ${i.amount} ${i.asset}`, detail: { to: i.to, everySecs: i.everySecs, sessionKey: kp.publicKey() }, ipHash: c.get('ipHash') })
    return c.json({ id, nextAt: firstAt.toISOString(), endsAt: new Date(s.expiresAt * 1000).toISOString() }, 201)
  })

  r.delete('/accounts/:address/recurring/:id', requireStellar, async (c) => {
    const { rowCount } = await ctx.db.query(`update stellar_recurring set active = false, session_secret_enc = '' where id = $1 and address = $2`, [c.req.param('id'), c.get('stellarAddress')])
    if (!rowCount) throw notFound()
    await event(ctx, { address: c.get('stellarAddress'), kind: 'session', title: 'Recurring payment stopped', detail: { id: c.req.param('id') }, ipHash: c.get('ipHash') })
    return c.json({ ok: true })
  })

  r.route('/', billsRoutes(ctx, requireStellar as MiddlewareHandler, (address, title, detail) => event(ctx, { address, kind: 'bill', title, detail })))
  r.route('/', bridgeRoutes(ctx, requireStellar as MiddlewareHandler, (address, title, detail) => event(ctx, { address, kind: 'bridge', title, detail })))
  r.route('/', cashoutRoutes(ctx, requireStellar as MiddlewareHandler, (address, title, detail) => event(ctx, { address, kind: 'cashout', title, detail })))
  r.route('/', depositRoutes(ctx, requireStellar as MiddlewareHandler))
  r.route('/', developerRoutes(ctx, requireStellar as MiddlewareHandler))
  r.route('/', closeRoutes(ctx, requireStellar as MiddlewareHandler))
  r.route('/', onrampRoutes(ctx, requireStellar as MiddlewareHandler, (address, title, detail) => event(ctx, { address, kind: 'onramp', title, detail })))
  r.route('/', merchantRoutes(ctx, requireStellar as MiddlewareHandler))
  r.route('/', usernameRoutes(ctx, requireStellar as MiddlewareHandler))
  r.route('/', phoneRoutes(ctx, requireStellar as MiddlewareHandler))
  r.route('/', devAppRoutes(ctx, requireStellar as MiddlewareHandler))
  r.route(
    '/',
    kycRoutes(ctx, requireStellar as MiddlewareHandler, (address, title, detail, status) => event(ctx, { address, kind: 'kyc', title, detail, status })),
  )
  return r
}

/** Bookkeeping after a confirmed action: device labels. */
async function afterSuccess(ctx: Ctx, _n: StellarDeployment, address: string, a: StellarAction, _signer: Uint8Array) {
  if (a.type === 'add_passkey')
    await ctx.db.query(
      'insert into stellar_devices (address, public_key, credential_id, label) values ($1,$2,$3,$4) on conflict (address, public_key) do update set label = excluded.label, removed_at = null',
      [address, Buffer.from(uncompressed(decodeB64(a.publicKey))), a.credentialId ?? null, a.label],
    )
  if (a.type === 'remove_passkey') await ctx.db.query('update stellar_devices set removed_at = now() where address = $1 and public_key = $2', [address, Buffer.from(uncompressed(decodeB64(a.publicKey)))])
}

async function checkRequest(ctx: Ctx, id: string, a: StellarAction) {
  const { rows } = await ctx.db.query('select * from payment_requests where id = $1', [id])
  const p = rows[0]
  if (!p) throw notFound('No such payment request.')
  if (p.status !== 'open' || (p.expires_at && p.expires_at < new Date())) throw bad(`This request is ${p.status === 'open' ? 'expired' : p.status}.`, 'request_closed')
  if (a.type !== 'transfer' || a.to !== p.to_address || a.asset !== p.asset || (p.amount && toUnits(a.amount) !== toUnits(p.amount))) throw bad('The payment does not match the request.', 'request_mismatch')
}

async function markPaid(ctx: Ctx, n: StellarDeployment, id: string, payer: string, hash: string) {
  const { rows } = await ctx.db.query(`update payment_requests set status = 'paid', paid_tx = $2, paid_by = $3, paid_at = now() where id = $1 returning *`, [id, hash, payer])
  const p = rows[0]
  if (p?.app_id) await meter(ctx, p.app_id, 'payment', p.asset === 'USDC' ? Number(p.amount ?? 0) : Number(p.amount ?? 0) * ((await usdPrice(ctx, 'stellar')) ?? 0))
  if (p?.webhook_url) await enqueueWebhook(ctx, p.webhook_url, p.webhook_secret, 'payment.confirmed', { requestId: p.id, network: n.name, to: p.to_address, from: payer, asset: p.asset, amount: p.amount, memo: p.memo, tx: hash, paidAt: p.paid_at })
  await event(ctx, { address: p.to_address, kind: 'request', title: `Payment request paid: ${p.amount ?? ''} ${p.asset}`.replace('  ', ' '), detail: { requestId: id, from: payer }, txHash: hash })
  // A cash-out or bridge paid to Klyro: send the amount on now (or pay the user back).
  const co = await fundCashout(ctx, id, payer)
  if (co) await event(ctx, { address: payer, kind: 'cashout', title: co.status === 'deposited' ? `Cash-out started: ₦${co.order.amount_ngn} to ${co.order.bank_name} ••${co.order.account_last4}` : 'Cash-out could not start; refunded', detail: { orderId: co.order.id }, txHash: co.order.deposit_tx, status: co.status === 'deposited' ? 'confirmed' : 'failed' })
  const br = await fundBridge(ctx, id, payer)
  if (br) await event(ctx, { address: payer, kind: 'bridge', title: br.status === 'deposited' ? `Bridge started: ${br.order.amount_in} ${br.order.asset}` : 'Bridge could not start; refunded', detail: { orderId: br.order.id, recipient: br.order.recipient }, txHash: br.order.deposit_tx, status: br.status === 'deposited' ? 'confirmed' : 'failed' })
  // A username bought or renewed: grant it now, or refund.
  const un = await fulfilUsername(ctx, id, payer)
  if (un)
    await event(ctx, {
      address: payer,
      kind: 'username',
      title: un.status === 'granted' ? `@${un.name} ${un.kind === 'renew' ? 'renewed' : 'is yours'} until ${un.expiresAt.toISOString().slice(0, 10)}` : `@${un.name} could not be granted; ${un.status === 'refunded' ? 'refunded' : 'refund pending'}`,
      detail: un,
      status: un.status === 'granted' ? 'confirmed' : 'failed',
    })
  // A bill order: buy it now, or refund.
  const bill = await fulfilBill(ctx, id, payer)
  if (bill)
    await event(ctx, {
      address: payer,
      kind: 'bill',
      title: bill.status === 'delivered' ? 'Bill paid and delivered' : bill.status === 'processing' ? 'Bill paid; the provider is delivering it' : `Bill ${bill.status}: ${'error' in bill ? bill.error : ''}`.trim(),
      detail: bill,
      status: bill.status === 'delivered' ? 'confirmed' : bill.status === 'processing' ? 'pending' : 'failed',
    })
}

export { keyB64 }

/** "Firefox on Linux"-style name for a user agent, for the phone's confirmation and the timeline. */
function describeAgent(ua: string) {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'a browser'
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'another computer'
  return `${browser} on ${os}`
}
