/** OpenAPI 3.1 document for /v1, with request bodies generated from the same zod schemas the routes validate with. */
import { z } from 'zod'
import { relaySchema } from '../service/relayer/relayer'
import { createSchema } from '../service/accounts.service'
import { assertionSchema } from '../dtos/common.dto'

const js = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>
const Error = { type: 'object', required: ['error', 'code'], properties: { error: { type: 'string' }, code: { type: 'string' }, retryAfterSeconds: { type: 'integer' } } }
const signIn = z.object({ challengeId: z.string(), purpose: z.enum(['session', 'lookup']).optional(), assertion: assertionSchema })

type Op = { summary: string; auth?: 'session' | 'appKey' | 'none' | 'guardian-signature' | 'linq-signature'; body?: Record<string, unknown>; tag: string }
const ops: Record<string, Record<string, Op>> = {
  '/health': { get: { summary: 'Features this deployment can serve now', tag: 'ops', auth: 'none' } },
  '/v1/health/ready': { get: { summary: 'Readiness: DB, Redis, RPC, program, paymaster', tag: 'ops', auth: 'none' } },
  '/v1/metrics': { get: { summary: 'Prometheus metrics (Bearer METRICS_TOKEN)', tag: 'ops' } },
  '/v1/openapi.json': { get: { summary: 'This document', tag: 'ops', auth: 'none' } },
  '/v1/protocol': { get: { summary: 'Program id, chain id, rpId, USDC mint for message building', tag: 'protocol', auth: 'none' } },
  '/v1/auth/challenge': { post: { summary: 'Single-use 5-minute challenge', tag: 'auth', auth: 'none', body: js(z.object({ purpose: z.enum(['session', 'register', 'lookup']), credentialId: z.string().optional() })) } },
  '/v1/auth/session': { post: { summary: 'Passkey sign-in', tag: 'auth', auth: 'none', body: js(signIn) }, get: { summary: 'Current session', tag: 'auth', auth: 'session' } },
  '/v1/auth/refresh': { post: { summary: 'Rotate refresh token (reuse revokes the family)', tag: 'auth', auth: 'none', body: js(z.object({ refreshToken: z.string() })) } },
  '/v1/auth/logout': { post: { summary: 'End this sign-in', tag: 'auth', auth: 'session' } },
  '/v1/auth/logout-all': { post: { summary: 'End every sign-in of the account', tag: 'auth', auth: 'session' } },
  '/v1/auth/email': { get: { summary: 'Email status', tag: 'email', auth: 'session' }, delete: { summary: 'Remove email (refused while an email guardian exists)', tag: 'email', auth: 'session' } },
  '/v1/auth/email/start': { post: { summary: 'Send a 6-digit code (3/hour)', tag: 'email', auth: 'session', body: js(z.object({ email: z.string() })) } },
  '/v1/auth/email/verify': { post: { summary: 'Verify the code (5 attempts, 10 min)', tag: 'email', auth: 'session', body: js(z.object({ email: z.string(), code: z.string() })) } },
  '/v1/guardians/email': { post: { summary: 'Create the email-guardian key (KMS)', tag: 'recovery', auth: 'session' }, delete: { summary: 'Forget the email-guardian key (only once off-chain)', tag: 'recovery', auth: 'session' } },
  '/v1/notifications/preferences': { get: { summary: 'Alert preferences', tag: 'email', auth: 'session' }, put: { summary: 'Update alert preferences', tag: 'email', auth: 'session' } },
  '/v1/accounts': { post: { summary: 'Bootstrap: create (sponsored) or adopt a smart account and sign in', tag: 'accounts', auth: 'none', body: js(createSchema) } },
  '/v1/accounts/lookup': { post: { summary: 'New-device sign-in with a discoverable passkey', tag: 'accounts', auth: 'none', body: js(signIn) }, get: { summary: 'Always 400 assertion_required', tag: 'accounts', auth: 'none' } },
  '/v1/accounts/me': { get: { summary: 'On-chain nonce, signers, policy', tag: 'accounts', auth: 'session' } },
  '/v1/account/export': { get: { summary: 'Export all off-chain data', tag: 'privacy', auth: 'session' } },
  '/v1/account/data': { delete: { summary: 'Delete contacts, email, preferences, sessions (?confirm=delete)', tag: 'privacy', auth: 'session' } },
  '/v1/relay': { post: { summary: 'Relay a passkey-signed KLYRO_V1 action', tag: 'relay', auth: 'session', body: js(relaySchema) } },
  '/v1/relay/{id}': { get: { summary: 'Relay job status', tag: 'relay', auth: 'session' } },
  '/v1/activity': { get: { summary: 'Activity feed (cursor)', tag: 'activity', auth: 'session' } },
  '/v1/contacts': { get: { summary: 'Contacts (?since= cursor sync with tombstones)', tag: 'contacts', auth: 'session' }, delete: { summary: 'Delete all (?confirm=all)', tag: 'contacts', auth: 'session' } },
  '/v1/contacts/{id}': { put: { summary: 'Create or update (version for concurrency)', tag: 'contacts', auth: 'session' }, delete: { summary: 'Delete (tombstone)', tag: 'contacts', auth: 'session' } },
  '/v1/contacts/export': { get: { summary: 'Export contacts', tag: 'contacts', auth: 'session' } },
  '/v1/names/{name}': { get: { summary: '.sol owner, 1 h cache', tag: 'names', auth: 'session' } },
  '/v1/price/sol': { get: { summary: 'SOL price, 60 s cache, stale-flagged', tag: 'names', auth: 'none' } },
  '/v1/recovery': { post: { summary: 'Open a recovery (new signer proves possession)', tag: 'recovery', auth: 'none' }, get: { summary: 'Own account recovery requests', tag: 'recovery', auth: 'session' } },
  '/v1/recovery/state': { get: { summary: 'Epoch, guardians, threshold, timelock (?account=)', tag: 'recovery', auth: 'none' } },
  '/v1/recovery/{id}': { get: { summary: 'Recovery status and approval message', tag: 'recovery', auth: 'none' } },
  '/v1/recovery/{id}/approve': { post: { summary: 'Guardian Ed25519 approval', tag: 'recovery', auth: 'guardian-signature', body: js(z.object({ guardian: z.string(), signature: z.string() })) } },
  '/v1/recovery/{id}/email/start': { post: { summary: 'Email guardian: send code', tag: 'recovery', auth: 'none' } },
  '/v1/recovery/{id}/email/approve': { post: { summary: 'Email guardian: approve with code', tag: 'recovery', auth: 'none', body: js(z.object({ code: z.string() })) } },
  '/v1/recovery/{id}/cancel': { post: { summary: 'Owner cancels (passkey-signed cancel_recovery)', tag: 'recovery', auth: 'session', body: js(relaySchema) } },
  '/v1/recovery/cancel-link/{token}': { get: { summary: 'Resolve an emailed cancel link (read-only)', tag: 'recovery', auth: 'none' } },
  '/v1/assistant/chat': { post: { summary: 'Groq assistant: proposes actions only', tag: 'assistant', auth: 'session' } },
  '/v1/sponsor/usage': { get: { summary: 'Sponsor usage (sponsor:read)', tag: 'sponsor', auth: 'appKey' } },
  '/v1/sponsor/policy': { get: { summary: 'Sponsor caps (sponsor:read)', tag: 'sponsor', auth: 'appKey' }, put: { summary: 'Set caps (sponsor:admin)', tag: 'sponsor', auth: 'appKey' } },
  '/v1/sponsor/keys': { get: { summary: 'List app keys (sponsor:admin)', tag: 'sponsor', auth: 'appKey' }, post: { summary: 'Create/rotate an app key (sponsor:admin)', tag: 'sponsor', auth: 'appKey' } },
  '/v1/sponsor/keys/{id}': { delete: { summary: 'Revoke an app key (sponsor:admin)', tag: 'sponsor', auth: 'appKey' } },
  '/v1/ngn/customers': { post: { summary: 'Naira: create customer (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/ngn/customers/me': { get: { summary: 'Naira: this account\'s customer record and NIN status (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/ngn/customers/verify': { post: { summary: 'Naira: NIN check, never stored (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/ngn/onramp/rate': { get: { summary: 'Naira: locked onramp quote with fee and limits; without amountUsdc, indicative terms only (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/ngn/onramp/orders': { post: { summary: 'Naira: onramp order to the vault USDC account (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/offramp/quote': { get: { summary: 'Naira: offramp quote with fee and limits; without amountUsdc, indicative terms only (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/offramp/banks/verify': { post: { summary: 'Naira: bank name check (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/offramp/orders': { post: { summary: 'Naira: offramp order (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/ngn/orders/{ref}': { get: { summary: 'Naira: order status by our reference (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/ngn/bills/catalog': { get: { summary: 'Naira: bills catalog (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/ngn/bills/orders': { post: { summary: 'Naira: pay a bill (DISABLED)', tag: 'naira', auth: 'session' } },
  '/v1/webhooks/linq': { post: { summary: 'Linq webhook, HMAC (provisional scheme; DISABLED)', tag: 'naira', auth: 'linq-signature' } },
}

export function openapi() {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const [path, methods] of Object.entries(ops)) {
    paths[path] = {}
    for (const [m, op] of Object.entries(methods)) {
      paths[path][m] = {
        summary: op.summary,
        tags: [op.tag],
        security: op.auth === 'session' ? [{ session: [] }] : op.auth === 'appKey' ? [{ appKey: [] }] : [],
        'x-klyro-auth': op.auth ?? 'bearer',
        parameters: [{ name: 'X-Network', in: 'header', schema: { type: 'string', enum: ['devnet', 'mainnet'], default: 'devnet' } }],
        ...(op.body ? { requestBody: { required: true, content: { 'application/json': { schema: op.body } } } } : {}),
        responses: { default: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
      }
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Klyro API', version: '1.0.0', description: 'Passkey smart-account wallet backend. Every response is Cache-Control: no-store. Errors are { error, code }.' },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: { session: { type: 'http', scheme: 'bearer' }, appKey: { type: 'apiKey', in: 'header', name: 'X-Klyro-App-Key' } },
      schemas: { Error },
    },
    paths,
  }
}
