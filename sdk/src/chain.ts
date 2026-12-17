/** Solana constants and reads for the Solana client: addresses, program-derived accounts, RPC and prices. */
import { ed25519 } from '@noble/curves/ed25519.js'
import { concat, enc, fromB58, sha256, toB58 } from './bytes.js'

export const PROGRAMS = {
  system: '11111111111111111111111111111111',
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  ata: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  secp256r1: 'Secp256r1SigVerify1111111111111111111111111',
  instructionsSysvar: 'Sysvar1nstructions1111111111111111111111111',
  stake: 'Stake11111111111111111111111111111111111111',
  nameService: 'namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX',
} as const

export const USDC = {
  devnet: { mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', decimals: 6 },
  'mainnet-beta': { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 },
} as const

export type Cluster = 'devnet' | 'mainnet-beta'
export const DEFAULT_RPC: Record<Cluster, string> = {
  devnet: 'https://api.devnet.solana.com',
  'mainnet-beta': 'https://api.mainnet-beta.solana.com',
}
/** Placeholder until the Klyro program is deployed. Pass `programId` to Klyro to override. */
export const DEFAULT_PROGRAM_ID = 'CJ4puhfR3T426aLtPgMPNPMm2Qis7oUqubQS2d3fTwJ3'
export const LAMPORTS_PER_SOL = 1_000_000_000
const SOL_TLD = '58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx'
const SOL_MINT = 'So11111111111111111111111111111111111111112'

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

/** Smart account and vault addresses for a P-256 signer (33-byte compressed key). */
export function deriveAccount(compressedKey: Uint8Array, programId = DEFAULT_PROGRAM_ID) {
  const [address, bump] = findProgramAddress([enc.encode('smart_account'), sha256(compressedKey)], programId)
  const [vault] = findProgramAddress([enc.encode('vault'), fromB58(address)], programId)
  return { address, vault, bump }
}

export function associatedTokenAddress(owner: string, mint: string, tokenProgram: string = PROGRAMS.token) {
  return findProgramAddress([fromB58(owner), fromB58(tokenProgram), fromB58(mint)], PROGRAMS.ata)[0]
}

export function isAddress(s: string) {
  try {
    return fromB58(s.trim()).length === 32
  } catch {
    return false
  }
}

export class Rpc {
  private id = 0
  constructor(readonly url: string) {}
  async call<T>(method: string, params: unknown[]): Promise<T> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }),
    })
    if (!res.ok) throw new Error(`RPC ${res.status}`)
    const body = await res.json()
    if (body.error) throw new Error(body.error.message ?? 'RPC error')
    return body.result as T
  }
  async lamports(address: string) {
    return (await this.call<{ value: number }>('getBalance', [address, { commitment: 'confirmed' }])).value
  }
  async tokenBalance(owner: string, mint: string) {
    type P = { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number } } } } } }
    const r = await this.call<{ value: P[] }>('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed' }])
    return r.value.reduce((n, v) => n + (v.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0)
  }
  airdrop(address: string, lamports = LAMPORTS_PER_SOL) {
    return this.call<string>('requestAirdrop', [address, lamports, { commitment: 'confirmed' }])
  }
}

/** SOL price in USDC from Jupiter's price API (mainnet market). */
export async function solPrice(): Promise<number> {
  const res = await fetch(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT}`)
  const v = Number((await res.json())?.[SOL_MINT]?.usdPrice)
  if (!(v > 0)) throw new Error('No SOL price')
  return v
}

/** Resolves a .sol name by reading its Name Service account on mainnet. */
export async function resolveName(name: string, rpc = DEFAULT_RPC['mainnet-beta']): Promise<string | null> {
  const n = name.trim().toLowerCase().replace(/\.sol$/, '')
  if (!/^[a-z0-9-_]{1,63}$/.test(n)) return null
  const [account] = findProgramAddress([sha256(enc.encode('SPL Name Service' + n)), new Uint8Array(32), fromB58(SOL_TLD)], PROGRAMS.nameService)
  const r = await new Rpc(rpc).call<{ value: { data: [string, string] } | null }>('getAccountInfo', [account, { encoding: 'base64' }])
  if (!r.value) return null
  const bytes = Uint8Array.from(atob(r.value.data[0]), (c) => c.charCodeAt(0))
  return toB58(bytes.slice(32, 64))
}

export function newSessionKeypair() {
  const secret = ed25519.utils.randomSecretKey()
  const pub = ed25519.getPublicKey(secret)
  const kp = new Uint8Array(64)
  kp.set(secret, 0)
  kp.set(pub, 32)
  return { publicKey: toB58(pub), secretKey: toB58(kp) }
}
