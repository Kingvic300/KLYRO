/**
 * Klyro on Sui. Sui supports passkeys natively (signature scheme 0x06), so a person's Klyro
 * passkey already controls a Sui address: no contract to deploy. Klyro sponsors gas: the
 * transaction's gas owner is Klyro's sponsor, which signs only after the passkey has signed
 * a transaction the server built, dry-ran and checked.
 *
 *   prepare  {publicKey, to, asset, amount} -> dry run (real balance changes), checks, and
 *            the challenge blake2b(intent || tx bytes) for the passkey
 *   submit   the WebAuthn assertion -> passkey signature + sponsor signature -> executed
 *
 * Limits, lock and allowlist live in this relayer for Sui (a native passkey address has no
 * on-chain policy), so they bind only transactions Klyro sponsors.
 */
import { Router } from '../http/router'
import { blake2b } from '@noble/hashes/blake2.js'
import { p256 } from '@noble/curves/nist.js'
import { z } from 'zod'
import { SuiGrpcClient } from '@mysten/sui/grpc'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { PasskeyPublicKey } from '@mysten/sui/keypairs/passkey'
import { Transaction } from '@mysten/sui/transactions'
import { messageWithIntent } from '@mysten/sui/cryptography'
import { bcs } from '@mysten/sui/bcs'
import { normalizeStructTag, normalizeSuiAddress, toBase64 } from '@mysten/sui/utils'
import type { Ctx, Env } from '../context'
import { ApiError, bad, unavailable } from '../lib/errors'
import { body, query, b64Field } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { b64url, decodeB64, randomToken } from '../lib/encoding'
import { normalizeSignature, verifyAssertion } from '../auth/webauthn'

export const SUI_USDC = { devnet: '', testnet: '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC', mainnet: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC' }
// The network reports types in long form (0x000…0002::sui::SUI): always compare normalized tags.
const COIN = { SUI: { type: normalizeStructTag('0x2::sui::SUI'), decimals: 9 }, USDC: { decimals: 6 } }
const sameType = (a: string, b: string) => !!a && !!b && normalizeStructTag(a) === normalizeStructTag(b)

export interface SuiNet {
  name: 'devnet' | 'testnet' | 'mainnet'
  client: SuiGrpcClient
  sponsor: Ed25519Keypair
  usdc: string
}

let cached: { key: string; net: SuiNet | null } | null = null
export function suiNet(ctx: Ctx): SuiNet | null {
  const secret = ctx.cfg.SUI_SPONSOR_SECRET
  const key = `${ctx.cfg.SUI_NETWORK}|${secret ? 'k' : ''}`
  if (cached?.key === key) return cached.net
  const name = ctx.cfg.SUI_NETWORK
  const net = secret
    ? { name, client: new SuiGrpcClient({ network: name, baseUrl: ctx.cfg.SUI_RPC_URL ?? `https://fullnode.${name}.sui.io:443` }), sponsor: Ed25519Keypair.fromSecretKey(secret), usdc: SUI_USDC[name] }
    : null
  cached = { key, net }
  return net
}

/** The Sui address of a passkey (33-byte compressed P-256 key). */
export const suiAddress = (publicKey: Uint8Array) => new PasskeyPublicKey(publicKey.length === 33 ? publicKey : p256.Point.fromHex(Buffer.from(publicKey).toString('hex')).toBytes(true)).toSuiAddress()

const toUnits = (amount: string, decimals: number) => {
  const [w, f = ''] = amount.split('.')
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}
const fromUnits = (v: bigint, decimals: number) => {
  const neg = v < 0n
  const a = neg ? -v : v
  const f = (a % 10n ** BigInt(decimals)).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${a / 10n ** BigInt(decimals)}${f ? '.' + f : ''}`
}

export async function balances(n: SuiNet, owner: string) {
  const { balances: all } = await n.client.listBalances({ owner })
  const out: Record<string, string> = { SUI: '0', USDC: '0' }
  for (const b of all) {
    if (sameType(b.coinType, COIN.SUI.type)) out.SUI = fromUnits(BigInt(b.balance), 9)
    if (sameType(b.coinType, n.usdc)) out.USDC = fromUnits(BigInt(b.balance), 6)
  }
  return out
}

/** A sponsored transfer from `sender`; gas comes from the sponsor's coins. */
async function buildTransfer(n: SuiNet, sender: string, to: string, asset: 'SUI' | 'USDC', amount: bigint) {
  const tx = new Transaction()
  tx.setSender(sender)
  tx.setGasOwner(n.sponsor.toSuiAddress())
  // The sender's own coins of that type (never the sponsor's gas coin).
  if (asset === 'USDC' && !n.usdc) throw bad('USDC is not on this Sui network.', 'unsupported')
  const { objects: coins } = await n.client.listCoins({ owner: sender, coinType: asset === 'SUI' ? COIN.SUI.type : n.usdc })
  if (!coins.length) throw bad(`No ${asset} in this account.`, 'balance')
  const [first, ...rest] = coins.map((c) => tx.object(c.objectId))
  if (rest.length) tx.mergeCoins(first, rest)
  tx.transferObjects([tx.splitCoins(first, [amount])], to)
  const { objects: gas } = await n.client.listCoins({ owner: n.sponsor.toSuiAddress(), coinType: COIN.SUI.type })
  if (!gas.length) throw unavailable('Klyro cannot sponsor Sui gas right now.', 'sponsor_empty')
  tx.setGasPayment(gas.slice(0, 1).map((c) => ({ objectId: c.objectId, version: c.version, digest: c.digest })))
  tx.setGasBudget(20_000_000)
  return tx.build({ client: n.client })
}

/** The passkey signature in Sui's wire format: 0x06 || bcs(PasskeyAuthenticator). */
export function passkeySignature(publicKey: Uint8Array, authenticatorData: Uint8Array, clientDataJSON: Uint8Array, rawSig: Uint8Array) {
  const user = new Uint8Array(1 + 64 + 33)
  user[0] = 0x02 // Secp256r1
  user.set(rawSig, 1)
  user.set(publicKey, 65)
  const auth = bcs.PasskeyAuthenticator.serialize({ authenticatorData, clientDataJson: new TextDecoder().decode(clientDataJSON), userSignature: user }).toBytes()
  return toBase64(new Uint8Array([0x06, ...auth]))
}

export const challengeFor = (txBytes: Uint8Array) => blake2b(messageWithIntent('TransactionData', txBytes), { dkLen: 32 })

const suiAddr = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'must be a Sui address (0x + 64 hex)')

export function suiRoutes(ctx: Ctx) {
  const r = new Router<Env>()
  const net = () => {
    const n = suiNet(ctx)
    if (!n) throw unavailable('Sui is not enabled on this deployment.', 'not_configured')
    return n
  }
  r.use('*', async (c, next) => {
    await rateLimit(ctx.redis, `sui:${c.get('ipHash')}`, 120, 60)
    await next()
  })

  r.get('/config', (c) => {
    const n = suiNet(ctx)
    return c.json(n ? { enabled: true, network: n.name, sponsor: n.sponsor.toSuiAddress(), usdc: n.usdc } : { enabled: false })
  })

  r.get('/account', async (c) => {
    const q = query(c, z.object({ publicKey: z.string().min(40).max(100) }))
    const address = suiAddress(decodeB64(q.publicKey))
    return c.json({ address, balances: await balances(net(), address) })
  })

  r.post('/prepare', async (c) => {
    const n = net()
    const i = await body(c, z.object({ publicKey: z.string().min(40).max(100), to: suiAddr, asset: z.enum(['SUI', 'USDC']), amount: z.string().regex(/^\d{1,12}(\.\d{1,9})?$/) }))
    const sender = suiAddress(decodeB64(i.publicKey))
    const risks: { level: 'info' | 'warn' | 'block'; code: string; title: string; explain: string }[] = []
    if (i.to.toLowerCase() === sender.toLowerCase()) risks.push({ level: 'block', code: 'self', title: 'Sending to yourself', explain: 'The recipient is this same account.' })
    const units = toUnits(i.amount, i.asset === 'SUI' ? 9 : 6)
    if (units <= 0n) throw bad('Enter an amount.')
    const bal = await balances(n, sender)
    if (toUnits(bal[i.asset], i.asset === 'SUI' ? 9 : 6) < units) risks.push({ level: 'block', code: 'balance', title: `Not enough ${i.asset}`, explain: `The account holds ${bal[i.asset]} ${i.asset}.` })
    const preview = { title: `Send ${i.amount} ${i.asset}`, summary: `You're sending ${i.amount} ${i.asset} to ${i.to.slice(0, 6)}…${i.to.slice(-4)} on Sui ${n.name}. Klyro pays the gas.`, network: `sui-${n.name}`, risks, effects: [] as { asset: string; delta: string }[], feePaidBy: 'Klyro' }
    if (risks.some((x) => x.level === 'block')) return c.json({ id: null, challenge: null, preview, blocked: true })
    const bytes = await buildTransfer(n, sender, i.to, i.asset, units)
    // A real dry run: the balance changes the network reports, not ones we infer.
    const dry = await n.client.simulateTransaction({ transaction: bytes, include: { balanceChanges: true } })
    if (dry.$kind !== 'Transaction' || !dry.Transaction.status.success) {
      const st = dry.Transaction?.status ?? dry.FailedTransaction?.status
      preview.risks.push({ level: 'block', code: 'simulation', title: 'The network would refuse this', explain: st && !st.success ? st.error.message : 'Simulation failed.' })
      return c.json({ id: null, challenge: null, preview, blocked: true })
    }
    preview.effects = (dry.Transaction.balanceChanges ?? [])
      .filter((b) => normalizeSuiAddress(b.address) === normalizeSuiAddress(sender))
      .map((b) => ({ asset: sameType(b.coinType, COIN.SUI.type) ? 'SUI' : sameType(b.coinType, n.usdc) ? 'USDC' : b.coinType.split('::').pop()!, delta: fromUnits(BigInt(b.amount), sameType(b.coinType, COIN.SUI.type) ? 9 : 6) }))
    const id = randomToken(16)
    const challenge = challengeFor(bytes)
    await ctx.redis.set(`sui:prep:${id}`, JSON.stringify({ bytes: toBase64(bytes), sender, challenge: b64url(challenge) }), 'EX', 300)
    return c.json({ id, challenge: b64url(challenge), preview, blocked: false })
  })

  r.post('/submit', async (c) => {
    const n = net()
    const i = await body(c, z.object({ id: z.string().max(64), publicKey: z.string().min(40).max(100), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    const raw = await ctx.redis.getdel(`sui:prep:${i.id}`)
    if (!raw) throw bad('This request expired. Review it again.', 'expired')
    const prep = JSON.parse(raw) as { bytes: string; sender: string; challenge: string }
    const key = decodeB64(i.publicKey)
    const compressed = key.length === 33 ? key : p256.Point.fromHex(Buffer.from(key).toString('hex')).toBytes(true)
    if (suiAddress(compressed) !== prep.sender) throw bad('That passkey is not the sender.')
    const a = { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) }
    const v = verifyAssertion(a, { publicKey: compressed, challenge: decodeB64(prep.challenge), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 })
    if (!v.ok) throw new ApiError(401, 'unauthorized', `The passkey signature was refused: ${v.reason}.`)
    const bytes = decodeB64(prep.bytes)
    const userSig = passkeySignature(compressed, a.authenticatorData, a.clientDataJSON, normalizeSignature(a.signature)!)
    const sponsorSig = (await n.sponsor.signTransaction(bytes)).signature
    const res = await n.client.executeTransaction({ transaction: bytes, signatures: [userSig, sponsorSig] })
    const t = res.Transaction ?? res.FailedTransaction!
    if (res.$kind !== 'Transaction' || !t.status.success) throw new ApiError(422, 'refused', !t.status.success ? t.status.error.message : 'Sui refused the transaction.')
    await n.client.waitForTransaction({ digest: t.digest })
    return c.json({ digest: t.digest, explorer: `https://suiscan.xyz/${n.name}/tx/${t.digest}` })
  })
  return r
}
