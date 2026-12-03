/**
 * Builds, simulates and signs paymaster-paid transactions. Callers pass only Klyro-built
 * instructions; this module adds the compute budget, bounds the priority fee, simulates,
 * checks the paymaster is debited no more than the fee (+ an explicit allowance), and only
 * then asks the service signer to sign.
 */
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from '@solana/web3.js'
import type { Chain } from './solana'
import { withTimeout } from './solana'
import { b58 } from '../../utils/encoding'

const MAX_UNITS = 400_000
const RPC_MS = 10_000

export interface Built {
  tx: VersionedTransaction
  units: number
  microLamports: number
  feeLamports: bigint
  blockhash: string
  lastValidBlockHeight: number
}

export type BuildResult = { ok: true; built: Built } | { ok: false; code: 'simulation_failed' | 'fee_above_cap' | 'unauthorized_payer_debit' | 'tx_too_large'; error: string; logs?: string[]; programError?: unknown }

function compile(payer: PublicKey, blockhash: string, units: number, microLamports: number, ixs: TransactionInstruction[]) {
  const budget = [ComputeBudgetProgram.setComputeUnitLimit({ units })]
  if (microLamports > 0) budget.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports }))
  return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: [...budget, ...ixs] }).compileToLegacyMessage())
}

async function priorityPrice(chain: Chain, writable: PublicKey[], cap: number) {
  try {
    const fees = await withTimeout(chain.conn.getRecentPrioritizationFees({ lockedWritableAccounts: writable }), RPC_MS, 'priority fees')
    if (!fees.length) return 0
    const sorted = fees.map((f) => f.prioritizationFee).sort((a, b) => a - b)
    return Math.min(cap, sorted[Math.floor(sorted.length / 2)])
  } catch {
    return 0
  }
}

/** Size of the serialized transaction (with one 64-byte signature), or Infinity if it cannot serialize. */
function size(tx: VersionedTransaction) {
  try {
    return tx.serialize().length
  } catch {
    return Infinity
  }
}

export async function buildAndSimulate(
  chain: Chain,
  ixs: TransactionInstruction[],
  opts: { maxFee: bigint; payerAllowance: bigint; maxPriorityMicroLamports: number },
): Promise<BuildResult> {
  const payer = chain.paymaster!.publicKey
  const writable = ixs.flatMap((i) => i.keys.filter((k) => k.isWritable && !k.pubkey.equals(payer)).map((k) => k.pubkey))
  const [{ blockhash, lastValidBlockHeight }, price, pre] = await Promise.all([
    withTimeout(chain.conn.getLatestBlockhash('confirmed'), RPC_MS, 'blockhash'),
    priorityPrice(chain, writable, opts.maxPriorityMicroLamports),
    withTimeout(chain.conn.getBalance(payer, 'confirmed'), RPC_MS, 'balance'),
  ])

  const probe = compile(payer, blockhash, MAX_UNITS, price, ixs)
  if (size(probe) > 1232) return { ok: false, code: 'tx_too_large', error: 'The signed action is too large for one Solana transaction.' }
  const sim = await withTimeout(
    chain.conn.simulateTransaction(probe, { sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [payer.toBase58()] } }),
    RPC_MS,
    'simulation',
  )
  if (sim.value.err) {
    return { ok: false, code: 'simulation_failed', error: explainSimError(sim.value.err, sim.value.logs ?? []), logs: (sim.value.logs ?? []).slice(-12), programError: sim.value.err }
  }
  const consumed = sim.value.unitsConsumed ?? MAX_UNITS
  const units = Math.min(MAX_UNITS, Math.ceil(consumed * 1.15) + 2_000)

  let microLamports = price
  let tx = compile(payer, blockhash, units, microLamports, ixs)
  let fee = BigInt((await withTimeout(chain.conn.getFeeForMessage(tx.message, 'confirmed'), RPC_MS, 'fee')).value ?? Number.MAX_SAFE_INTEGER)
  if (fee > opts.maxFee && microLamports > 0) {
    // Drop the priority fee rather than pay above the cap.
    microLamports = 0
    tx = compile(payer, blockhash, units, 0, ixs)
    fee = BigInt((await withTimeout(chain.conn.getFeeForMessage(tx.message, 'confirmed'), RPC_MS, 'fee')).value ?? Number.MAX_SAFE_INTEGER)
  }
  if (fee > opts.maxFee) return { ok: false, code: 'fee_above_cap', error: `The network fee (${fee} lamports) is above the cap of ${opts.maxFee} lamports.` }

  // Defense in depth: the simulated paymaster balance may drop by the fee and the explicit
  // allowance (account rent on create) only. Tolerance covers other paymaster transactions
  // landing between the balance read and the simulation.
  const post = sim.value.accounts?.[0]?.lamports
  if (post == null) return { ok: false, code: 'simulation_failed', error: 'Simulation did not return the paymaster balance.' }
  const debit = BigInt(pre) - BigInt(post)
  const probeFee = BigInt((await withTimeout(chain.conn.getFeeForMessage(probe.message, 'confirmed'), RPC_MS, 'fee')).value ?? 0)
  const tolerance = opts.maxFee * 4n
  if (debit > probeFee + opts.payerAllowance + tolerance) {
    return { ok: false, code: 'unauthorized_payer_debit', error: `Refused: the transaction would take ${debit} lamports from the paymaster.` }
  }
  return { ok: true, built: { tx, units, microLamports, feeLamports: fee, blockhash, lastValidBlockHeight } }
}

/** Asks the service signer to sign as fee payer. Returns the wire bytes and the transaction signature. */
export async function signAsPayer(chain: Chain, tx: VersionedTransaction) {
  const sig = await chain.paymaster!.sign(tx.message.serialize())
  tx.addSignature(chain.paymaster!.publicKey, sig)
  return { raw: tx.serialize(), signature: b58(sig) }
}

const KLYRO_ERRORS: Record<number, string> = {
  6000: 'The action expired before it reached the chain. Sign it again.',
  6001: 'This signed action was already used, or another one was signed after it. Sign it again.',
  6002: 'The vault fee is above the program maximum.',
  6003: 'This signer is not registered on the account.',
  6006: 'The signature was made by a different key.',
  6007: 'The signed data does not match the passkey assertion.',
  6009: 'The passkey did not report user presence and verification.',
  6010: 'The passkey belongs to a different relying party.',
  6012: 'The signed action does not match this transaction.',
  6019: 'The recipient does not match what was signed.',
  6020: 'Above the per-transfer limit.',
  6021: 'Above the daily limit.',
  6022: 'This token is not enabled by the account policy.',
}

export function explainSimError(err: unknown, logs: string[]) {
  const custom = (err as { InstructionError?: [number, { Custom?: number }] })?.InstructionError?.[1]?.Custom
  if (custom !== undefined && KLYRO_ERRORS[custom]) return KLYRO_ERRORS[custom]
  if (logs.some((l) => l.includes('insufficient lamports') || l.includes('insufficient funds'))) return 'The vault does not have enough funds for this transfer.'
  if (custom === 1 && logs.some((l) => l.includes('Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed'))) return 'The vault does not have enough tokens for this transfer.'
  if (JSON.stringify(err).includes('InsufficientFundsForRent')) return 'This transfer would leave the vault or recipient below the rent-exempt minimum.'
  if (JSON.stringify(err).includes('AccountNotFound') || JSON.stringify(err).includes('InsufficientFundsForFee')) return 'The paymaster cannot pay this fee right now.'
  return `Simulation failed: ${JSON.stringify(err)}`
}

/** Waits for `signature` to reach `confirmed`, the blockhash to expire, or the timeout. */
export async function awaitConfirmation(chain: Chain, signature: string, lastValidBlockHeight: number, timeoutMs = 30_000): Promise<'confirmed' | 'failed' | 'expired' | 'unknown'> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      const st = (await chain.conn.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0]
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return st.err ? 'failed' : 'confirmed'
      if (!st && (await chain.conn.getBlockHeight('confirmed')) > lastValidBlockHeight) return 'expired'
    } catch {
      /* keep polling; an RPC error is not an outcome */
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  return 'unknown'
}
