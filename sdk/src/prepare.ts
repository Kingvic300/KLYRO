import type { Action } from './protocol.js'
import { enc, short } from './bytes.js'
import { LAMPORTS_PER_SOL, PROGRAMS, associatedTokenAddress, isAddress } from './chain.js'
import type { Account, Policy, WalletState } from './types.js'

export interface Instruction {
  program: string
  programLabel: string
  name: string
  accounts: { label: string; key: string; writable?: boolean }[]
  data: Record<string, string | number | boolean>
}
export interface Risk {
  level: 'info' | 'warn' | 'block'
  text: string
}
export interface Explanation {
  title: string
  summary: string
  feePayer: string
  sponsored: boolean
  instructions: Instruction[]
  risks: Risk[]
  blocked: boolean
}

/** A transaction ready for review. Nothing is signed until `wallet.approve(tx)`. */
export class PreparedTx {
  constructor(
    readonly kind: string,
    readonly title: string,
    readonly summary: string,
    readonly instructions: Instruction[],
    readonly risks: Risk[],
    readonly sponsored: boolean,
    /** USDC value counted against the daily limit, when known. */
    readonly usd?: number,
    /** Updates the wallet's local state once approved. */
    readonly onApproved?: (s: WalletState) => WalletState,
    /** The KLYRO_V1 action the program executes, when one exists. */
    readonly action?: Action,
  ) {}
  get blocked() {
    return this.risks.some((r) => r.level === 'block')
  }
  explain(): Explanation {
    return {
      title: this.title,
      summary: this.summary,
      feePayer: this.sponsored ? 'Klyro paymaster' : 'Smart account vault',
      sponsored: this.sponsored,
      instructions: this.instructions,
      risks: this.risks,
      blocked: this.blocked,
    }
  }
  /** Bytes the signer signs; the program rebuilds and hashes the same structure. */
  message(account: Account, programId: string, nonce: string, ttlSeconds = 120) {
    return enc.encode(
      JSON.stringify({
        domain: 'klyro:execute:v1',
        program: programId,
        smartAccount: account.address,
        nonce,
        expiresAt: Math.floor(Date.now() / 1000) + ttlSeconds,
        instructions: this.instructions.map((i) => ({ program: i.program, name: i.name, data: i.data })),
      }),
    )
  }
}

/** Software keys are capped until a hardware passkey is added. */
export const BROWSER_KEY_CAP = { perTx: 100, daily: 200 }

interface Ctx {
  account: Account
  state: WalletState
  programId: string
  usdcMint: string
  usdcDecimals: number
}

const verify = (a: Account): Instruction => ({
  program: PROGRAMS.secp256r1,
  programLabel: 'Secp256r1 precompile',
  name: 'verify',
  accounts: [],
  data: { pubkey: short(a.signer.publicKey, 6), message: 'authData ‖ sha256(clientDataJSON)' },
})
const execute = (c: Ctx, name: string, extra: Instruction['accounts'] = [], data: Instruction['data'] = {}): Instruction => ({
  program: c.programId,
  programLabel: 'Klyro',
  name,
  accounts: [{ label: 'smart_account', key: c.account.address, writable: true }, { label: 'instructions_sysvar', key: PROGRAMS.instructionsSysvar }, ...extra],
  data,
})
const known: Record<string, string> = {
  [PROGRAMS.system]: 'System Program',
  [PROGRAMS.token]: 'SPL Token Program',
  [PROGRAMS.secp256r1]: 'Secp256r1 precompile',
}
const today = (s: WalletState) => s.spent.filter((x) => Date.now() - x.at < 86_400_000).reduce((n, x) => n + x.usd, 0)
const caps = (c: Ctx): Policy => {
  const browser = c.account.signer.kind === 'browser'
  return {
    ...c.state.policy,
    perTxUsd: browser ? Math.min(c.state.policy.perTxUsd, BROWSER_KEY_CAP.perTx) : c.state.policy.perTxUsd,
    dailyUsd: browser ? Math.min(c.state.policy.dailyUsd, BROWSER_KEY_CAP.daily) : c.state.policy.dailyUsd,
  }
}

export function transfer(c: Ctx, p: { to: string; amount: number; asset?: 'USDC' | 'SOL'; memo?: string; solPrice?: number | null; balance?: number | null }) {
  const asset = p.asset ?? 'USDC'
  const to = p.to.trim()
  const risks: Risk[] = []
  const usd = asset === 'USDC' ? p.amount : p.solPrice ? p.amount * p.solPrice : null
  const policy = caps(c)
  if (!isAddress(to)) risks.push({ level: 'block', text: 'Recipient is not a valid Solana address.' })
  if (known[to]) risks.push({ level: 'block', text: `Recipient is the ${known[to]}. Funds sent there are lost.` })
  if (to === c.account.address || to === c.account.vault) risks.push({ level: 'block', text: 'Recipient is this smart account.' })
  if (!(p.amount > 0)) risks.push({ level: 'block', text: 'Amount must be greater than zero.' })
  if (usd === null) risks.push({ level: 'block', text: 'SOL price unknown, so USDC limits cannot be checked. Pass `solPrice`.' })
  else {
    if (usd > policy.perTxUsd) risks.push({ level: 'block', text: `Above the per-transfer limit of ${policy.perTxUsd} USDC.` })
    const used = today(c.state)
    if (used + usd > policy.dailyUsd) risks.push({ level: 'block', text: `Would pass the daily limit (${used} of ${policy.dailyUsd} USDC used).` })
  }
  if (p.balance != null && p.amount > p.balance) risks.push({ level: 'block', text: `Balance is ${p.balance} ${asset}.` })
  const seen = c.state.knownRecipients.includes(to) || c.state.guardians.some((g) => g.address === to)
  if (!seen && !policy.allowNewRecipients) risks.push({ level: 'block', text: 'Policy only allows recipients paid before.' })
  else if (!seen) risks.push({ level: 'warn', text: 'First transfer to this address. Check every character.' })

  const amountText = asset === 'USDC' ? `${p.amount} USDC` : `${p.amount} SOL`
  const inner =
    asset === 'USDC'
      ? execute(
          c,
          'execute',
          [
            { label: 'source', key: associatedTokenAddress(c.account.vault, c.usdcMint), writable: true },
            { label: 'mint', key: c.usdcMint },
            { label: 'destination', key: isAddress(to) ? associatedTokenAddress(to, c.usdcMint) : to, writable: true },
            { label: 'owner', key: c.account.vault },
            { label: 'token_program', key: PROGRAMS.token },
          ],
          { inner: 'spl_token::transfer_checked', amount: Math.round(p.amount * 10 ** c.usdcDecimals), decimals: c.usdcDecimals },
        )
      : execute(c, 'execute', [{ label: 'vault', key: c.account.vault, writable: true }, { label: 'recipient', key: to, writable: true }, { label: 'system_program', key: PROGRAMS.system }], {
          inner: 'system::transfer',
          lamports: Math.round(p.amount * LAMPORTS_PER_SOL),
        })

  return new PreparedTx('transfer', `Send ${amountText}`, `${amountText} to ${short(to, 6)}${p.memo ? `, “${p.memo}”` : ''}`, [verify(c.account), inner], risks, c.state.sponsored, usd ?? undefined, (s) => ({
    ...s,
    knownRecipients: s.knownRecipients.includes(to) ? s.knownRecipients : [...s.knownRecipients, to],
    spent: [...s.spent.filter((x) => Date.now() - x.at < 86_400_000), { at: Date.now(), usd: usd ?? 0 }],
  }), !isAddress(to) || !(p.amount > 0) ? undefined : asset === 'USDC'
    ? { type: 'transfer_token', tokenProgram: PROGRAMS.token, mint: c.usdcMint, recipient: to, amount: BigInt(Math.round(p.amount * 10 ** c.usdcDecimals)), decimals: c.usdcDecimals }
    : { type: 'transfer_sol', recipient: to, lamports: BigInt(Math.round(p.amount * LAMPORTS_PER_SOL)) })
}

export function addGuardian(c: Ctx, p: { address: string; label?: string }) {
  const risks: Risk[] = []
  if (!isAddress(p.address)) risks.push({ level: 'block', text: 'Guardian is not a valid Solana address.' })
  if (c.state.guardians.some((g) => g.address === p.address)) risks.push({ level: 'block', text: 'Already a guardian.' })
  if (c.state.guardians.length >= 7) risks.push({ level: 'block', text: 'Maximum of 7 guardians.' })
  risks.push({ level: 'info', text: 'Guardians can start recovery but never move funds.' })
  const label = p.label ?? `Guardian ${c.state.guardians.length + 1}`
  return new PreparedTx('add_guardian', 'Add guardian', `${label}, ${short(p.address, 6)}`, [verify(c.account), execute(c, 'add_guardian', [{ label: 'guardian', key: p.address }], { label })], risks, c.state.sponsored, undefined, (s) => ({
    ...s,
    guardians: [...s.guardians, { address: p.address, label }],
  }))
}

export function removeGuardian(c: Ctx, p: { address: string }) {
  const g = c.state.guardians.find((x) => x.address === p.address)
  const risks: Risk[] = g ? [] : [{ level: 'block', text: 'Not a guardian of this account.' }]
  return new PreparedTx('remove_guardian', 'Remove guardian', g?.label ?? short(p.address, 6), [verify(c.account), execute(c, 'remove_guardian', [{ label: 'guardian', key: p.address }])], risks, c.state.sponsored, undefined, (s) => ({
    ...s,
    guardians: s.guardians.filter((x) => x.address !== p.address),
    threshold: Math.min(s.threshold, Math.max(1, s.guardians.length - 1)),
  }))
}

export function recoveryConfig(c: Ctx, p: { threshold: number; timelockHours: number }) {
  const risks: Risk[] = []
  if (p.threshold < 1 || p.threshold > c.state.guardians.length) risks.push({ level: 'block', text: `Threshold must be 1 to ${c.state.guardians.length}.` })
  if (p.timelockHours < 24) risks.push({ level: 'warn', text: 'A timelock under 24 hours leaves little time to cancel a hostile recovery.' })
  return new PreparedTx('recovery_config', 'Update recovery rules', `${p.threshold} of ${c.state.guardians.length} guardians, ${p.timelockHours}h timelock`, [verify(c.account), execute(c, 'set_recovery_config', [], { threshold: p.threshold, timelock_secs: p.timelockHours * 3600 })], risks, c.state.sponsored, undefined, (s) => ({ ...s, threshold: p.threshold, timelockHours: p.timelockHours }))
}

export function limits(c: Ctx, p: { perTxUsd?: number; dailyUsd?: number; allowNewRecipients?: boolean }) {
  const next: Policy = { ...c.state.policy, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) }
  const risks: Risk[] = []
  if (next.perTxUsd > next.dailyUsd) risks.push({ level: 'block', text: 'Per-transfer limit cannot exceed the daily limit.' })
  if (c.account.signer.kind === 'browser' && (next.perTxUsd > BROWSER_KEY_CAP.perTx || next.dailyUsd > BROWSER_KEY_CAP.daily))
    risks.push({ level: 'block', text: `Browser keys are capped at ${BROWSER_KEY_CAP.perTx}/${BROWSER_KEY_CAP.daily} USDC. Add a hardware passkey first.` })
  return new PreparedTx('set_policy', 'Update spending limits', `${next.perTxUsd} USDC per transfer, ${next.dailyUsd} USDC per day`, [verify(c.account), execute(c, 'set_policy', [], { per_tx_limit_usdc: Math.round(next.perTxUsd * 1e6), daily_limit_usdc: Math.round(next.dailyUsd * 1e6), allow_new_recipients: next.allowNewRecipients })], risks, c.state.sponsored, undefined, (s) => ({ ...s, policy: next }))
}

export function sponsorship(c: Ctx, p: { enabled: boolean }) {
  return new PreparedTx('set_fee_mode', p.enabled ? 'Use sponsored fees' : 'Pay fees from the vault', p.enabled ? 'The paymaster covers network fees' : 'Fees paid in SOL from the vault', [verify(c.account), execute(c, 'set_fee_mode', [], { sponsored: p.enabled })], [], c.state.sponsored, undefined, (s) => ({ ...s, sponsored: p.enabled }))
}

export function session(c: Ctx, p: { app: string; publicKey: string; limitUsd: number; hours: number; programs?: string[] }) {
  const programs = p.programs ?? [PROGRAMS.system]
  const risks: Risk[] = []
  if (!programs.length) risks.push({ level: 'block', text: 'List at least one program the key may call.' })
  if (p.hours > 24 * 7) risks.push({ level: 'warn', text: 'Sessions longer than 7 days are rarely needed.' })
  return new PreparedTx('create_session', 'Authorize session key', `${p.app}, ${p.limitUsd} USDC, ${p.hours}h`, [verify(c.account), execute(c, 'create_session', [{ label: 'session_key', key: p.publicKey }], { spend_limit_usdc: Math.round(p.limitUsd * 1e6), expires_in: p.hours * 3600, programs: programs.map((x) => known[x] ?? short(x)).join(', ') })], risks, c.state.sponsored)
}

export function revokeSession(c: Ctx, p: { publicKey: string }) {
  return new PreparedTx('revoke_session', 'Revoke session key', short(p.publicKey, 6), [verify(c.account), execute(c, 'revoke_session', [{ label: 'session_key', key: p.publicKey }])], [], c.state.sponsored)
}

export type { Ctx }
