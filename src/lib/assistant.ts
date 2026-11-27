import { isBase58Address } from './bytes'
import {
  addGuardianPlan,
  policyPlan,
  revokeSessionPlan,
  sessionPlan,
  sponsorPlan,
  transferPlan,
  type Holdings,
  type Plan,
} from './plan'
import { getState } from './store'
import { SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, fmtUsd, newSessionKey } from './solana'

export type Reply =
  | { kind: 'plan'; text: string; plan: Plan }
  | { kind: 'text'; text: string }

const ADDR = /([1-9A-HJ-NP-Za-km-z]{32,44})/
const NUM = /(\d+(?:\.\d+)?)/

function resolveRecipient(input: string): string | null {
  const m = input.match(ADDR)
  if (m && isBase58Address(m[1])) return m[1]
  const s = getState()
  const lower = input.toLowerCase()
  const g = s.guardians.find((x) => lower.includes(x.label.toLowerCase()))
  return g?.address ?? null
}

function durationHours(input: string): number {
  const m = input.match(/(\d+)\s*(minute|min|hour|hr|h|day|d|week|w)s?\b/i)
  if (!m) return 24
  const n = Number(m[1])
  const u = m[2].toLowerCase()
  if (u.startsWith('m')) return Math.max(1, Math.ceil(n / 60))
  if (u.startsWith('d')) return n * 24
  if (u.startsWith('w')) return n * 24 * 7
  return n
}

/**
 * Deterministic intent parser. It runs fully on-device and only prepares
 * instructions; nothing is signed without the passkey prompt.
 * Swap in an LLM endpoint by returning the same Plan objects.
 */
export function interpret(input: string, h: Holdings): Reply {
  const t = input.trim()
  const l = t.toLowerCase()
  const s = getState()

  if (/^(help|\?|what can you do)/.test(l))
    return {
      kind: 'text',
      text:
        'Try: “send 20 USDC to <address>”, “pay Mum 5 usdc”, “add guardian <address> as Laptop”, ' +
        '“give Tensor a session key for 25 USDC for 2 days”, “revoke all sessions”, ' +
        '“set daily limit to 300 USDC”, “turn off sponsorship”, “what’s my balance”.',
    }

  if (/balance|how much/.test(l)) {
    if (h.usdc === null) return { kind: 'text', text: 'Balance is still loading from devnet.' }
    const solUsd = h.lamports !== null && h.price !== null ? (h.lamports / 1e9) * h.price : 0
    return {
      kind: 'text',
      text: `You have ${fmtUsd(h.usdc + solUsd)} USDC in total: ${fmtUsd(h.usdc)} USDC, plus ${((h.lamports ?? 0) / 1e9).toFixed(4)} SOL worth about ${fmtUsd(solUsd)} USDC.`,
    }
  }

  if (/\b(send|pay|transfer|move)\b/.test(l)) {
    const asset = /\bsol\b|◎/.test(l) ? 'SOL' : 'USDC'
    const amt = l.match(new RegExp('\\$?' + NUM.source))?.[1]
    const to = resolveRecipient(t)
    if (!amt) return { kind: 'text', text: 'How much? For example “send 20 USDC to …”.' }
    if (!to) return { kind: 'text', text: 'I need a recipient: a Solana address or the name of one of your guardians.' }
    const memo = t.match(/(?:for|memo)\s+["“]?([^"”]+)["”]?$/i)?.[1]
    const plan = transferPlan(to, Number(amt), asset, h, memo && !ADDR.test(memo) ? memo : undefined)
    return { kind: 'plan', text: `Prepared a transfer. ${plan.instructions.length} instructions, fee ${plan.feePayer.sponsored ? 'sponsored' : 'from vault'}.`, plan }
  }

  if (/guardian/.test(l) && /\b(add|new|make)\b/.test(l)) {
    const addr = t.match(ADDR)?.[1]
    if (!addr || !isBase58Address(addr)) return { kind: 'text', text: 'Give the guardian’s Solana address.' }
    const label = t.match(/\bas\s+["“]?([\w\s'-]{1,24})["”]?$/i)?.[1]?.trim() ?? `Guardian ${s.guardians.length + 1}`
    return { kind: 'plan', text: `Adding ${label} as a recovery guardian.`, plan: addGuardianPlan(label, addr) }
  }

  if (/session/.test(l) && /\b(revoke|kill|end|remove|cancel)\b/.test(l)) {
    const live = s.sessions.filter((x) => !x.revokedAt && x.expiresAt > Date.now())
    if (!live.length) return { kind: 'text', text: 'No active session keys.' }
    const target = /\ball\b/.test(l) ? live[0] : live.find((x) => l.includes(x.label.toLowerCase())) ?? null
    if (!target) return { kind: 'text', text: `Which one? Active: ${live.map((x) => x.label).join(', ')}.` }
    const more = /\ball\b/.test(l) && live.length > 1 ? ` Approve each in turn; ${live.length - 1} more after this.` : ''
    return { kind: 'plan', text: `Revoking ${target.label}.${more}`, plan: revokeSessionPlan(target.id) }
  }

  if (/session/.test(l)) {
    const limit = Number(l.match(new RegExp(NUM.source + '\\s*(usdc|\\$|dollars?)'))?.[1] ?? l.match(new RegExp('\\$' + NUM.source))?.[1] ?? 25)
    const hours = durationHours(l)
    const app = t.match(/(?:for|give)\s+([A-Z][\w.-]+)/)?.[1] ?? 'dApp session'
    const programs = /token|spl|usdc/.test(l) ? [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] : [SYSTEM_PROGRAM_ID]
    const key = newSessionKey()
    return {
      kind: 'plan',
      text: `New ed25519 session key generated on this device for ${app}.`,
      plan: sessionPlan(app, key, limit, hours, programs),
    }
  }

  if (/limit/.test(l)) {
    const n = Number(l.match(NUM)?.[1])
    if (!n) return { kind: 'text', text: 'What should the limit be, in USDC?' }
    const next = /per|each|transaction|tx/.test(l)
      ? { ...s.policy, perTxLimit: n }
      : { ...s.policy, dailyLimit: n }
    return { kind: 'plan', text: 'Policy change prepared.', plan: policyPlan(next) }
  }

  if (/sponsor|gas|fee/.test(l)) {
    const on = !/\b(off|disable|stop|no)\b/.test(l)
    return { kind: 'plan', text: on ? 'Fees will be covered by the paymaster.' : 'Fees will come from your vault.', plan: sponsorPlan(on) }
  }

  return {
    kind: 'text',
    text: 'I couldn’t map that to a wallet action. Type “help” for examples.',
  }
}
