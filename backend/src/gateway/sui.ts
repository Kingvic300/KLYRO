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
import { blake2b } from '@noble/hashes/blake2.js'
import { p256 } from '@noble/curves/nist.js'
import { z } from 'zod'
import { SuiGrpcClient } from '@mysten/sui/grpc'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { PasskeyPublicKey } from '@mysten/sui/keypairs/passkey'
import { Transaction, coinWithBalance } from '@mysten/sui/transactions'
import { messageWithIntent } from '@mysten/sui/cryptography'
import { bcs } from '@mysten/sui/bcs'
import { normalizeStructTag, toBase64 } from '@mysten/sui/utils'
import type { Ctx } from '../configuration/context'
import { bad, unavailable } from '../exception/errors'

export const SUI_USDC = { devnet: '', testnet: '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC', mainnet: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC' }
// The network reports types in long form (0x000…0002::sui::SUI): always compare normalized tags.
export const COIN = { SUI: { type: normalizeStructTag('0x2::sui::SUI'), decimals: 9 }, USDC: { decimals: 6 } }
export const sameType = (a: string, b: string) => !!a && !!b && normalizeStructTag(a) === normalizeStructTag(b)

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

export const toUnits = (amount: string, decimals: number) => {
  const [w, f = ''] = amount.split('.')
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}
export const fromUnits = (v: bigint, decimals: number) => {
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

/**
 * A sponsored transfer from `sender`. Sui now keeps funds either as coin objects or as a plain
 * balance on the address; the SDK's coinWithBalance takes the amount from either (coins first, then
 * `coin::redeem_funds`, any rest back to the sender with `coin::send_funds`). Gas is the sponsor's,
 * from its coins or its address balance: the SDK picks.
 */
/**
 * `stableGas`: Klyro pays from its sponsor's address balance, with no gas coin, so the bytes stay valid
 * while several guardians sign them one by one (a gas coin changes with every other sponsored send).
 */
export async function buildTransfer(n: SuiNet, sender: string, to: string, asset: 'SUI' | 'USDC', amount: bigint, opts: { stableGas?: boolean; fee?: { to: string; amount: bigint } } = {}) {
  if (asset === 'USDC' && !n.usdc) throw bad('USDC is not on this Sui network.', 'unsupported')
  const type = asset === 'SUI' ? COIN.SUI.type : n.usdc
  const { balance } = await n.client.getBalance({ owner: sender, coinType: type })
  const fee = opts.fee && opts.fee.amount > 0n ? opts.fee : undefined
  const total = amount + (fee?.amount ?? 0n)
  if (BigInt(balance.balance) < total) throw bad(BigInt(balance.balance) === 0n ? `No ${asset} in this account.` : `Not enough ${asset} in this account.`, 'balance')
  const sponsor = await n.client.getBalance({ owner: n.sponsor.toSuiAddress(), coinType: COIN.SUI.type })
  // Klyro pays the gas; when its sponsor is empty, the sender's own SUI may, capped at SELF_GAS_BUDGET.
  const selfGas = BigInt(sponsor.balance.balance) < GAS_BUDGET
  if (opts.stableGas) {
    if (selfGas) throw unavailable('Klyro cannot pay Sui gas right now. Try again later.', 'sponsor_empty')
    await sponsorAddressBalance(n, BigInt(sponsor.balance.addressBalance ?? '0'))
  } else if (selfGas) {
    const sui = asset === 'SUI' ? BigInt(balance.balance) : BigInt((await n.client.getBalance({ owner: sender, coinType: COIN.SUI.type })).balance.balance)
    if (sui < (asset === 'SUI' ? total : 0n) + SELF_GAS_BUDGET) throw unavailable('Klyro cannot pay Sui gas right now, and this account has too little SUI to pay its own (0.01 SUI).', 'sponsor_empty')
  }
  const tx = new Transaction()
  tx.setSender(sender)
  tx.setGasOwner(selfGas ? sender : n.sponsor.toSuiAddress())
  tx.setGasBudget(selfGas ? SELF_GAS_BUDGET : GAS_BUDGET)
  if (opts.stableGas) tx.setGasPayment([])
  // useGasCoin: false, so the sender's SUI never comes from (or becomes) the sponsor's gas coin.
  const coin = tx.add(coinWithBalance({ type, balance: total, useGasCoin: false }))
  if (fee) {
    // Klyro's fee, in the same asset: split off the one coin, sent after the fee split (verify-sui checks this shape).
    const [paid] = tx.splitCoins(coin, [fee.amount])
    tx.transferObjects([coin], to)
    tx.transferObjects([paid], fee.to)
  } else tx.transferObjects([coin], to)
  return tx.build({ client: n.client })
}

const GAS_BUDGET = 20_000_000n
/** Kept in the sponsor's address balance for stable-gas transfers; topped up from its coins. */
const ADDRESS_GAS = 50_000_000n

async function sponsorAddressBalance(n: SuiNet, have: bigint) {
  if (have >= 2n * GAS_BUDGET) return
  const t = new Transaction()
  t.setSender(n.sponsor.toSuiAddress())
  const [c] = t.splitCoins(t.gas, [ADDRESS_GAS])
  t.moveCall({ target: '0x2::coin::send_funds', typeArguments: ['0x2::sui::SUI'], arguments: [c, t.pure.address(n.sponsor.toSuiAddress())] })
  const r = await n.client.signAndExecuteTransaction({ transaction: t, signer: n.sponsor })
  const done = r.Transaction ?? r.FailedTransaction!
  if (!done.status.success) throw unavailable('Klyro cannot pay Sui gas right now. Try again later.', 'sponsor_empty')
  await n.client.waitForTransaction({ digest: done.digest })
}
/** The most a sender's own SUI pays in gas (the device check allows no more: MAX_SELF_GAS). */
const SELF_GAS_BUDGET = 10_000_000n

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

export const suiAddr = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'must be a Sui address (0x + 64 hex)')

