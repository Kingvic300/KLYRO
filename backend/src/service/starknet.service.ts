/**
 * /v1/starknet: the Starknet side of a Klyro wallet. Every wallet has a passkey account on
 * Starknet too, at an address fixed by the wallet's passkey; the app shows both as one wallet.
 * The flow is the same as on Stellar (stellar.service.ts):
 *
 *   prepare  structured action -> the calls it maps to, dry-run, explained and risk-checked;
 *            returns the 32-byte payload (KlyroAccount::signing_hash) the passkey signs
 *   submit   the passkey's WebAuthn assertion -> checked here (origin, rpId), then sent by Klyro's
 *            relayer to account.execute_signed, which checks the signature and its rules again
 *
 * The relayer sends and pays every transaction, so users never hold STRK. The account is deployed
 * with its first transaction, once it holds money (Klyro pays for that).
 */
import { assertChainEnabled } from '../chains/switches'
import { Injectable } from '@nestjs/common'
import { hash as snHash } from 'starknet'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { b64Field } from '../dtos/common.dto'
import { ApiError, bad, notFound, unauthorized } from '../exception/errors'
import { b64url, decodeB64, randomToken } from '../utils/encoding'
import { bytesToBig, challengeBytes, normalize, point, selector, sessionHash, signingHash, u256, webauthnCalldata, type SnCall } from '../gateway/starknet'
import { jointChallenge } from '../gateway/joint'
import { settleApproval } from './approvals'
import { swapCalls, swapQuote as avnuQuote } from '../gateway/avnu'
import { matchRpId, normalizeSignature, verifyAssertion } from './auth/webauthn'
import { uncompressed } from './stellar/core'
import { build, counterparties, describe, effects, fromUnits, isSettings, starknetAction, starknetAddress, toUnits, unitsOf, type FeeTransfer, type StarknetAction } from './starknet/actions'
import { dryRun, executeJoint, executeSession, executeSigned, feeFri, health, isDeployed, view } from './starknet/core'
import { explorerAddress, explorerTx, starknetNet, tokenOf } from './starknet/net'
import { assess } from './starknet/risk'
import { readAccount, readSession } from './starknet/state'
import { PREP_TTL, createStarknetAccount, event, explainChainError, knownRecipients, markDeployed, net, settingsToday, sponsoredToday, usdcFee, walletAccount } from './starknet/wallet'

const wallet = z.string().regex(/^[GC][A-Z2-7]{55}$/, 'must be a Klyro wallet address')
const pubKey = z.string().min(40).max(100)

interface Prep {
  wallet: string
  address: string
  deploy: boolean
  action: StarknetAction
  calls: SnCall[]
  nonce: string
  expiresAt: number
  payload: string
  fee: { asset: 'USDC'; amount: string } | null
  feeMode: 'sponsored' | 'usdc' | 'settings'
  preview: unknown
}

@Injectable()
export class StarknetService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  config() {
    const n = starknetNet(this.ctx)
    if (!n) return { enabled: false }
    return {
      enabled: true,
      network: n.name,
      factory: n.factory,
      accountClass: n.accountClass,
      relayer: n.relayerAddress,
      tokens: Object.values(n.tokens).map(({ symbol, name, contract, decimals }) => ({ symbol, name, contract, decimals })),
      sponsoredPerDay: this.ctx.cfg.STARKNET_SPONSORED_PER_DAY,
      explorer: n.name === 'mainnet' ? 'https://voyager.online' : 'https://sepolia.voyager.online',
    }
  }

  async health() {
    const n = net(this.ctx)
    const h = await health(n)
    const [low, high] = await view(n, n.tokens.STRK.contract, 'balance_of', [n.relayerAddress]).catch(() => [0n, 0n])
    const strk = Number(fromUnits(low + (high << 128n), 18))
    return { network: n.name, ...h, relayer: { address: n.relayerAddress, strk, low: strk < this.ctx.cfg.STARKNET_RELAYER_MIN_STRK } }
  }

  /** The wallet's Starknet account: address, whether it is live, balances, limits, devices and protections. */
  async account(walletParam: string) {
    const ctx = this.ctx
    const n = net(ctx)
    const w = wallet.parse(walletParam)
    const a = await walletAccount(ctx, n, w)
    const s = await readAccount(n, a.address)
    if (s.exists && !a.deployed) await markDeployed(ctx, a.address)
    // A wallet made before Starknet was on (or whose deploy failed) gets its account now.
    if (!s.exists) void createStarknetAccount(ctx, w).catch((e) => ctx.log.warn({ err: (e as Error).message, wallet: w }, 'starknet deploy failed'))
    const { rows } = await ctx.db.query('select public_key, label, credential_id, added_at, last_used_at from stellar_devices where address = $1 and removed_at is null', [w])
    const labels = new Map(rows.map((d) => [Buffer.from(uncompressed(d.public_key)).toString('base64'), d]))
    const passkeys = s.exists ? s.passkeys : [Buffer.from(a.publicKey).toString('base64')]
    return {
      ...s,
      passkeys,
      network: n.name,
      explorer: explorerAddress(n, a.address),
      balances: Object.fromEntries(Object.entries(s.balances).map(([k, v]) => [k, fromUnits(v, tokenOf(n, k).decimals)])),
      limits: Object.fromEntries(
        Object.entries(s.limits).map(([c, l]) => {
          const t = tokenOf(n, c)
          return [t.symbol, { contract: c, perTx: fromUnits(l.perTx, t.decimals), daily: fromUnits(l.daily, t.decimals), spentToday: fromUnits(l.spentToday, t.decimals) }]
        }),
      ),
      devices: passkeys.map((k) => {
        const d = labels.get(k)
        return { publicKey: k, label: d?.label ?? 'Unnamed passkey', credentialId: d?.credential_id ?? null, addedAt: d?.added_at ?? null, lastUsedAt: d?.last_used_at ?? null }
      }),
    }
  }

  /** A swap quote through AVNU, for the amount after Klyro's swap fee: what arrives, and at least what. */
  async swapQuote(query: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const q = query(z.object({ wallet, from: z.string().max(80), to: z.string().max(80), amount: z.string().regex(/^\d{1,30}(\.\d{1,18})?$/) }))
    const a = await walletAccount(ctx, n, q.wallet)
    const from = tokenOf(n, q.from)
    const to = tokenOf(n, q.to)
    if (from.contract === to.contract) throw bad('Pick two different tokens.')
    const sold = unitsOf(n, q.from, q.amount)
    const fee = (sold * BigInt(ctx.cfg.STARKNET_SWAP_FEE_BPS)) / 10_000n
    const r = await avnuQuote(ctx, n.name, from.contract, to.contract, sold - fee, a.address)
    const minOut = (r.buyAmount * 99n) / 100n
    return { quoteId: r.quoteId, from: from.symbol, to: to.symbol, amount: q.amount, out: fromUnits(r.buyAmount, to.decimals), minOut: fromUnits(minOut, to.decimals), fee: fee > 0n ? { asset: from.symbol, amount: fromUnits(fee, from.decimals) } : null }
  }

  async prepare(body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const i = body(z.object({ wallet, action: starknetAction, feeMode: z.enum(['auto', 'sponsored', 'usdc']).default('auto'), publicKey: pubKey.optional() }))
    await assertChainEnabled(ctx, 'starknet', n.name)
    const a = await walletAccount(ctx, n, i.wallet)
    const state = await readAccount(n, a.address)
    const original = i.action
    if (original.type === 'upgrade') {
      const ok = ctx.cfg.STARKNET_UPGRADE_CLASS_HASHES.split(',').map((h) => h.trim().toLowerCase().replace(/^0x0*/, '')).filter(Boolean)
      if (!ok.includes(original.classHash.toLowerCase().replace(/^0x0*/, ''))) throw bad('That is not account code Klyro has published, so it cannot be installed.', 'unknown_class')
    }
    const settings = isSettings(original)
    const canCarryFee = original.type === 'transfer' || original.type === 'batch' || original.type === 'approve' || original.type === 'swap'
    // A swap: AVNU's route for the amount after Klyro's swap fee, checked call by call, fee first.
    let route: SnCall[] = []
    if (original.type === 'swap') {
      const from = tokenOf(n, original.from)
      const sold = unitsOf(n, original.from, original.amount)
      const fee = (sold * BigInt(ctx.cfg.STARKNET_SWAP_FEE_BPS)) / 10_000n
      const calls = await swapCalls(ctx, n.name, original.quoteId, a.address, from.contract, sold - fee, 0.01)
      route = [...(fee > 0n ? [{ to: from.contract, selector: selector('transfer'), calldata: [n.relayerAddress, ...u256(fee)] }] : []), ...calls]
    }
    const deploy = state.exists ? null : a
    /*
     * Who pays: Klyro pays the deploy, settings changes (STARKNET_SETTINGS_PER_DAY a day; they can't
     * carry a payment) and STARKNET_SPONSORED_PER_DAY other transactions a day, counted with the
     * wallet's Stellar ones. Past that the user pays in USDC, in the same transaction.
     */
    const used = await sponsoredToday(ctx, i.wallet)
    const perDay = ctx.cfg.STARKNET_SPONSORED_PER_DAY
    const overBudget = canCarryFee && used >= perDay
    const userPays = canCarryFee && (i.feeMode === 'usdc' || (i.feeMode === 'auto' && overBudget))
    let check: StarknetAction = original
    try {
      build(n, a.address, original, [], route) // too many decimal places for a token, and the like
    } catch (e) {
      throw bad((e as Error).message)
    }
    const fees: FeeTransfer[] = []
    if (userPays) {
      const dry = await dryRun(n, a.address, deploy, build(n, a.address, original, [], route))
      const fee = await usdcFee(ctx, feeFri(dry.ok ? dry.feeFri : 10n ** 16n))
      fees.push({ asset: 'USDC', to: n.relayerAddress, amount: fee })
      if (original.type === 'transfer' || original.type === 'batch') {
        const ts = original.type === 'transfer' ? [{ asset: original.asset, to: original.to, amount: original.amount }] : original.transfers
        check = { type: 'batch', transfers: [...ts, ...fees] }
      }
    }
    const tos = counterparties(check)
    const [known, exists] = await Promise.all([knownRecipients(ctx, i.wallet), Promise.all(tos.map(async (x) => [x, await isDeployed(n, x).catch(() => true)] as const)).then(Object.fromEntries)])
    const signer = i.publicKey ? Buffer.from(uncompressed(decodeB64(i.publicKey))).toString('base64') : undefined
    const risks = assess({ n, account: a.address, state, action: check, knownRecipients: known, exists, feeTo: n.relayerAddress, signer })
    if (original.type === 'approve' && fees.length && BigInt(state.balances.USDC ?? '0') < unitsOf(n, 'USDC', fees[0].amount))
      risks.push({ level: 'block', code: 'balance', title: 'Not enough USDC for the fee', explain: `The network fee is ${fees[0].amount} USDC.` })
    if (overBudget && i.feeMode === 'sponsored')
      risks.push({ level: 'block', code: 'sponsor_budget', title: 'Free transactions used up for today', explain: `Klyro pays the fee for ${perDay} transactions a day. Pay this fee in USDC, or wait until 00:00 UTC.` })
    if (settings && original.type !== 'lock' && original.type !== 'unlock' && (await settingsToday(ctx, i.wallet)) >= ctx.cfg.STARKNET_SETTINGS_PER_DAY)
      risks.push({ level: 'block', code: 'settings_budget', title: 'Settings changes used up for today', explain: `Klyro pays for ${ctx.cfg.STARKNET_SETTINGS_PER_DAY} settings changes a day. Try again after 00:00 UTC. Lock and unlock always work.` })
    const what = describe(n, original)
    const fee = fees.length ? { asset: 'USDC' as const, amount: fees[0].amount, owed: null } : null
    const preview = {
      ...what,
      ...(userPays ? { summary: what.summary.replace(' Klyro pays the network fee.', ' You pay the network fee in USDC.') } : {}),
      names: { [n.relayerAddress]: 'Klyro fee' } as Record<string, string>,
      network: `starknet-${n.name}`,
      effects: effects(n, original),
      risks,
      feePaidBy: userPays ? ('you' as const) : ('Klyro' as const),
      fee,
      sponsored: { used, perDay },
    }
    if (risks.some((x) => x.level === 'block')) return { id: null, payload: null, preview, blocked: true }
    const calls = build(n, a.address, original, fees, route)
    const dry = await dryRun(n, a.address, deploy, calls)
    if (!dry.ok) {
      preview.risks.push({ level: 'block', code: 'simulation', title: 'The network would refuse this', explain: explainChainError(dry.error) })
      return { id: null, payload: null, preview, blocked: true, simulation: dry.error.slice(0, 300) }
    }
    const nonce = BigInt(state.nonce)
    const expiresAt = Math.floor(Date.now() / 1000) + PREP_TTL
    const payload = b64url(challengeBytes(signingHash(n.chainId, a.address, nonce, BigInt(expiresAt), calls)))
    const id = randomToken(16)
    const prep: Prep = { wallet: i.wallet, address: a.address, deploy: !!deploy, action: original, calls, nonce: nonce.toString(), expiresAt, payload, fee: fee && { asset: fee.asset, amount: fee.amount }, feeMode: settings ? 'settings' : userPays ? 'usdc' : 'sponsored', preview }
    await ctx.redis.set(`sn:prep:${id}`, JSON.stringify(prep), 'EX', PREP_TTL)
    // The calls and what they hash with, so the device can check the payload before signing (T-1).
    return { id, payload, validUntil: expiresAt, preview, blocked: false, account: a.address, calls, nonce: nonce.toString(), expiresAt }
  }

  async submit(ipHash: string, body: Reader) {
    const i = body(z.object({ id: z.string().max(64), publicKey: pubKey, assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    return this.submitPrepared(ipHash, i)
  }

  /** The 32-byte hash a prepared Starknet action signs, for a joint confirmation (null when expired). */
  async preparedPayload(id: string): Promise<{ payload: Uint8Array; wallet: string } | null> {
    const raw = await this.ctx.redis.get(`sn:prep:${id}`)
    if (!raw) return null
    const p = JSON.parse(raw) as Prep
    return { payload: decodeB64(p.payload), wallet: p.wallet }
  }

  /** Submits a prepared action; with `joint`, the assertion covers every account's hash (gateway/joint.ts). */
  async submitPrepared(ipHash: string, i: { id: string; publicKey: string; assertion: { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string } }, joint?: { hashes: Uint8Array[]; index: number }) {
    const ctx = this.ctx
    const n = net(ctx)
    await assertChainEnabled(ctx, 'starknet', n.name)
    const raw = await ctx.redis.getdel(`sn:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as Prep
    const key = uncompressed(decodeB64(i.publicKey))
    const sig = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    // The contract does not see the origin; check it here so a phishing site's signature is refused before it is sent.
    const own = decodeB64(prep.payload)
    if (joint && !(joint.hashes[joint.index] && Buffer.from(joint.hashes[joint.index]!).equals(Buffer.from(own)))) throw bad('This confirmation does not cover this request.', 'joint_mismatch')
    const v = verifyAssertion(sig, { publicKey: key, challenge: joint ? jointChallenge(joint.hashes) : own, origins: ctx.cfg.webauthnOrigins, rpId: matchRpId(sig.authenticatorData, ctx.cfg.rpIds), storedSignCount: 0, onchainShape: true })
    if (!v.ok) throw unauthorized(`The passkey signature was refused: ${v.reason}.`)
    const compact = normalizeSignature(sig.signature)
    if (!compact) throw bad('Bad signature encoding.')
    const p = point(key)
    const what = describe(n, prep.action)
    const detail = { action: prep.action, effects: effects(n, prep.action), counterparties: counterparties(prep.action), feeMode: prep.feeMode, feeUsdc: prep.fee?.amount ?? null }
    const a = await walletAccount(ctx, n, prep.wallet)
    // Someone (another tab) may have deployed it since the review: deploy only if still needed.
    const deploy = prep.deploy && !(await isDeployed(n, prep.address)) ? a : null
    let sent
    try {
      const signature = webauthnCalldata(p.x, p.y, sig.authenticatorData, sig.clientDataJSON, compact)
      sent = joint
        ? await executeJoint(n, prep.address, deploy, prep.calls, BigInt(prep.nonce), BigInt(prep.expiresAt), signature, joint.hashes.map(bytesToBig), joint.index)
        : await executeSigned(n, prep.address, deploy, prep.calls, BigInt(prep.nonce), BigInt(prep.expiresAt), signature)
    } catch (e) {
      const msg = (e as Error).message
      await event(ctx, { address: prep.address, wallet: prep.wallet, kind: what.kind, title: `${what.title} (refused)`, detail: { ...detail, error: explainChainError(msg) }, status: 'failed', ipHash })
      await settleApproval(ctx, i.id, { status: 'failed', error: explainChainError(msg) })
      throw new ApiError(422, 'refused', explainChainError(msg), { simulation: msg.slice(0, 300) })
    }
    if (prep.deploy) {
      await markDeployed(ctx, prep.address)
      if (deploy) await event(ctx, { address: prep.address, wallet: prep.wallet, kind: 'account', title: 'Account activated', detail: { feeMode: 'creation' }, txHash: sent.hash })
    }
    await ctx.db.query('update stellar_devices set last_used_at = now() where address = $1 and public_key = $2', [prep.wallet, Buffer.from(key)]).catch(() => {})
    await event(ctx, { address: prep.address, wallet: prep.wallet, kind: what.kind, title: what.kind === 'swap' ? what.title.replace(/^Swap (.+) for (.+)$/, 'Swap successful: $1 to $2') : what.title, detail: { ...detail, feeFri: sent.feeFri, block: sent.block }, txHash: sent.hash, ipHash })
    const result = { hash: sent.hash, ledger: sent.block ?? 0, feeStroops: '0', feeFri: sent.feeFri, explorer: explorerTx(n, sent.hash), network: `starknet-${n.name}`, receipt: null, outcome: null }
    await settleApproval(ctx, i.id, { status: 'approved', result })
    return result
  }

  /**
   * A transfer signed by a session key (Stark curve) instead of the passkey, within the session's
   * token, cap, expiry and recipient, which the contract enforces. Klyro pays the fee.
   */
  /**
   * What a session key (a wallet PIN, tap to pay) signs for one transfer: the account's session hash
   * for this recipient and amount, valid for 5 minutes. Not secret: it is public chain data.
   */
  async sessionHashFor(body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const i = body(z.object({ wallet, sessionKey: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/), to: starknetAddress, amount: z.string().regex(/^\d{1,30}(\.\d{1,18})?$/) }))
    const a = await walletAccount(ctx, n, i.wallet)
    const key = normalize(i.sessionKey)
    const sess = await readSession(n, a.address, key)
    if (!sess) throw unauthorized('That session key is not set up on this account.')
    const t = tokenOf(n, sess.token)
    const expiresAt = Math.floor(Date.now() / 1000) + 300
    const h = sessionHash(n.chainId, a.address, key, sess.nonce, sess.token, i.to, toUnits(i.amount, t.decimals), BigInt(expiresAt))
    return { hash: '0x' + h.toString(16), expiresAt, asset: t.symbol, left: fromUnits(sess.limit - sess.spent, t.decimals) }
  }

  async submitSession(ipHash: string, body: Reader) {
    const ctx = this.ctx
    const n = net(ctx)
    const i = body(z.object({ wallet, sessionKey: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/), to: starknetAddress, amount: z.string().regex(/^\d{1,30}(\.\d{1,18})?$/), expiresAt: z.number().int().positive(), r: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/), s: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/) }))
    await assertChainEnabled(ctx, 'starknet', n.name)
    const a = await walletAccount(ctx, n, i.wallet)
    const key = normalize(i.sessionKey)
    const sess = await readSession(n, a.address, key)
    if (!sess) throw unauthorized('That session key is not set up on this account.')
    if (sess.expiresAt * 1000 <= Date.now()) throw unauthorized('That session expired. Set it up again.')
    if (i.expiresAt * 1000 < Date.now()) throw bad('This signature expired.', 'expired')
    if (sess.recipient && sess.recipient !== i.to) throw bad('This session may only pay its one recipient.', 'session_recipient')
    const t = tokenOf(n, sess.token)
    const amount = toUnits(i.amount, t.decimals)
    if (sess.limit - sess.spent < amount) throw bad(`This is more than the session has left (${fromUnits(sess.limit - sess.spent, t.decimals)} ${t.symbol}).`, 'session_limit')
    const h = sessionHash(n.chainId, a.address, key, sess.nonce, sess.token, i.to, amount, BigInt(i.expiresAt))
    const ok = await import('starknet').then(({ ec }) => ec.starkCurve.verify(new ec.starkCurve.Signature(BigInt(i.r), BigInt(i.s)), '0x' + h.toString(16), key))
    if (!ok) throw unauthorized('The session signature did not verify.')
    const action: StarknetAction = { type: 'transfer', asset: t.symbol, to: i.to, amount: i.amount }
    const what = describe(n, action)
    const detail = { action, effects: effects(n, action), counterparties: [i.to], feeMode: 'sponsored', signer: 'session' }
    let sent
    try {
      sent = await executeSession(n, a.address, key, i.to, amount, BigInt(i.expiresAt), i.r, i.s)
    } catch (e) {
      const msg = (e as Error).message
      await event(ctx, { address: a.address, wallet: i.wallet, kind: 'transfer', title: `${what.title} (refused)`, detail: { ...detail, error: explainChainError(msg) }, status: 'failed', ipHash })
      throw new ApiError(422, 'refused', explainChainError(msg))
    }
    await event(ctx, { address: a.address, wallet: i.wallet, kind: 'transfer', title: `${what.title} (session)`, detail: { ...detail, feeFri: sent.feeFri }, txHash: sent.hash, ipHash })
    return { hash: sent.hash, ledger: sent.block ?? 0, feeStroops: '0', feeFri: sent.feeFri, explorer: explorerTx(n, sent.hash), network: `starknet-${n.name}` }
  }

  async timeline(walletParam: string, query: Reader) {
    const q = query(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), kind: z.string().max(20).optional() }))
    const { rows } = await this.ctx.db.query(
      `select id::text, kind, title, detail, tx_hash as tx, status, at from starknet_events where wallet = $1 ${q.kind ? 'and kind = $3' : ''} order by id desc limit $2`,
      q.kind ? [walletParam, q.limit, q.kind] : [walletParam, q.limit],
    )
    const n = starknetNet(this.ctx)
    return { items: rows.map((r) => ({ ...r, network: 'starknet', explorer: r.tx && n ? explorerTx(n, r.tx) : null })) }
  }

  /** A public receipt for a Starknet payment, the same shape as /v1/stellar/receipts. */
  async receipt(hashParam: string) {
    const ctx = this.ctx
    const n = net(ctx)
    if (!/^0x[0-9a-fA-F]{1,64}$/.test(hashParam)) throw bad('Bad transaction hash.')
    const h = normalize(hashParam)
    const { rows } = await ctx.db.query(`select wallet, kind, title, detail, status, at, tx_hash from starknet_events where (tx_hash = $1 or tx_hash = $2) and kind = 'transfer' order by id limit 1`, [h, hashParam.toLowerCase()])
    const e = rows[0]
    if (!e) throw notFound('No Klyro payment with that hash.')
    return { hash: e.tx_hash, network: n.name, from: e.wallet, title: e.title, payments: e.detail?.effects ?? [], status: e.status, at: e.at.toISOString(), feePaidBy: e.detail?.feeMode === 'usdc' ? 'you' : 'Klyro', appFee: null, explorer: explorerTx(n, e.tx_hash) }
  }

  /** Money in: token Transfer events to the account over recent blocks (cached for 30 s). */
  async incoming(walletParam: string) {
    const ctx = this.ctx
    const n = net(ctx)
    const a = await walletAccount(ctx, n, wallet.parse(walletParam))
    const cacheKey = `sn:in:${a.address}`
    const hit = await ctx.redis.get(cacheKey)
    if (hit) return JSON.parse(hit)
    const latest = await n.provider.getBlockNumber()
    const sel = snHash.getSelectorFromName('Transfer')
    const found: { asset: string; from: string; amount: string; block: number; tx: string }[] = []
    for (const t of Object.values(n.tokens)) {
      try {
        const r = await n.provider.getEvents({ address: t.contract, from_block: { block_number: Math.max(0, latest - 50_000) }, to_block: 'latest', keys: [[sel], [], [a.address]], chunk_size: 100 })
        for (const e of r.events) {
          const amount = BigInt(e.data[0] ?? 0) + (BigInt(e.data[1] ?? 0) << 128n)
          found.push({ asset: t.symbol, from: normalize(e.keys[1]), amount: fromUnits(amount, t.decimals), block: e.block_number ?? 0, tx: e.transaction_hash })
        }
      } catch (e) {
        ctx.log.warn({ err: (e as Error).message, token: t.symbol }, 'starknet incoming failed')
      }
    }
    found.sort((x, y) => y.block - x.block)
    const top = found.slice(0, 30)
    const times = new Map<number, string>()
    await Promise.all(
      [...new Set(top.map((x) => x.block))].map(async (b) => {
        const blk = await n.provider.getBlock(b).catch(() => null)
        if (blk) times.set(b, new Date(Number(blk.timestamp) * 1000).toISOString())
      }),
    )
    const out = { items: top.map((x) => ({ asset: x.asset, from: x.from, amount: x.amount, at: times.get(x.block) ?? null, tx: x.tx, network: 'starknet', explorer: explorerTx(n, x.tx) })) }
    await ctx.redis.set(cacheKey, JSON.stringify(out), 'EX', 30)
    return out
  }
}
