/**
 * Bridged GNOT to USDC inside the person's own Solana wallet. The transaction comes from an aggregator, so it is tried on
 * Solana first and refused unless it does exactly what the quote said; the result is read from Solana, not from the phone.
 */
import { Injectable } from '@nestjs/common'
import { PublicKey, VersionedTransaction } from '@solana/web3.js'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { bad } from '../exception/errors'
import { GNOT_MINT, gnotAccount } from '../gateway/gno-bridge-in'
import { jupiter, type SwapRoute } from '../gateway/jupiter-swap'
import { solanaRpc } from '../gateway/solana-portfolio'

export const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
export const usdcAccount = (owner: PublicKey) => PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN.toBytes(), new PublicKey(SOLANA_USDC).toBytes()], ATA)[0]
/** The most SOL one swap may take: fees, priority and opening the USDC account. */
export const MAX_LAMPORTS = 10_000_000

type Acc = { lamports: number; data: [string, string] } | null
const lamports = (a: Acc) => a?.lamports ?? 0
const bytes = (a: Acc) => Buffer.from(a?.data[0] ?? '', 'base64')
const units = (a: Acc) => (bytes(a).length >= 72 ? bytes(a).readBigUInt64LE(64) : 0n)
/** Who controls a token account: its owner, and anyone allowed to spend from it. */
const control = (a: Acc) => `${bytes(a).subarray(32, 64).toString('hex')}${bytes(a).length >= 108 && bytes(a).readUInt32LE(72) ? bytes(a).subarray(76, 108).toString('hex') : ''}`

@Injectable()
export class SolanaSwapService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  quote(ugnot: bigint, slippageBps: number): Promise<SwapRoute | null> {
    return jupiter.quote(this.ctx, { from: GNOT_MINT.toBase58(), to: SOLANA_USDC, amount: ugnot, slippageBps })
  }

  async build(owner: string, ugnot: bigint, route: SwapRoute) {
    const me = new PublicKey(owner)
    const watched = [owner, gnotAccount(me).toBase58(), usdcAccount(me).toBase58()]
    const { context, value: before } = await solanaRpc<{ context: { slot: number }; value: Acc[] }>(this.ctx, 'getMultipleAccounts', [watched, { encoding: 'base64', commitment: 'confirmed' }])
    if (units(before[1]) < ugnot) throw bad('That Solana wallet no longer holds this GNOT.', 'insufficient_balance')
    const t = await jupiter.build(this.ctx, route, owner)
    const { message } = VersionedTransaction.deserialize(Buffer.from(t.raw, 'base64'))
    if (message.header.numRequiredSignatures !== 1 || message.staticAccountKeys[0].toBase58() !== owner) throw refused()
    const { value: sim } = await solanaRpc<{ value: { err: unknown; accounts: Acc[] | null } }>(this.ctx, 'simulateTransaction', [t.raw, { encoding: 'base64', sigVerify: false, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: watched } }])
    if (sim.err) throw bad('Solana refused this swap. The price may have moved, or the wallet needs about 0.01 SOL for fees. Nothing was sent.', 'simulation_failed')
    const after = sim.accounts ?? []
    const mine = me.toBuffer().toString('hex')
    const ok =
      after.length === 3 &&
      units(before[1]) - units(after[1]) === ugnot &&
      units(after[2]) - units(before[2]) >= route.minOut &&
      lamports(before[0]) - lamports(after[0]) <= MAX_LAMPORTS &&
      control(after[1]) === control(before[1]) &&
      control(after[2]) === (before[2] ? control(before[2]) : mine)
    if (!ok) throw refused()
    return { tx: t.raw, lastHeight: t.lastHeight, sinceSlot: context.slot }
  }
}
const refused = () => bad('That swap would not do what it says, so Klyro stopped it. Nothing was sent.', 'swap_mismatch')

type Balance = { owner?: string; mint: string; uiTokenAmount: { amount: string } }
type Tx = { meta: { err: unknown; preTokenBalances?: Balance[]; postTokenBalances?: Balance[] } | null } | null

/** Finalized transactions since `sinceSlot` that took exactly this GNOT from the wallet and gave it USDC. */
export async function findSwaps(ctx: Ctx, owner: string, ugnot: bigint, sinceSlot: number) {
  const list = await solanaRpc<{ signature: string; slot: number; err: unknown }[]>(ctx, 'getSignaturesForAddress', [gnotAccount(new PublicKey(owner)).toBase58(), { limit: 25, commitment: 'finalized' }])
  const found: { signature: string; usdc: bigint }[] = []
  for (const s of list.filter((x) => !x.err && x.slot >= sinceSlot)) {
    const t = await solanaRpc<Tx>(ctx, 'getTransaction', [s.signature, { encoding: 'json', commitment: 'finalized', maxSupportedTransactionVersion: 0 }])
    // Listed but not readable yet: look again later rather than decide without it.
    if (!t?.meta) throw new Error('Solana has not finished writing a transaction.')
    const held = (l: Balance[] | undefined, mint: string) => (l ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((n, b) => n + BigInt(b.uiTokenAmount.amount), 0n)
    const moved = (mint: string) => held(t.meta!.postTokenBalances, mint) - held(t.meta!.preTokenBalances, mint)
    const usdc = moved(SOLANA_USDC)
    if (moved(GNOT_MINT.toBase58()) === -ugnot && usdc > 0n) found.push({ signature: s.signature, usdc })
  }
  return found
}
