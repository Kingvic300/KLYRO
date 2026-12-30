/** Solana mainnet for the wallet's own Solana address: balances, what a send needs, checking a signed one, and passing it on. */
import { base58 } from '@scure/base'
import { PublicKey, Transaction } from '@solana/web3.js'
import type { Ctx } from '../configuration/context'
import { unavailable } from '../exception/errors'

export const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const SOL_USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const SYSTEM = '11111111111111111111111111111111'
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
/** All a payment from the app uses. Anything else is not one. */
const PROGRAMS = new Set([SYSTEM, TOKEN, ATA, 'ComputeBudget111111111111111111111111111111'])

/** An address a key can have. A token account or a program's address is refused: money sent there would be lost. */
export function validSolAddress(a: string): boolean {
  try {
    const k = new PublicKey(a)
    return k.toBase58() === a && a !== SYSTEM && PublicKey.isOnCurve(k.toBytes())
  } catch {
    return false
  }
}
export function solOff(ctx: Ctx): string | null {
  if (!ctx.cfg.SOL_WALLETS_ENABLED) return 'Solana wallets are not switched on yet.'
  if (ctx.cfg.STELLAR_NETWORK !== 'mainnet') return 'Solana wallets run on mainnet only.'
  // The Solana key comes from the Bitcoin one, and so does its recovery.
  if (!ctx.cfg.BTC_WALLETS_ENABLED) return 'Solana wallets need Bitcoin wallets switched on.'
  return null
}
/** Where `owner` keeps a token. */
export const tokenAccountOf = (owner: string, mint: string) => PublicKey.findProgramAddressSync([new PublicKey(owner).toBytes(), new PublicKey(TOKEN).toBytes(), new PublicKey(mint).toBytes()], new PublicKey(ATA))[0].toBase58()

/** Solana's own answer that it will not take the transaction. Anything else leaves it unknown. */
export class SolRefused extends Error {}

async function rpc<T>(ctx: Ctx, method: string, params: unknown[]): Promise<T> {
  const r = await ctx.fetch(ctx.cfg.SOLANA_WALLET_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12_000) }).catch(() => null)
  const j = (await r?.json().catch(() => null)) as { result?: T; error?: { code: number; message: string } } | null
  // -32002: the trial run failed. -32003: a bad signature. -32602 and -32600: not a transaction.
  if (j?.error && [-32002, -32003, -32602, -32600].includes(j.error.code)) throw new SolRefused(j.error.message)
  if (!r?.ok || j?.result === undefined) throw unavailable('Solana did not answer. Try again in a moment.', 'solana_unavailable')
  return j.result
}

interface Account { lamports: number; owner: string; data: { parsed?: { info?: { mint?: string; owner?: string; tokenAmount?: { amount: string } } } } | unknown[] }
const accounts = (ctx: Ctx, keys: string[]) => rpc<{ value: (Account | null)[] }>(ctx, 'getMultipleAccounts', [keys, { encoding: 'jsonParsed', commitment: 'confirmed' }]).then((r) => r.value)
const tokenIn = (a: Account | null | undefined, mint: string) => (a && !Array.isArray(a.data) && a.data.parsed?.info?.mint === mint ? (a.data.parsed.info.tokenAmount?.amount ?? '0') : '0')

const tokensOf = (owner: string) => [tokenAccountOf(owner, SOL_USDC), tokenAccountOf(owner, SOL_USDT)]

/** Lamports, USDC and USDT units, as text. */
export async function solBalance(ctx: Ctx, address: string) {
  const [main, usdc, usdt] = await accounts(ctx, [address, ...tokensOf(address)])
  return { lamports: String(main?.lamports ?? 0), usdc: tokenIn(usdc, SOL_USDC), usdt: tokenIn(usdt, SOL_USDT) }
}

export async function solSendInfo(ctx: Ctx, address: string, to: string | null) {
  const [found, latest, account, token] = await Promise.all([
    accounts(ctx, [address, ...tokensOf(address), ...(to ? [to, ...tokensOf(to)] : [])]),
    rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(ctx, 'getLatestBlockhash', [{ commitment: 'confirmed' }]),
    rpc<number>(ctx, 'getMinimumBalanceForRentExemption', [0]),
    rpc<number>(ctx, 'getMinimumBalanceForRentExemption', [165]),
  ])
  const [main, usdc, usdt, theirs, theirUsdc, theirUsdt] = found
  return {
    address,
    lamports: String(main?.lamports ?? 0),
    usdc: tokenIn(usdc, SOL_USDC),
    usdt: tokenIn(usdt, SOL_USDT),
    ...latest.value,
    rent: { account, token },
    to: to ? { address: to, exists: !!theirs, plain: !theirs || theirs.owner === SYSTEM, usdcAccount: !!theirUsdc, usdtAccount: !!theirUsdt } : null,
  }
}

/** The transaction's id when it is a payment signed by `owner` alone, paying its own fee; null when it is anything else. */
export function solPaymentId(tx: string, owner: string): string | null {
  try {
    const t = Transaction.from(Buffer.from(tx, 'base64'))
    if (t.signatures.length !== 1 || t.feePayer?.toBase58() !== owner || !t.verifySignatures()) return null
    if (!t.instructions.every((i) => PROGRAMS.has(i.programId.toBase58()))) return null
    return t.signature ? base58.encode(t.signature) : null
  } catch {
    return null
  }
}
/** Passes signed bytes on. Safe to repeat: one transaction can only happen once. */
export const solBroadcast = (ctx: Ctx, tx: string) => rpc<string>(ctx, 'sendTransaction', [tx, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 3 }])

interface Seen {
  meta: { err: unknown; preBalances: number[]; postBalances: number[]; preTokenBalances?: Held[]; postTokenBalances?: Held[] } | null
  transaction: { message: { accountKeys: { pubkey: string }[] } }
}
interface Held { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string } }

/** Did this transaction leave `recipient` with more SOL, or with more of `mint`? Throws while Solana does not show it, so it is asked again. */
export async function solArrived(ctx: Ctx, id: string, recipient: string, mint: string | null): Promise<boolean> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(id)) return false
  const t = await rpc<Seen | null>(ctx, 'getTransaction', [id, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }])
  if (!t?.meta) throw unavailable('Solana does not show that transaction yet.', 'solana_unavailable')
  if (t.meta.err) return false
  const keys = t.transaction.message.accountKeys.map((k) => k.pubkey)
  if (!mint) {
    const i = keys.indexOf(recipient)
    return i >= 0 && t.meta.postBalances[i]! > t.meta.preBalances[i]!
  }
  // The recipient is a wallet; an app on Connect may have given its token account instead.
  const held = (all: Held[] = []) => all.filter((b) => b.mint === mint && (b.owner === recipient || keys[b.accountIndex] === recipient)).reduce((n, b) => n + BigInt(b.uiTokenAmount.amount), 0n)
  return held(t.meta.postTokenBalances) > held(t.meta.preTokenBalances)
}

/** Past `lastValid`, a transaction the network has not seen can never go through. */
export async function solStatus(ctx: Ctx, id: string, lastValid: number): Promise<'pending' | 'done' | 'failed' | 'expired'> {
  const look = () => rpc<{ value: ({ err: unknown; confirmationStatus: string | null } | null)[] }>(ctx, 'getSignatureStatuses', [[id], { searchTransactionHistory: true }]).then((r) => r.value[0])
  const read = (s: Awaited<ReturnType<typeof look>>) => (!s ? null : s.err ? ('failed' as const) : s.confirmationStatus && s.confirmationStatus !== 'processed' ? ('done' as const) : ('pending' as const))
  const first = read(await look())
  if (first) return first
  // Finalized height, so a node that is ahead cannot call it early; then one more look, in case it landed in between.
  if ((await rpc<number>(ctx, 'getBlockHeight', [{ commitment: 'finalized' }])) <= lastValid) return 'pending'
  return read(await look()) ?? 'expired'
}
