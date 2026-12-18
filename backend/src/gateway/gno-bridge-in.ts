/**
 * The other way over Gno's official bridge: GNOT held by a Solana wallet, back to Gno.land. Klyro builds the bridge
 * program's own `transfer_remote`, and the person's Solana wallet signs and pays for it. The mailbox then writes the
 * message to an account known before signing, so the transfer is followed without asking the phone or the bridge's site.
 */
import { fromBech32, toBech32 } from '@cosmjs/encoding'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js'
import type { Ctx } from '../configuration/context'
import { unavailable } from '../exception/errors'
import { GNOT_ROUTE, MAILBOX } from './gno-bridge'
import { solanaRpc } from './solana-portfolio'

/** The bridge's GNOT program on Solana. It is the router Gno's realm names (`hlgnot.Router()`). */
export const GNOT_PROGRAM = new PublicKey('BXpQkFcsHEsqVxvFQ2e4VSgfDSNBCKQsuKx9Qd2xtKj2')
const GNO_DOMAIN = 1198419788
const TOKEN_2022 = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const NOOP = new PublicKey('noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV')

const pda = (program: PublicKey, ...seeds: (string | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : s)), program)[0]
export const GNOT_MINT = pda(GNOT_PROGRAM, 'hyperlane_token', '-', 'mint')
export const gnotAccount = (owner: PublicKey) => pda(ATA_PROGRAM, owner.toBytes(), TOKEN_2022.toBytes(), GNOT_MINT.toBytes())

export function transferInstruction(sender: PublicKey, unique: PublicKey, recipient: string, ugnot: bigint) {
  const data = Buffer.alloc(8 + 1 + 4 + 32 + 32)
  data.fill(1, 0, 9) // the program's discriminator, then variant 1: transfer_remote
  data.writeUInt32LE(GNO_DOMAIN, 9)
  Buffer.from(fromBech32(recipient, 90).data).copy(data, 13 + 12)
  data.writeBigUInt64LE(ugnot, 45)
  const key = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner })
  return new TransactionInstruction({
    programId: GNOT_PROGRAM,
    data,
    keys: [
      key(SystemProgram.programId),
      key(NOOP),
      key(pda(GNOT_PROGRAM, 'hyperlane_message_recipient', '-', 'handle', '-', 'account_metas')),
      key(MAILBOX),
      key(pda(MAILBOX, 'hyperlane', '-', 'outbox'), true),
      key(pda(GNOT_PROGRAM, 'hyperlane_dispatcher', '-', 'dispatch_authority')),
      key(sender, true, true),
      key(unique, true, true),
      key(recordOf(unique), true),
      key(TOKEN_2022),
      key(GNOT_MINT, true),
      key(gnotAccount(sender), true),
    ],
  })
}
/** Where the mailbox will write the message. */
export const recordOf = (unique: PublicKey) => pda(MAILBOX, 'hyperlane', '-', 'dispatched_message', '-', unique.toBytes())

/** GNOT (ugnot) a Solana wallet holds. */
export async function gnotOnSolana(ctx: Ctx, owner: PublicKey): Promise<bigint> {
  const { value } = await solanaRpc<{ value: { data: [string, string] } | null }>(ctx, 'getAccountInfo', [gnotAccount(owner).toBase58(), { encoding: 'base64', commitment: 'confirmed' }])
  return value ? Buffer.from(value.data[0], 'base64').readBigUInt64LE(64) : 0n
}

/** An unsigned transaction for the wallet, tried on Solana first. Only the one-time key that names the record has signed it. */
export async function buildTransfer(ctx: Ctx, sender: PublicKey, recipient: string, ugnot: bigint) {
  const { value: recent } = await solanaRpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(ctx, 'getLatestBlockhash', [{ commitment: 'confirmed' }])
  const unique = Keypair.generate()
  const tx = new Transaction({ feePayer: sender, blockhash: recent.blockhash, lastValidBlockHeight: recent.lastValidBlockHeight }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), transferInstruction(sender, unique.publicKey, recipient, ugnot))
  tx.partialSign(unique)
  const raw = tx.serialize({ requireAllSignatures: false }).toString('base64')
  const { value: sim } = await solanaRpc<{ value: { err: unknown; logs: string[] | null } }>(ctx, 'simulateTransaction', [raw, { encoding: 'base64', sigVerify: false, commitment: 'confirmed' }])
  return { raw, record: recordOf(unique.publicKey).toBase58(), lastHeight: recent.lastValidBlockHeight, refused: sim.err ? JSON.stringify(sim.err).slice(0, 200) : null }
}

export interface Dispatched {
  id: string
  recipient: string
  ugnot: bigint
}

/** The message the mailbox wrote, once Solana has finalized it; null until then. */
export async function dispatched(ctx: Ctx, record: string): Promise<Dispatched | null> {
  const { value } = await solanaRpc<{ value: { owner: string; data: [string, string] } | null }>(ctx, 'getAccountInfo', [record, { encoding: 'base64', commitment: 'finalized' }])
  return value && value.owner === MAILBOX.toBase58() ? parseRecord(Buffer.from(value.data[0], 'base64')) : null
}

/** 53 bytes of the mailbox's own, then the Hyperlane message: version, nonce, origin, sender, destination, recipient, and the body (recipient, amount). */
export function parseRecord(data: Buffer): Dispatched {
  const m = data.subarray(53)
  const body = m.subarray(77)
  if (m.length < 141 || !m.subarray(9, 41).equals(Buffer.from(GNOT_PROGRAM.toBytes())) || m.readUInt32BE(41) !== GNO_DOMAIN) throw new Error('That record is not a GNOT transfer to Gno.')
  return { id: Buffer.from(keccak_256(m)).toString('hex'), recipient: toBech32('g', body.subarray(12, 32)), ugnot: BigInt(`0x${body.subarray(32, 64).toString('hex')}`) }
}

export const solanaHeight = (ctx: Ctx) => solanaRpc<number>(ctx, 'getBlockHeight', [{ commitment: 'finalized' }])

export interface Claim {
  to: string
  amount: bigint
  paid: bigint
  state: string
}

/** What the bridge's realm on Gno says of a message: null until it is credited, 'held' when a person at the bridge must direct it. */
export async function claimOn(ctx: Ctx, id: string): Promise<Claim | 'held' | null> {
  const r = await ctx.fetch(ctx.cfg.GNO_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'abci_query', params: { path: 'vm/qrender', data: Buffer.from(`${GNOT_ROUTE}:claim/${id}`).toString('base64') } }), signal: AbortSignal.timeout(20_000) })
  const j = (await r.json()) as { result?: { response?: { ResponseBase?: { Error: unknown; Data: string | null } } } }
  const base = j.result?.response?.ResponseBase
  if (!base || base.Error || !base.Data) throw new Error('Gno did not answer.')
  const c = JSON.parse(Buffer.from(base.Data, 'base64').toString()) as { to?: string; amount: number; paid: number; state: string; swept?: number } | null
  if (!c) return null
  return c.to === undefined ? 'held' : { to: c.to, amount: BigInt(c.amount), paid: BigInt(c.paid), state: c.state }
}

async function ask(ctx: Ctx, expression: string) {
  const r = await ctx.fetch(ctx.cfg.GNO_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'abci_query', params: { path: 'vm/qeval', data: Buffer.from(expression).toString('base64') } }), signal: AbortSignal.timeout(20_000) })
  const j = (await r.json()) as { result?: { response?: { ResponseBase?: { Data: string | null } } } }
  return Buffer.from(j.result?.response?.ResponseBase?.Data ?? '', 'base64').toString().trim()
}
const MAILBOX_REALM = GNOT_ROUTE.replace(/hlgnot$/, 'hlmailbox')
const ROUTER = `("${Buffer.from(GNOT_PROGRAM.toBytes()).toString('hex')}" string)`

/** The bridge's fee (ugnot), taken from what arrives, whether it pays out now, and the program it trusts on Solana. */
export async function arrivalTerms(ctx: Ctx) {
  const [fee, router, credits, payouts] = await Promise.all([ask(ctx, `${GNOT_ROUTE}.Fee()`), ask(ctx, `${GNOT_ROUTE}.Router()`), ask(ctx, `${MAILBOX_REALM}.Paused("${GNOT_ROUTE}","credits")`), ask(ctx, `${MAILBOX_REALM}.Paused("${GNOT_ROUTE}","payouts")`)])
  const ugnot = /^\((\d+) int64\)/.exec(fee)?.[1]
  if (!ugnot || ![credits, payouts].every((x) => /^\((true|false) bool\)/.test(x))) throw new Error('Gno did not answer.')
  return { fee: BigInt(ugnot), open: router === ROUTER && credits.startsWith('(false') && payouts.startsWith('(false') }
}

/** What a send to Solana costs (ugnot, on top of the amount) and may carry, and whether the bridge takes one now. */
export async function sendTerms(ctx: Ctx) {
  const answers = await Promise.all([ask(ctx, `${MAILBOX_REALM}.Paused("${GNOT_ROUTE}","sends")`), ask(ctx, `${GNOT_ROUTE}.Router()`), ...['Fee', 'Minimum', 'Maximum'].map((f) => ask(ctx, `${GNOT_ROUTE}.${f}()`))]).catch(() => [])
  const [paused, router, ...numbers] = answers
  const [fee, minimum, maximum] = numbers.map((n) => /^\((\d+) int64\)/.exec(n)?.[1])
  if (!fee || !minimum || !maximum || !/^\((true|false) bool\)/.test(paused)) throw unavailable("Gno's bridge could not be read. Try again in a moment.", 'bridge_unavailable')
  // Another program than the one Klyro knows would mint another token.
  return { paused: !paused.startsWith('(false') || router !== ROUTER, fee: BigInt(fee), minimum: BigInt(minimum), maximum: BigInt(maximum) }
}
