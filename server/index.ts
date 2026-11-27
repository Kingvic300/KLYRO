/**
 * Klyro server. Holds every secret the browser must never see.
 *
 *   GET  /health          which features this deployment has keys for
 *   POST /assistant/chat  Groq chat completions with Klyro's tools (GROQ_API_KEY)
 *   /ngn/*, /offramp/*    Linq naira rails (LINQ_API_KEY) — not wired yet
 *   /auth/email/*         email codes (an email provider key) — not wired yet
 *
 * Every error answers { error, code } so the client can switch on `code`.
 */
import { serve } from '@hono/node-server'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { mountMockFlows, mountMockNaira } from './mock-naira'
import { verifyApproval } from '../packages/sdk/dist/server.js'

const env = process.env
const PORT = Number(env.PORT ?? 8787)
const GROQ_KEY = env.GROQ_API_KEY
const GROQ_MODEL = env.GROQ_MODEL ?? 'llama-3.3-70b-versatile'
const ALLOWED_MODELS = new Set((env.GROQ_MODELS ?? GROQ_MODEL).split(',').map((m) => m.trim()))
/** MOCK=1: simulate every flow that needs mainnet, a deployed program or a provider. Never with real keys. */
const MOCK = env.MOCK === '1'
const NAIRA_MOCK = (MOCK || env.NAIRA_MOCK === '1') && !env.LINQ_API_KEY
const EMAIL_MOCK = MOCK && !env.EMAIL_API_KEY
const ORIGINS = (env.CORS_ALLOWED_ORIGINS ?? 'http://localhost:5180').split(',').map((o) => o.trim())

const app = new Hono()

const fail = (c: Context, status: number, code: string, error: string, extra: Record<string, unknown> = {}) =>
  c.json({ error, code, ...extra }, status as 400)

app.use(
  '*',
  cors({
    origin: (origin) => (ORIGINS.includes(origin) ? origin : null),
    allowMethods: ['GET', 'POST'],
    allowHeaders: ['content-type', 'x-network'],
    maxAge: 600,
  }),
)

// Requests from browsers on other origins never reach a handler.
app.use('*', async (c, next) => {
  const origin = c.req.header('origin')
  if (origin && !ORIGINS.includes(origin)) return fail(c, 403, 'origin_not_allowed', 'This origin may not call the Klyro server.')
  await next()
  c.header('Cache-Control', 'no-store')
})

/* ---------------------------------------------------------------- rate limit */

const hits = new Map<string, { n: number; reset: number }>()
function limited(key: string, max: number, windowMs: number) {
  const now = Date.now()
  const h = hits.get(key)
  if (!h || h.reset < now) {
    hits.set(key, { n: 1, reset: now + windowMs })
    return null
  }
  h.n++
  return h.n > max ? Math.ceil((h.reset - now) / 1000) : null
}
const ip = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0].trim() ?? c.env?.incoming?.socket?.remoteAddress ?? 'local'

/* ---------------------------------------------------------------- health */

app.get('/health', (c) =>
  c.json({
    ok: true,
    features: { assistant: !!GROQ_KEY, linq: !!env.LINQ_API_KEY || NAIRA_MOCK, email: !!env.EMAIL_API_KEY || EMAIL_MOCK, relay: MOCK, swap: MOCK },
    mock: { naira: NAIRA_MOCK, email: EMAIL_MOCK, relay: MOCK, swap: MOCK },
    model: GROQ_KEY ? GROQ_MODEL : null,
  }),
)

/* ---------------------------------------------------------------- assistant */

interface ChatBody {
  messages?: { role: string; content: string }[]
  tools?: unknown[]
  model?: string
  temperature?: number
  tool_choice?: unknown
}

app.post('/assistant/chat', async (c) => {
  if (!GROQ_KEY) return fail(c, 503, 'not_configured', 'The assistant is not configured on this server (GROQ_API_KEY).')
  const wait = limited(`chat:${ip(c)}`, 20, 60_000)
  if (wait) return fail(c, 429, 'veil_rate_limited', 'Too many assistant requests. Wait a moment.', { retryAfterSeconds: wait })

  let body: ChatBody
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid_request', 'Body must be JSON.')
  }
  const msgs = body.messages
  if (!Array.isArray(msgs) || msgs.length === 0 || msgs.length > 20) return fail(c, 400, 'invalid_request', 'messages must be a list of 1 to 20 items.')
  for (const m of msgs) {
    if (!['system', 'user', 'assistant'].includes(m?.role) || typeof m?.content !== 'string' || m.content.length > 4000)
      return fail(c, 400, 'invalid_request', 'Each message needs a role and text under 4000 characters.')
  }
  if (body.tools && (!Array.isArray(body.tools) || body.tools.length > 12)) return fail(c, 400, 'invalid_request', 'Too many tools.')
  const model = body.model && ALLOWED_MODELS.has(body.model) ? body.model : GROQ_MODEL

  const ctl = AbortSignal.timeout(30_000)
  let res: Response
  try {
    res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${GROQ_KEY}` },
      body: JSON.stringify({
        model,
        messages: msgs,
        tools: body.tools,
        tool_choice: body.tools ? (body.tool_choice ?? 'auto') : undefined,
        temperature: Math.min(Math.max(Number(body.temperature ?? 0.1), 0), 1),
        max_tokens: 600,
      }),
      signal: ctl,
    })
  } catch (e) {
    const timeout = e instanceof Error && e.name === 'TimeoutError'
    return fail(c, timeout ? 504 : 502, timeout ? 'provider_timeout' : 'provider_unreachable', timeout ? 'Groq did not answer in time.' : 'Could not reach Groq.')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = data?.error?.message ?? `Groq returned ${res.status}`
    if (res.status === 429) return fail(c, 429, 'rate_limited', message, { retryAfterSeconds: Number(res.headers.get('retry-after')) || undefined })
    return fail(c, res.status >= 500 ? 502 : res.status, res.status >= 500 ? 'provider_error' : 'provider_rejected', message)
  }
  // Only the parts the client needs. Never echo provider headers or keys.
  const choice = data?.choices?.[0]?.message ?? {}
  return c.json({ choices: [{ message: { content: choice.content ?? '', tool_calls: choice.tool_calls ?? [] } }], model })
})

/* ---------------------------------------------------------------- not wired yet */

if (NAIRA_MOCK) mountMockNaira(app)
if (MOCK) mountMockFlows(app, { origins: ORIGINS, verifyApproval: verifyApproval as never })
for (const path of ['/ngn/*', '/offramp/*']) {
  app.all(path, (c) => fail(c, 503, 'not_configured', 'Naira rails are not configured on this deployment.'))
}
app.all('/auth/email/*', (c) => fail(c, 503, 'not_configured', 'Email is not configured on this deployment.'))
app.all('/guardians/*', (c) => fail(c, 503, 'not_configured', 'The email guardian is not configured on this deployment.'))
app.notFound((c) => fail(c, 404, 'not_found', 'No such route.'))
app.onError((err, c) => {
  console.error(err)
  return fail(c, 500, 'internal_error', 'Something failed on the server.')
})

serve({ fetch: app.fetch, port: PORT, hostname: env.HOST ?? '127.0.0.1' }, (i) => {
  console.log(`klyro server on http://${i.address}:${i.port}  assistant=${GROQ_KEY ? GROQ_MODEL : 'off'}  linq=${env.LINQ_API_KEY ? 'on' : NAIRA_MOCK ? 'MOCK' : 'off'}  mock=${MOCK ? 'ON (no real money moves)' : 'off'}`)
})
