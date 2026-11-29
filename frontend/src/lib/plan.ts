import { enc } from './bytes'
import { getState, log, setState, uid, type Account, type State } from './store'
import {
  KLYRO_PROGRAM_ID,
  LAMPORTS_PER_SOL,
  SECP256R1_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  SYSVAR_INSTRUCTIONS_ID,
  TOKEN_PROGRAM_ID,
  USDC_DECIMALS,
  USDC_MINT,
  associatedTokenAddress,
  fmtSol,
  fmtUsd,
  type SessionKeypair,
} from './solana'
import { short, fromB64, fromB64url, sha256 } from './bytes'
import type { Action } from '@klyro/sdk/protocol'
import type { Me } from './backend'

/** Limits the program applies to software (browser-key) signers until a hardware passkey is added. */
export const BROWSER_CAP = { perTx: 100, daily: 200 } // USDC
const isBrowserSigner = () => getState().account?.passkey.kind === 'browser'

export interface Ix {
  program: string
  programLabel: string
  name: string
  accounts: { label: string; key: string; signer?: boolean; writable?: boolean }[]
  data: Record<string, string | number | boolean>
}

export type RiskLevel = 'info' | 'warn' | 'block'
export interface Risk {
  level: RiskLevel
  text: string
}

export interface Plan {
  id: string
  title: string
  summary: string
  feePayer: { label: string; sponsored: boolean }
  instructions: Ix[]
  risks: Risk[]
  apply: () => void
  logKind: Parameters<typeof log>[0]['kind']
  /**
   * The KLYRO_V1 action the program executes, built from the account's on-chain state. Plans
   * without one (staking) have no program instruction yet: they are only signed locally and are
   * labelled as not executed.
   */
  action?: (me: Me) => Action
  /** add_signer: the new passkey's credential id, so the server can map it on new devices. */
  newCredentialId?: string
}

/** Bytes the passkey signs. The on-chain program rebuilds and hashes the same structure. */
export function planMessage(p: Plan, acct: Account, nonce: string) {
  return enc.encode(
    JSON.stringify({
      domain: 'klyro:execute:v1',
      program: KLYRO_PROGRAM_ID,
      smartAccount: acct.address,
      nonce,
      expiresAt: Math.floor(Date.now() / 1000) + 120,
      instructions: p.instructions.map((i) => ({ program: i.program, name: i.name, data: i.data })),
    }),
  )
}

function verifyIx(acct: Account): Ix {
  return {
    program: SECP256R1_PROGRAM_ID,
    programLabel: 'Secp256r1 precompile',
    name: 'verify',
    accounts: [],
    data: { pubkey: short(acct.passkey.publicKey, 6), message: 'authData ‖ sha256(clientDataJSON)' },
  }
}

function executeIx(acct: Account, action: string, extra: Ix['accounts'] = [], data: Ix['data'] = {}): Ix {
  return {
    program: KLYRO_PROGRAM_ID,
    programLabel: 'Klyro',
    name: action,
    accounts: [
      { label: 'smart_account', key: acct.address, writable: true },
      { label: 'instructions_sysvar', key: SYSVAR_INSTRUCTIONS_ID },
      ...extra,
    ],
    data,
  }
}

function feePayer(s: State) {
  return s.sponsor.enabled
    ? { label: 'Klyro paymaster', sponsored: true }
    : { label: 'Smart account vault', sponsored: false }
}

function base(s: State, a: Account) {
  return { id: uid(), feePayer: feePayer(s), pre: verifyIx(a) }
}

const knownPrograms: Record<string, string> = {
  [SYSTEM_PROGRAM_ID]: 'System Program',
  [TOKEN_PROGRAM_ID]: 'SPL Token Program',
  [KLYRO_PROGRAM_ID]: 'Klyro program',
  [SECP256R1_PROGRAM_ID]: 'Secp256r1 precompile',
}

export type Asset = 'USDC' | 'SOL'
export interface Holdings {
  lamports: number | null
  usdc: number | null
  price: number | null // SOL in USDC
}

/** USDC value of today's signed transfers. */
function spentToday(s: State) {
  return s.activity
    .filter((x) => x.kind === 'transfer' && x.status !== 'failed' && Date.now() - x.at < 86_400_000)
    .reduce((n, x) => n + (x.usd ?? 0), 0)
}

export function transferPlan(to: string, amount: number, asset: Asset, h: Holdings, memo?: string): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  const risks: Risk[] = []
  const guardian = s.guardians.find((g) => g.address === to)
  const contact = s.contacts.find((c) => c.address === to)
  const seen = s.activity.some((x) => x.kind === 'transfer' && x.ref === to)
  const usd = asset === 'USDC' ? amount : h.price !== null ? amount * h.price : null
  const fmt = (n: number) => fmtUsd(n)

  if (knownPrograms[to]) risks.push({ level: 'block', text: `Recipient is the ${knownPrograms[to]}. Funds sent there are lost.` })
  if (to === a.address || to === a.vault) risks.push({ level: 'block', text: 'Recipient is this smart account.' })
  if (!(amount > 0)) risks.push({ level: 'block', text: 'Amount must be greater than zero.' })
  if (usd === null) risks.push({ level: 'block', text: 'SOL price is unavailable, so the USDC limits can’t be checked. Try again in a moment.' })
  else {
    if (isBrowserSigner() && usd > BROWSER_CAP.perTx)
      risks.push({ level: 'block', text: `Browser-key wallets can send up to ${BROWSER_CAP.perTx} USDC at a time. Add a hardware passkey to lift the cap.` })
    if (usd > s.policy.perTxLimit) risks.push({ level: 'block', text: `Above your per-transfer limit of ${fmt(s.policy.perTxLimit)} USDC. Change it in Limits and fees.` })
    const today = spentToday(s)
    const cap = isBrowserSigner() ? Math.min(s.policy.dailyLimit, BROWSER_CAP.daily) : s.policy.dailyLimit
    if (today + usd > cap) risks.push({ level: 'block', text: `Would pass your daily limit (${fmt(today)} of ${fmt(cap)} USDC used).` })
  }
  const have = asset === 'USDC' ? h.usdc : h.lamports !== null ? h.lamports / LAMPORTS_PER_SOL : null
  if (have !== null && amount > have) risks.push({ level: 'block', text: `You have ${asset === 'USDC' ? fmt(have) : have.toFixed(4)} ${asset}.` })
  else if (have !== null && amount > have * 0.5) risks.push({ level: 'warn', text: 'Moves more than half of this balance.' })
  if (!guardian && !seen && !contact && !s.policy.allowUnknownRecipients) risks.push({ level: 'block', text: 'Your policy only allows recipients you have paid before.' })
  else if (!guardian && !seen && !contact) risks.push({ level: 'warn', text: 'First transfer to this address. Check every character.' })
  if (guardian) risks.push({ level: 'info', text: `Recipient is your guardian “${guardian.label}”.` })
  if (asset === 'SOL' && usd !== null) risks.push({ level: 'info', text: `About ${fmt(usd)} USDC at ${fmt(h.price!)} USDC per SOL.` })

  const who = contact?.name ?? guardian?.label ?? short(to, 6)
  const shown = asset === 'USDC' ? `${fmt(amount)} USDC` : `${amount} SOL`
  const inner: Ix =
    asset === 'USDC'
      ? executeIx(
          a,
          'execute',
          [
            { label: 'source', key: associatedTokenAddress(a.vault, USDC_MINT), writable: true },
            { label: 'mint', key: USDC_MINT },
            { label: 'destination', key: associatedTokenAddress(to, USDC_MINT), writable: true },
            { label: 'owner', key: a.vault },
            { label: 'token_program', key: TOKEN_PROGRAM_ID },
          ],
          { inner: 'spl_token::transfer_checked', amount: Math.round(amount * 10 ** USDC_DECIMALS), decimals: USDC_DECIMALS },
        )
      : executeIx(
          a,
          'execute',
          [
            { label: 'vault', key: a.vault, writable: true },
            { label: 'recipient', key: to, writable: true },
            { label: 'system_program', key: SYSTEM_PROGRAM_ID },
          ],
          { inner: 'system::transfer', lamports: Math.round(amount * LAMPORTS_PER_SOL) },
        )

  return {
    id: b.id,
    title: `Send ${shown}`,
    summary: `${shown} to ${who}${memo ? `, “${memo}”` : ''}`,
    feePayer: b.feePayer,
    risks,
    logKind: 'transfer',
    instructions: [b.pre, inner],
    action: () =>
      asset === 'USDC'
        ? { type: 'transfer_token', tokenProgram: TOKEN_PROGRAM_ID, mint: USDC_MINT, recipient: to, amount: BigInt(Math.round(amount * 10 ** USDC_DECIMALS)), decimals: USDC_DECIMALS }
        : { type: 'transfer_sol', recipient: to, lamports: BigInt(Math.round(amount * LAMPORTS_PER_SOL)) },
    apply: () => log({ kind: 'transfer', title: `Sent ${shown}`, detail: `to ${who}`, status: 'signed', ref: to, usd: usd ?? undefined }),
  }
}

export function addGuardianPlan(label: string, address: string): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  const risks: Risk[] = []
  if (s.guardians.some((g) => g.address === address)) risks.push({ level: 'block', text: 'Already a guardian.' })
  if (address === a.address) risks.push({ level: 'block', text: 'A wallet cannot guard itself.' })
  if (s.guardians.length >= 7) risks.push({ level: 'block', text: 'Maximum of 7 guardians.' })
  risks.push({ level: 'info', text: 'Guardians can start recovery but never move funds.' })
  return {
    id: b.id,
    title: 'Add guardian',
    summary: `${label} · ${short(address, 6)}`,
    feePayer: b.feePayer,
    risks,
    logKind: 'guardian',
    instructions: [b.pre, executeIx(a, 'add_guardian', [{ label: 'guardian', key: address }], { label })],
    action: (me) => recoveryAction(me, [...me.recovery.guardians, address], s.threshold, s.timelockHours),
    apply: () => {
      setState((st) => ({ ...st, guardians: [...st.guardians, { id: uid(), label, address, addedAt: Date.now() }] }))
      log({ kind: 'guardian', title: `Added guardian ${label}`, detail: short(address, 6), status: 'signed' })
    },
  }
}

export function removeGuardianPlan(id: string): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  const g = s.guardians.find((x) => x.id === id)!
  const risks: Risk[] = []
  if (s.guardians.length - 1 < s.threshold)
    risks.push({ level: 'warn', text: `Threshold drops to ${Math.max(1, s.guardians.length - 1)} to stay reachable.` })
  return {
    id: b.id,
    title: 'Remove guardian',
    summary: g.label,
    feePayer: b.feePayer,
    risks,
    logKind: 'guardian',
    instructions: [b.pre, executeIx(a, 'remove_guardian', [{ label: 'guardian', key: g.address }])],
    action: (me) => recoveryAction(me, me.recovery.guardians.filter((x) => x !== g.address), s.threshold, s.timelockHours),
    apply: () => {
      setState((st) => {
        const guardians = st.guardians.filter((x) => x.id !== id)
        return { ...st, guardians, threshold: Math.min(st.threshold, Math.max(1, guardians.length)) }
      })
      log({ kind: 'guardian', title: `Removed guardian ${g.label}`, status: 'signed' })
    },
  }
}

export function recoveryConfigPlan(threshold: number, timelockHours: number): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  const risks: Risk[] = []
  if (threshold > s.guardians.length) risks.push({ level: 'block', text: `Only ${s.guardians.length} guardians set.` })
  if (threshold === 1 && s.guardians.length > 1) risks.push({ level: 'warn', text: 'One guardian alone could start recovery.' })
  if (timelockHours < 24) risks.push({ level: 'warn', text: 'Short timelock leaves little time to cancel a hostile recovery.' })
  return {
    id: b.id,
    title: 'Update recovery rules',
    summary: `${threshold} of ${s.guardians.length} guardians · ${timelockHours}h timelock`,
    feePayer: b.feePayer,
    risks,
    logKind: 'recovery',
    instructions: [b.pre, executeIx(a, 'set_recovery_config', [], { threshold, timelock_secs: timelockHours * 3600 })],
    action: (me) => recoveryAction(me, me.recovery.guardians, threshold, timelockHours),
    apply: () => {
      setState((st) => ({ ...st, threshold, timelockHours }))
      log({ kind: 'recovery', title: 'Recovery rules updated', detail: `${threshold}-of-${s.guardians.length}, ${timelockHours}h`, status: 'signed' })
    },
  }
}

export function sessionPlan(label: string, key: SessionKeypair, limit: number, hours: number, programs: string[]): Plan {
  const publicKey = key.publicKey
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  const risks: Risk[] = []
  if (limit > s.policy.dailyLimit) risks.push({ level: 'warn', text: 'Session limit is above your daily limit; the daily limit still applies.' })
  if (hours > 24 * 7) risks.push({ level: 'warn', text: 'Sessions longer than 7 days are rarely needed.' })
  if (!programs.length) risks.push({ level: 'block', text: 'Pick at least one program the key may call.' })
  if (hours > 24 * 30) risks.push({ level: 'block', text: 'Sessions can last at most 30 days.' })
  if (!(limit > 0)) risks.push({ level: 'block', text: 'Set a USDC limit above zero.' })
  risks.push({ level: 'info', text: 'The key can only send USDC from your vault, up to this limit, and your daily limit still applies.' })
  return {
    id: b.id,
    title: 'Authorize session key',
    summary: `${label}, ${limit} USDC, ${hours}h`,
    feePayer: b.feePayer,
    risks,
    logKind: 'session',
    instructions: [
      b.pre,
      executeIx(a, 'create_session', [{ label: 'session_key', key: publicKey }], {
        spend_limit_usdc: Math.round(limit * 10 ** USDC_DECIMALS),
        expires_in: hours * 3600,
        programs: programs.map((p) => knownPrograms[p] ?? short(p)).join(', '),
      }),
    ],
    action: () => ({
      type: 'create_session',
      sessionKey: publicKey,
      expiresAt: BigInt(Math.floor(Date.now() / 1000) + hours * 3600),
      solLimit: 0n,
      tokenLimit: BigInt(Math.round(limit * 10 ** USDC_DECIMALS)),
    }),
    apply: () => {
      setState((st) => ({
        ...st,
        sessions: [
          { id: uid(), label, publicKey, secretKey: key.secretKey, limit, spent: 0, expiresAt: Date.now() + hours * 3_600_000, programs, createdAt: Date.now() },
          ...st.sessions,
        ],
      }))
      log({ kind: 'session', title: `Session key for ${label}`, detail: `${limit} USDC, ${hours}h`, status: 'signed' })
    },
  }
}

export function revokeSessionPlan(id: string): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  const k = s.sessions.find((x) => x.id === id)!
  return {
    id: b.id,
    title: 'Revoke session key',
    summary: k.label,
    feePayer: b.feePayer,
    risks: [{ level: 'info', text: 'Takes effect in the next slot. Pending session transactions fail.' }],
    logKind: 'session',
    instructions: [b.pre, executeIx(a, 'revoke_session', [{ label: 'session_key', key: k.publicKey }])],
    action: () => ({ type: 'revoke_session', sessionKey: k.publicKey }),
    apply: () => {
      setState((st) => ({ ...st, sessions: st.sessions.map((x) => (x.id === id ? { ...x, revokedAt: Date.now(), secretKey: undefined } : x)) }))
      log({ kind: 'session', title: `Revoked ${k.label}`, status: 'signed' })
    },
  }
}

export function policyPlan(next: State['policy']): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  const risks: Risk[] = []
  if (next.perTxLimit > next.dailyLimit) risks.push({ level: 'block', text: 'Per-transaction limit cannot exceed daily limit.' })
  if (isBrowserSigner() && (next.perTxLimit > BROWSER_CAP.perTx || next.dailyLimit > BROWSER_CAP.daily))
    risks.push({ level: 'block', text: `Browser keys are capped at ${BROWSER_CAP.perTx} USDC per transfer and ${BROWSER_CAP.daily} USDC a day. A stolen browser key can’t raise its own limits.` })
  if (next.dailyLimit > s.policy.dailyLimit * 4) risks.push({ level: 'warn', text: 'Large increase. Consider a timelock for limit raises.' })
  return {
    id: b.id,
    title: 'Update spending policy',
    summary: `${fmtUsd(next.perTxLimit)} USDC per transfer, ${fmtUsd(next.dailyLimit)} USDC per day`,
    feePayer: b.feePayer,
    risks,
    logKind: 'policy',
    instructions: [
      b.pre,
      executeIx(a, 'set_policy', [], {
        per_tx_limit_usdc: Math.round(next.perTxLimit * 10 ** USDC_DECIMALS),
        daily_limit_usdc: Math.round(next.dailyLimit * 10 ** USDC_DECIMALS),
        allow_unknown_recipients: next.allowUnknownRecipients,
      }),
    ],
    // SOL limits and the token mint stay as they are on-chain; only the USDC limits change.
    action: (me) => ({
      type: 'set_policy',
      policy: { solPerTx: BigInt(me.policy.solPerTx), solDaily: BigInt(me.policy.solDaily), tokenMint: me.policy.tokenMint, tokenPerTx: BigInt(Math.round(next.perTxLimit * 10 ** USDC_DECIMALS)), tokenDaily: BigInt(Math.round(next.dailyLimit * 10 ** USDC_DECIMALS)) },
    }),
    apply: () => {
      setState((st) => ({ ...st, policy: next }))
      log({ kind: 'policy', title: 'Spending policy updated', detail: `${next.perTxLimit}/${next.dailyLimit} USDC`, status: 'signed' })
    },
  }
}

export function sponsorPlan(enabled: boolean): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  return {
    id: b.id,
    title: enabled ? 'Enable gas sponsorship' : 'Disable gas sponsorship',
    summary: enabled ? 'Paymaster covers network fees' : 'Fees paid from the vault in SOL (up to 0.00005 SOL per action)',
    feePayer: b.feePayer,
    risks: [],
    logKind: 'sponsor',
    instructions: [b.pre, executeIx(a, 'set_fee_mode', [], { mode: enabled ? 'auto' : 'vault' })],
    // "auto": the paymaster pays, and the vault only when sponsorship runs out. "vault": the vault always pays.
    action: () => ({ type: 'set_fee_mode', mode: enabled ? 'auto' : 'vault' }),
    apply: () => {
      setState((st) => ({ ...st, sponsor: { ...st.sponsor, enabled } }))
      log({ kind: 'sponsor', title: enabled ? 'Sponsorship on' : 'Sponsorship off', status: 'signed' })
    },
  }
}

export function addSignerPlan(label: string, publicKey: string, kind: 'webauthn' | 'browser', credentialId?: string): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  return {
    id: b.id,
    title: 'Add signer',
    summary: `${label} · ${kind === 'browser' ? 'browser key' : 'passkey'}`,
    feePayer: b.feePayer,
    risks: [{ level: 'info', text: 'Either signer can approve transactions. Remove the old one if a device is lost.' }],
    logKind: 'guardian',
    instructions: [b.pre, executeIx(a, 'add_signer', [], { pubkey: short(publicKey, 8), kind })],
    action: () => ({ type: 'add_signer', publicKey: fromB64(publicKey), kind, rpIdHash: sha256(enc.encode(location.hostname)) }),
    newCredentialId: credentialId,
    apply: () => log({ kind: 'guardian', title: `Signer added: ${label}`, status: 'signed' }),
  }
}

export function emailGuardianPlan(email: string, guardian: string): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  return {
    id: b.id,
    title: 'Add email guardian',
    summary: email,
    feePayer: b.feePayer,
    risks: [{ level: 'info', text: 'Klyro’s server key approves a recovery only after a code sent to this email, then the timelock runs.' }],
    logKind: 'guardian',
    instructions: [b.pre, executeIx(a, 'add_guardian', [{ label: 'guardian', key: guardian }], { label: 'Email', email })],
    action: (me) => recoveryAction(me, [...me.recovery.guardians.filter((x) => x !== guardian), guardian], Math.max(1, s.threshold), s.timelockHours),
    apply: () => {
      setState((st) => ({
        ...st,
        guardians: [...st.guardians.filter((g) => g.address !== guardian), { id: uid(), label: `Email · ${email}`, address: guardian, addedAt: Date.now() }],
        email: st.email ? { ...st.email, guardian } : st.email,
      }))
      log({ kind: 'guardian', title: 'Email guardian added', detail: email, status: 'signed' })
    },
  }
}

export function stakePlan(votePubkey: string, amountSol: number, balanceLamports: number | null): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  const risks: Risk[] = []
  if (!(amountSol > 0)) risks.push({ level: 'block', text: 'Amount must be greater than zero.' })
  if (balanceLamports !== null && amountSol * LAMPORTS_PER_SOL > balanceLamports) risks.push({ level: 'block', text: `Balance is ${fmtSol(balanceLamports)} SOL.` })
  risks.push({ level: 'info', text: 'Stake activates at the next epoch. Unstaking takes one epoch to cool down.' })
  return {
    id: b.id,
    title: `Stake ${amountSol} SOL`,
    summary: `Delegate to ${short(votePubkey, 6)}`,
    feePayer: b.feePayer,
    risks,
    logKind: 'transfer',
    instructions: [
      b.pre,
      executeIx(a, 'execute', [{ label: 'vote_account', key: votePubkey }, { label: 'stake_program', key: 'Stake11111111111111111111111111111111111111' }], {
        inner: 'stake::initialize + delegate',
        lamports: Math.round(amountSol * LAMPORTS_PER_SOL),
      }),
    ],
    apply: () => log({ kind: 'transfer', title: `Staked ${amountSol} SOL`, detail: `0 SOL to ${short(votePubkey, 6)}`, status: 'signed', ref: votePubkey }),
  }
}

export const blocked = (p: Plan) => p.risks.some((r) => r.level === 'block')
export { knownPrograms }

/** set_recovery with a full guardian set; threshold clamped to the set, timelock in hours. */
function recoveryAction(_me: Me, guardians: string[], threshold: number, timelockHours: number): Action {
  const t = guardians.length ? Math.min(Math.max(1, threshold), guardians.length) : 0
  return { type: 'set_recovery', guardians, threshold: t, timelockSecs: Math.round(timelockHours * 3600) }
}

/** Owner cancels a pending guardian recovery (passkey-signed cancel_recovery). */
export function cancelRecoveryPlan(r: { id: string; newSigner: { publicKey: string }; epoch: number; approvals: number; threshold: number }): Plan {
  const s = getState()
  const a = s.account!
  const b = base(s, a)
  return {
    id: b.id,
    title: 'Cancel recovery',
    summary: `Request ${r.id.slice(0, 8)} · ${r.approvals}/${r.threshold} approvals`,
    feePayer: b.feePayer,
    risks: [{ level: 'info', text: 'Stops this recovery. Your current passkeys keep control of the account.' }],
    logKind: 'recovery',
    instructions: [b.pre, executeIx(a, 'cancel_recovery', [], { request: r.id.slice(0, 8), epoch: r.epoch })],
    action: () => ({ type: 'cancel_recovery', newPublicKey: fromB64url(r.newSigner.publicKey), epoch: r.epoch }),
    apply: () => log({ kind: 'recovery', title: 'Recovery cancelled by owner', detail: r.id.slice(0, 8), status: 'signed' }),
  }
}
