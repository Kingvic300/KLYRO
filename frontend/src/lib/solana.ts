/** The original Solana account in the browser: addresses, RPC reads and action messages. */
import { ed25519 } from '@noble/curves/ed25519.js'
import { concat, enc, fromB58, sha256, toB58 } from './bytes'

export const CLUSTER = 'devnet'
export const RPC_URL: string = import.meta.env.VITE_SOLANA_RPC ?? 'https://api.devnet.solana.com'

/** Program ID the Anchor program will be deployed under. Override with VITE_KLYRO_PROGRAM_ID. */
export const KLYRO_PROGRAM_ID: string =
  import.meta.env.VITE_KLYRO_PROGRAM_ID ?? 'FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b'

export const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111'
export const SECP256R1_PROGRAM_ID = 'Secp256r1SigVerify1111111111111111111111111'
export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const SYSVAR_INSTRUCTIONS_ID = 'Sysvar1nstructions1111111111111111111111111'
export const LAMPORTS_PER_SOL = 1_000_000_000

function onCurve(bytes: Uint8Array) {
  try {
    ed25519.Point.fromBytes(bytes)
    return true
  } catch {
    return false
  }
}

/** Same algorithm as Pubkey::find_program_address. */
export function findProgramAddress(seeds: Uint8Array[], programId: string): [string, number] {
  const pid = fromB58(programId)
  const marker = enc.encode('ProgramDerivedAddress')
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(concat(...seeds, Uint8Array.of(bump), pid, marker))
    if (!onCurve(h)) return [toB58(h), bump]
  }
  throw new Error('No viable bump seed')
}

/** Smart account PDA: seeds = ["smart_account", sha256(compressed P-256 key)]. */
export function deriveSmartAccount(compressedPasskey: Uint8Array) {
  return findProgramAddress([enc.encode('smart_account'), sha256(compressedPasskey)], KLYRO_PROGRAM_ID)
}

export function deriveVault(smartAccount: string) {
  return findProgramAddress([enc.encode('vault'), fromB58(smartAccount)], KLYRO_PROGRAM_ID)
}

let rpcId = 0
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  if (!res.ok) throw new Error(`RPC ${res.status}`)
  const body = await res.json()
  if (body.error) throw new Error(body.error.message ?? 'RPC error')
  return body.result as T
}

export async function getBalance(address: string): Promise<number> {
  const r = await rpc<{ value: number }>('getBalance', [address, { commitment: 'confirmed' }])
  return r.value
}

export async function requestAirdrop(address: string, lamports = LAMPORTS_PER_SOL): Promise<string> {
  return rpc<string>('requestAirdrop', [address, lamports, { commitment: 'confirmed' }])
}

export async function getSlot(): Promise<number> {
  return rpc<number>('getSlot', [{ commitment: 'confirmed' }])
}

export interface SigInfo {
  signature: string
  slot: number
  blockTime: number | null
  err: unknown
}
export async function getSignatures(address: string, limit = 8): Promise<SigInfo[]> {
  return rpc<SigInfo[]>('getSignaturesForAddress', [address, { limit }])
}

export async function getRecentFee(): Promise<number> {
  const r = await rpc<{ prioritizationFee: number }[]>('getRecentPrioritizationFees', [])
  if (!r.length) return 0
  const fees = r.map((x) => x.prioritizationFee).sort((a, b) => a - b)
  return fees[Math.floor(fees.length / 2)]
}

export const explorer = (kind: 'address' | 'tx', id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=${CLUSTER}`

export const sol = (lamports: number) => lamports / LAMPORTS_PER_SOL
export const fmtSol = (lamports: number, d = 4) =>
  sol(lamports).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: Math.min(2, d) })

export interface SessionKeypair {
  publicKey: string
  /** Base58 of secret(32) || public(32), the format Solana wallets and the CLI import. */
  secretKey: string
}
export function newSessionKey(): SessionKeypair {
  const secret = ed25519.utils.randomSecretKey()
  const pub = ed25519.getPublicKey(secret)
  const kp = new Uint8Array(64)
  kp.set(secret, 0)
  kp.set(pub, 32)
  const out = { publicKey: toB58(pub), secretKey: toB58(kp) }
  secret.fill(0)
  kp.fill(0)
  return out
}

/* ---------------------------------------------------------------- tokens */

export interface TokenBalance {
  mint: string
  amount: number
  decimals: number
  account: string
}

/** Known devnet mints. Anything else shows its mint address. */
export const DEVNET_TOKENS: Record<string, { symbol: string; name: string }> = {
  '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU': { symbol: 'USDC', name: 'USD Coin (devnet)' },
  Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr: { symbol: 'USDT', name: 'Tether (devnet)' },
}

export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'

export async function getTokenBalances(owner: string): Promise<TokenBalance[]> {
  type Parsed = { pubkey: string; account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number; decimals: number } } } } } }
  const [classic, t22] = await Promise.all(
    [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].map((programId) => rpc<{ value: Parsed[] }>('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }])),
  )
  return [...classic.value, ...t22.value].map((v) => ({
    mint: v.account.data.parsed.info.mint,
    amount: v.account.data.parsed.info.tokenAmount.uiAmount ?? 0,
    decimals: v.account.data.parsed.info.tokenAmount.decimals,
    account: v.pubkey,
  }))
}

/* ---------------------------------------------------------------- staking */

export interface Validator {
  votePubkey: string
  nodePubkey: string
  activatedStake: number
  commission: number
  lastVote: number
}
export async function getValidators(): Promise<Validator[]> {
  const r = await rpc<{ current: Validator[] }>('getVoteAccounts', [{ commitment: 'confirmed' }])
  return r.current.sort((a, b) => b.activatedStake - a.activatedStake)
}
export async function getEpochInfo() {
  return rpc<{ epoch: number; slotIndex: number; slotsInEpoch: number }>('getEpochInfo', [])
}

/* ---------------------------------------------------------------- mainnet-only reads */

/** Mainnet mints for swap quotes. Jupiter has no devnet liquidity. */
export const SWAP_TOKENS = [
  { symbol: 'SOL', mint: 'So11111111111111111111111111111111111111112', decimals: 9 },
  { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 },
  { symbol: 'USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6 },
  { symbol: 'JUP', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', decimals: 6 },
  { symbol: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5 },
] as const

export interface SwapQuote {
  inAmount: string
  outAmount: string
  priceImpactPct: string
  slippageBps: number
  routePlan: { swapInfo: { label: string } }[]
}
export async function getSwapQuote(inputMint: string, outputMint: string, amount: bigint, slippageBps = 50): Promise<SwapQuote> {
  const u = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}`
  const res = await fetch(u)
  const body = await res.json()
  if (!res.ok || body.error) throw new Error(body.error ?? `Quote failed (${res.status})`)
  return body
}

const MAINNET_RPC = 'https://api.mainnet-beta.solana.com'
const NAME_SERVICE_ID = 'namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX'
const SOL_TLD = '58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx'

/**
 * Resolves a .sol name by reading its Name Service account on mainnet.
 * Account = PDA(sha256("SPL Name Service" + name), class = 0, parent = .sol root);
 * bytes 32..64 of the account hold the owner.
 */
export async function resolveSolName(name: string): Promise<string | null> {
  // Prefer the Klyro server's cached resolver (works when the public mainnet RPC rate-limits browsers).
  try {
    const { client, resolveName } = await import('./backend')
    if (client?.session) return (await resolveName(name)).owner
  } catch {
    /* fall back to a direct read */
  }
  const n = name.trim().toLowerCase().replace(/\.sol$/, '')
  if (!/^[a-z0-9-_]{1,63}$/.test(n)) return null
  const [account] = findProgramAddress([sha256(enc.encode('SPL Name Service' + n)), new Uint8Array(32), fromB58(SOL_TLD)], NAME_SERVICE_ID)
  const res = await fetch(MAINNET_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [account, { encoding: 'base64' }] }),
  })
  if (!res.ok) throw new Error(`RPC ${res.status}`)
  const data: string | undefined = (await res.json())?.result?.value?.data?.[0]
  if (!data) return null
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
  return toB58(bytes.slice(32, 64))
}

/* ---------------------------------------------------------------- USDC */

/** USDC mint the wallet is denominated in. Circle's devnet USDC by default; the server's /v1/protocol overrides it. */
export let USDC_MINT: string = import.meta.env.VITE_USDC_MINT ?? '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
export const setUsdcMint = (m: string) => {
  USDC_MINT = m
}
export const USDC_DECIMALS = 6
export const ATA_PROGRAM_ID = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'

/** Associated token account for owner + mint (works for off-curve owners like the vault PDA). */
export function associatedTokenAddress(owner: string, mint: string) {
  return findProgramAddress([fromB58(owner), fromB58(TOKEN_PROGRAM_ID), fromB58(mint)], ATA_PROGRAM_ID)[0]
}

export async function getUsdcBalance(owner: string): Promise<number> {
  // Learn the server's USDC mint first, so the first read is not against the wrong mint.
  if (import.meta.env.VITE_KLYRO_API) await import('./backend').then((b) => b.getProtocol()).catch(() => {})
  const all = await getTokenBalances(owner)
  return all.filter((t) => t.mint === USDC_MINT).reduce((n, t) => n + t.amount, 0)
}

let priceCache: { at: number; value: number } | null = null
/** SOL price: the Klyro server's cached Jupiter price when available (same number for every client), else Jupiter directly. */
export async function getSolPrice(): Promise<number> {
  if (priceCache && Date.now() - priceCache.at < 60_000) return priceCache.value
  const api = import.meta.env.VITE_KLYRO_API
  if (api) {
    try {
      const r = await fetch(api.replace(/\/$/, '') + '/v1/price/sol', { signal: AbortSignal.timeout(8000) })
      const b = await r.json()
      if (r.ok && b.price > 0) {
        priceCache = { at: Date.now(), value: b.price }
        return b.price
      }
    } catch {
      /* fall back to Jupiter */
    }
  }
  const res = await fetch('https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112')
  const body = await res.json()
  const v = Number(body?.So11111111111111111111111111111111111111112?.usdPrice)
  if (!(v > 0)) throw new Error('No SOL price')
  priceCache = { at: Date.now(), value: v }
  return v
}

export const fmtUsd = (n: number, d = 2) => n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })
