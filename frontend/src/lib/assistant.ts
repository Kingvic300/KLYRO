/** Calls the in-app helper on the server. */
import { API_URL } from './api'
import { StellarError, stellarToken } from './stellar'

export type Turn = { role: 'user' | 'assistant'; content: string }

/** Asks Klyro's helper (POST /v1/stellar/assistant). Sends the last few turns so follow-ups make sense. */
export async function askAssistant(turns: Turn[]): Promise<string> {
  if (!API_URL) throw new StellarError('This deployment has no Klyro server configured.', 'not_configured', 503)
  const token = stellarToken()
  if (!token) throw new StellarError('Sign in with your fingerprint or face first.', 'unauthorized', 401)
  const res = await fetch(`${API_URL.replace(/\/$/, '')}/v1/stellar/assistant`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ messages: turns.slice(-12).map((t) => ({ role: t.role, content: t.content.slice(0, 1000) })) }),
    signal: AbortSignal.timeout(40_000),
  }).catch(() => {
    throw new StellarError('Could not reach the Klyro server.', 'unreachable', 502)
  })
  const j = (await res.json().catch(() => null)) as { reply?: string; error?: string; code?: string } | null
  if (!res.ok || !j?.reply) throw new StellarError(j?.error ?? 'The assistant could not answer just now.', j?.code ?? 'error', res.status)
  return j.reply
}
