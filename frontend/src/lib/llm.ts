/**
 * Transaction assistant on Groq (OpenAI-compatible chat completions with tool calls).
 *
 * The model only chooses an action and its arguments. Klyro builds the
 * instructions with the same plan builders and risk checks as the forms, and
 * nothing is signed until the user approves with their passkey or PIN.
 *
 * The Groq key lives only on the Klyro server (backend/index.ts), which proxies
 * POST {VITE_KLYRO_API}/assistant/chat to Groq. The browser never sees it.
 */
import { API_URL, ApiError, apiConfigured } from './api'
import { isBase58Address } from './bytes'
import {
  addGuardianPlan,
  policyPlan,
  revokeSessionPlan,
  sessionPlan,
  sponsorPlan,
  transferPlan,
  type Holdings,
} from './plan'
import { SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, fmtUsd, newSessionKey } from './solana'
import { getState } from './store'
import type { Reply } from './assistant'

export const llmAvailable = () => apiConfigured('assistant')

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

const tools = [
  {
    type: 'function',
    function: {
      name: 'transfer',
      description: 'Send USDC or SOL from the wallet to a Solana address, a saved contact or a guardian.',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'Base58 Solana address, or the exact name of a contact or guardian.' },
          amount: { type: 'number', description: 'Amount in the chosen asset.' },
          asset: { type: 'string', enum: ['USDC', 'SOL'], description: 'Default USDC unless the user says SOL.' },
          memo: { type: 'string', description: 'Optional short note.' },
        },
        required: ['to', 'amount', 'asset'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_guardian',
      description: 'Add a recovery guardian by Solana address.',
      parameters: { type: 'object', properties: { address: { type: 'string' }, label: { type: 'string' } }, required: ['address'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_session',
      description: 'Give an app a temporary session key with a USDC spend limit.',
      parameters: {
        type: 'object',
        properties: {
          app: { type: 'string' },
          limit_usdc: { type: 'number' },
          hours: { type: 'number' },
          tokens: { type: 'boolean', description: 'True if the app needs to move SPL tokens such as USDC.' },
        },
        required: ['app', 'limit_usdc', 'hours'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'revoke_session',
      description: 'Revoke an active session key by app name.',
      parameters: { type: 'object', properties: { app: { type: 'string' } }, required: ['app'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_limits',
      description: 'Change spending limits, in USDC. Omit a field to keep it.',
      parameters: { type: 'object', properties: { per_transfer_usdc: { type: 'number' }, daily_usdc: { type: 'number' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_sponsorship',
      description: 'Turn gas sponsorship on or off.',
      parameters: { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] },
    },
  },
]

function context(h: Holdings) {
  const s = getState()
  const solUsd = h.lamports !== null && h.price !== null ? (h.lamports / 1e9) * h.price : null
  return [
    'You are the Klyro wallet assistant on Solana devnet. Amounts are in USDC unless the user says SOL.',
    'Use a tool when the user wants an action. You only prepare it; the user reviews it and signs with a passkey. Never claim anything was sent.',
    'For questions, answer in one or two plain sentences. If a needed detail is missing, ask for it instead of guessing an address.',
    `Balances: ${h.usdc === null ? 'loading' : fmtUsd(h.usdc)} USDC, ${h.lamports === null ? 'loading' : (h.lamports / 1e9).toFixed(4)} SOL${solUsd !== null ? ` (≈ ${fmtUsd(solUsd)} USDC)` : ''}.`,
    `Limits: ${s.policy.perTxLimit} USDC per transfer, ${s.policy.dailyLimit} USDC per day. Fees ${s.sponsor.enabled ? 'sponsored' : 'paid in SOL'}.`,
    `Contacts: ${s.contacts.map((c) => `${c.name}=${c.address}`).join('; ') || 'none'}.`,
    `Guardians: ${s.guardians.map((g) => `${g.label}=${g.address}`).join('; ') || 'none'}.`,
    `Active sessions: ${s.sessions.filter((x) => !x.revokedAt && x.expiresAt > Date.now()).map((x) => x.label).join(', ') || 'none'}.`,
  ].join('\n')
}

function resolve(to: string): string | null {
  const t = to.trim()
  if (isBase58Address(t)) return t
  const s = getState()
  const l = t.toLowerCase()
  return s.contacts.find((c) => c.name.toLowerCase() === l)?.address ?? s.guardians.find((g) => g.label.toLowerCase() === l)?.address ?? null
}

type ToolCall = { function: { name: string; arguments: string } }

function toReply(call: ToolCall, h: Holdings, text: string): Reply {
  let a: Record<string, unknown>
  try {
    a = JSON.parse(call.function.arguments || '{}')
  } catch {
    return { kind: 'text', text: 'I couldn’t read that request. Try rephrasing it.' }
  }
  const s = getState()
  switch (call.function.name) {
    case 'transfer': {
      const to = resolve(String(a.to ?? ''))
      if (!to) return { kind: 'text', text: `I don’t have an address for “${a.to}”. Paste the Solana address or save it as a contact first.` }
      const asset = a.asset === 'SOL' ? 'SOL' : 'USDC'
      return { kind: 'plan', text: text || 'Here is the transfer for you to review.', plan: transferPlan(to, Number(a.amount), asset, h, a.memo ? String(a.memo) : undefined) }
    }
    case 'add_guardian': {
      const addr = String(a.address ?? '')
      if (!isBase58Address(addr)) return { kind: 'text', text: 'That isn’t a valid Solana address.' }
      return { kind: 'plan', text: text || 'Adding a recovery guardian.', plan: addGuardianPlan(String(a.label ?? `Guardian ${s.guardians.length + 1}`), addr) }
    }
    case 'create_session': {
      const programs = a.tokens ? [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] : [SYSTEM_PROGRAM_ID]
      return { kind: 'plan', text: text || 'A new session key, made on this device.', plan: sessionPlan(String(a.app ?? 'App'), newSessionKey(), Number(a.limit_usdc ?? 25), Number(a.hours ?? 24), programs) }
    }
    case 'revoke_session': {
      const want = String(a.app ?? '').toLowerCase()
      const k = s.sessions.find((x) => !x.revokedAt && x.expiresAt > Date.now() && x.label.toLowerCase() === want)
      if (!k) return { kind: 'text', text: `No active session for “${a.app}”.` }
      return { kind: 'plan', text: text || `Revoking ${k.label}.`, plan: revokeSessionPlan(k.id) }
    }
    case 'set_limits':
      return {
        kind: 'plan',
        text: text || 'New spending limits to review.',
        plan: policyPlan({
          ...s.policy,
          perTxLimit: a.per_transfer_usdc != null ? Number(a.per_transfer_usdc) : s.policy.perTxLimit,
          dailyLimit: a.daily_usdc != null ? Number(a.daily_usdc) : s.policy.dailyLimit,
        }),
      }
    case 'set_sponsorship':
      return { kind: 'plan', text: text || 'Fee setting to review.', plan: sponsorPlan(!!a.enabled) }
    default:
      return { kind: 'text', text: 'I can’t do that from here yet.' }
  }
}

export async function askGroq(input: string, history: ChatTurn[], h: Holdings): Promise<Reply> {
  const body = {
    temperature: 0.1,
    tool_choice: 'auto',
    tools,
    messages: [{ role: 'system', content: context(h) }, ...history.slice(-8), { role: 'user', content: input }],
  }
  const res = await fetch(API_URL!.replace(/\/$/, '') + '/assistant/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(35_000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(data.error ?? `Assistant request failed (${res.status})`, data.code ?? 'internal_error', res.status, data.retryAfterSeconds)
  const msg = data?.choices?.[0]?.message
  const text: string = (msg?.content ?? '').trim()
  const call: ToolCall | undefined = msg?.tool_calls?.[0]
  if (call) return toReply(call, h, text)
  return { kind: 'text', text: text || 'I didn’t get that. Try rephrasing.' }
}
