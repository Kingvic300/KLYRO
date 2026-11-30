/**
 * Transaction assistant on Groq (OpenAI-compatible chat completions with tool calls).
 *
 * The model only chooses an action and its arguments. Klyro builds the
 * instructions with the same plan builders and risk checks as the forms, and
 * nothing is signed until the user approves with their passkey or PIN.
 *
 * The Groq key lives only on the Klyro server, which proxies POST /v1/assistant/chat to Groq
 * with a server-written prompt and Klyro's tool allowlist. The browser never sees the key.
 */
import { ApiError, apiConfigured } from './api'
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
import { SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, newSessionKey } from './solana'
import { getState } from './store'
import type { Reply } from './assistant'

export const llmAvailable = () => apiConfigured('assistant')

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

function resolve(to: string): string | null {
  const t = to.trim()
  if (isBase58Address(t)) return t
  const s = getState()
  const l = t.toLowerCase()
  return s.contacts.find((c) => (c.chain ?? 'solana') === 'solana' && c.name.toLowerCase() === l)?.address ?? s.guardians.find((g) => g.label.toLowerCase() === l)?.address ?? null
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
  // The server writes the system prompt, picks the tools and builds minimal context from your
  // on-chain account (only contacts you name). The browser sends only the conversation.
  const { client, ensureSession } = await import('./backend')
  const acct = getState().account
  if (!client || !acct) throw new ApiError('No Klyro server configured.', 'not_configured', 503)
  await ensureSession(acct.passkey)
  let data: { choices?: { message?: { content?: string; tool_calls?: ToolCall[] } }[] }
  try {
    data = await client.request('POST', '/v1/assistant/chat', { messages: [...history.slice(-8), { role: 'user', content: input }] })
  } catch (e) {
    const x = e as { message: string; code?: string; status?: number; retryAfterSeconds?: number }
    throw new ApiError(x.message, x.code ?? 'internal_error', x.status ?? 500, x.retryAfterSeconds)
  }
  const msg = data?.choices?.[0]?.message
  const text: string = (msg?.content ?? '').trim()
  const call: ToolCall | undefined = msg?.tool_calls?.[0]
  if (call) return toReply(call, h, text)
  return { kind: 'text', text: text || 'I didn’t get that. Try rephrasing.' }
}
