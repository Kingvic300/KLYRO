/**
 * Bridge to the Klyro server's /v1 API (through @klyro/sdk's KlyroClient).
 *
 * - Sessions live in sessionStorage, so closing the tab signs out, like the wallet lock.
 * - Every money action is a KLYRO_V1 message signed by the passkey and relayed; nothing here
 *   can move funds without that signature, and the program checks it again on-chain.
 * - When the server is unreachable, a signed request is kept in a local queue and retried until
 *   it expires (the same idempotency key, so it can never run twice).
 */
import { KlyroApiError, KlyroClient, type Session, type WireAssertion } from '@klyro/sdk'
import { loginChallenge } from '@klyro/sdk/login'
import { encodeCreateMessage, encodeInitRecoveryMessage, type Action, type Policy } from '@klyro/sdk/protocol'
import { API_URL, loadFeatures } from './api'
import { fromB64, fromB64url, sha256, toB64, toB64url } from './bytes'
import { discoverAssertion, signChallenge, signWithPasskey, verifyAssertion, type Assertion, type PasskeyRecord } from './passkey'
import { setUsdcMint } from './solana'

export const NETWORK = (import.meta.env.VITE_KLYRO_NETWORK as 'devnet' | 'mainnet' | undefined) ?? 'devnet'
const SESSION_KEY = 'klyro.apiSession'
const QUEUE_KEY = 'klyro.relayQueue'

function loadSession(): Session | undefined {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}
function saveSession(s?: Session) {
  try {
    if (s) sessionStorage.setItem(SESSION_KEY, JSON.stringify(s))
    else sessionStorage.removeItem(SESSION_KEY)
  } catch {
    /* ignore */
  }
}

export const client: KlyroClient | null = API_URL ? new KlyroClient({ apiUrl: API_URL, network: NETWORK, session: loadSession() }) : null

export interface Protocol {
  programId: string
  chainId: number
  rpId: string
  usdcMint: string | null
}
let protocol: Promise<Protocol> | null = null
export function getProtocol(): Promise<Protocol> {
  if (!client) return Promise.reject(new KlyroApiError('No Klyro server configured.', 'not_configured', 503))
  // A server with no Solana network has no protocol to read: asking only drew a 400 on every page load.
  protocol ??= loadFeatures().then((f) => {
    if (!f.accounts) throw new KlyroApiError('This server has no Solana accounts.', 'not_configured', 400)
    return client!.protocol().then((p) => {
      if (p.usdcMint) setUsdcMint(p.usdcMint)
      return p
    })
  })
  return protocol
}

/** True when the server can create accounts and relay right now (from GET /health). */
export async function relayReady() {
  const f = (await loadFeatures()) as unknown as Record<string, boolean>
  return !!client && !!f.relay && !!f.accounts
}

const wire = (a: Assertion): WireAssertion => ({ credentialId: a.credentialId, authenticatorData: toB64url(a.authenticatorData), clientDataJSON: toB64url(a.clientDataJSON), signature: toB64url(a.signatureRaw) })
const signerFor = (rec: PasskeyRecord, pin?: string, unlocked?: CryptoKey) => ({
  publicKey: fromB64(rec.publicKey),
  credentialId: rec.credentialId,
  kind: rec.kind ?? 'webauthn',
  sign: async (challenge: Uint8Array) => wire(await signChallenge(rec, challenge, pin, unlocked)),
})

/** Default on-chain policy for a new account, from the app's USDC limits. */
export function policyFor(perTxUsd: number, dailyUsd: number, usdcMint: string): Policy {
  return { solPerTx: 2_000_000_000n, solDaily: 5_000_000_000n, tokenMint: usdcMint, tokenPerTx: BigInt(Math.round(perTxUsd * 1e6)), tokenDaily: BigInt(Math.round(dailyUsd * 1e6)) }
}

/** Creates the smart account on-chain (sponsored) for a new passkey and signs in. One more passkey prompt. */
export async function registerAccount(rec: PasskeyRecord, pin: string | undefined, limits: { perTx: number; daily: number }) {
  const p = await getProtocol()
  const out = await client!.createAccount(signerFor(rec, pin), policyFor(limits.perTx, limits.daily, p.usdcMint!))
  saveSession(client!.session)
  return out
}

/** New-device sign-in: pick any synced passkey; the server returns its account after verifying it. */
export async function lookupAccount() {
  const ch = await client!.request<{ challengeId: string; nonce?: string }>('POST', '/v1/auth/challenge', { purpose: 'lookup' }, { auth: false })
  // Sign sha256(KLYRO_LOGIN_V1 || nonce), computed here: never a raw value the server chose (T-1).
  if (!ch.nonce) throw new KlyroApiError('Sign-in is unavailable: update Klyro and try again.', 'unsupported', 400)
  const assertion = await discoverAssertion(loginChallenge(fromB64url(ch.nonce)))
  const out = await client!.request<{ account: { address: string; vault: string }; signer: { credentialId: string; kind: 'webauthn' | 'browser'; publicKey: string }; session: Session }>(
    'POST',
    '/v1/accounts/lookup',
    { challengeId: ch.challengeId, assertion },
    { auth: false },
  )
  client!.session = out.session
  saveSession(out.session)
  return out
}

/** A valid session for this signer: refresh it, or sign in again (one passkey/PIN prompt). */
export async function ensureSession(rec: PasskeyRecord, pin?: string) {
  if (!client) throw new KlyroApiError('No Klyro server configured.', 'not_configured', 503)
  const s = client.session
  if (s && Date.parse(s.accessExpiresAt) > Date.now() + 30_000) return
  if (s && Date.parse(s.refreshExpiresAt) > Date.now()) {
    try {
      await client.refresh()
      saveSession(client.session)
      return
    } catch {
      /* fall through to a fresh sign-in */
    }
  }
  await client.signIn(signerFor(rec, pin))
  saveSession(client.session)
}

/** A fresh server sign-in: the passkey (or PIN key) signs the server's challenge. One prompt. */
/** `unlocked`: a browser key already unwrapped with `pin`, so signing in does not derive it again. */
export async function serverSignIn(rec: PasskeyRecord, pin?: string, unlocked?: CryptoKey) {
  await client!.signIn(signerFor(rec, pin, unlocked))
  saveSession(client!.session)
}

export function signOutServer() {
  if (client?.session) client.request('POST', '/v1/auth/logout').catch(() => {})
  if (client) client.session = undefined
  saveSession()
}

export interface Me {
  address: string
  vault: string
  nonce: string
  chainId: number
  programId: string
  signers: { index: number; publicKey: string; kind: string; credentialId: string | null }[]
  policy: { solPerTx: string; solDaily: string; tokenMint: string; tokenPerTx: string; tokenDaily: string }
  recovery: { guardians: string[]; threshold: number; timelockSecs: number; epoch: number }
  feeMode: 'auto' | 'sponsored' | 'vault'
  sessionEpoch: number
}
/** Fee a vault-paying account signs per action: 2 signatures plus priority, under the program's 100,000 cap. */
export const VAULT_FEE = 50_000n
/** Actions the program lets through whatever the fee mode. */
const FEE_EXEMPT = new Set(['cancel_recovery', 'revoke_session', 'set_fee_mode'])
export const vaultFeeFor = (m: Me, a: Action) => (m.feeMode === 'vault' && !FEE_EXEMPT.has(a.type) ? VAULT_FEE : 0n)
export const me = () => client!.request<Me>('GET', '/v1/accounts/me')

/** Wire JSON for a KLYRO_V1 action (u64 values as decimal strings). */
export function toWire(a: Action, extra: { newCredentialId?: string } = {}): Record<string, unknown> {
  switch (a.type) {
    case 'transfer_sol':
      return { type: a.type, recipient: a.recipient, lamports: a.lamports.toString() }
    case 'transfer_token':
      return { type: a.type, recipient: a.recipient, mint: a.mint, amount: a.amount.toString(), decimals: a.decimals, tokenProgram: a.tokenProgram }
    case 'add_signer':
      return { type: a.type, publicKey: toB64url(a.publicKey), kind: a.kind, credentialId: extra.newCredentialId }
    case 'remove_signer':
      return { type: a.type, publicKey: toB64url(a.publicKey) }
    case 'set_policy':
      return { type: a.type, policy: Object.fromEntries(Object.entries(a.policy).map(([k, v]) => [k, String(v)])) }
    case 'set_recovery':
      return { type: a.type, guardians: a.guardians, threshold: a.threshold, timelockSecs: a.timelockSecs }
    case 'cancel_recovery':
      return { type: a.type, newPublicKey: toB64url(a.newPublicKey), epoch: a.epoch }
    case 'create_session':
      return { type: a.type, sessionKey: a.sessionKey, expiresAt: a.expiresAt.toString(), solLimit: a.solLimit.toString(), tokenLimit: a.tokenLimit.toString(), recipient: a.recipient ?? null }
    case 'revoke_session':
      return { type: a.type, sessionKey: a.sessionKey }
    case 'set_fee_mode':
      return { type: a.type, mode: a.mode }
  }
}

export interface SignedRelay {
  body: Record<string, unknown>
  assertion: Assertion
  expiresAt: number
}

/** Signs `action` with the passkey over the exact KLYRO_V1 message the program will rebuild. */
export async function signAction(rec: PasskeyRecord, pin: string | undefined, action: Action, extra: { newCredentialId?: string; vaultFee?: bigint } = {}): Promise<SignedRelay> {
  const vaultFee = extra.vaultFee ?? 0n
  const prep = await client!.prepare(action, { publicKey: fromB64(rec.publicKey), credentialId: rec.credentialId, kind: rec.kind ?? 'webauthn', sign: async () => ({}) as WireAssertion }, { vaultFee })
  const a = await signWithPasskey(rec, prep.message, pin)
  return {
    assertion: a,
    expiresAt: prep.expiresAt,
    body: { idempotencyKey: crypto.randomUUID(), nonce: prep.nonce, expiresAt: prep.expiresAt, vaultFee: vaultFee.toString(), action: toWire(action, extra), assertion: wire(a) },
  }
}

export { verifyAssertion }

export interface Job {
  id: string
  status: 'queued' | 'submitted' | 'confirmed' | 'failed'
  uncertain?: boolean
  signature: string | null
  error: string | null
  errorCode: string | null
  feeLamports: string | null
}

/** Submits a signed action. If the server is unreachable, keeps it in the local queue. */
export async function submit(s: SignedRelay): Promise<Job | { queued: true }> {
  try {
    return await client!.request<Job>('POST', '/v1/relay', s.body, { retries: 1 })
  } catch (e) {
    if (e instanceof KlyroApiError && (e.code === 'provider_unreachable' || e.status >= 502)) {
      const q = readQueue()
      q.push({ body: s.body, expiresAt: s.expiresAt })
      localStorage.setItem(QUEUE_KEY, JSON.stringify(q))
      return { queued: true }
    }
    throw e
  }
}

export async function waitFor(id: string, onUpdate?: (j: Job) => void, timeoutMs = 60_000): Promise<Job> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const j = await client!.request<Job>('GET', `/v1/relay/${id}`)
    onUpdate?.(j)
    if (j.status === 'confirmed' || j.status === 'failed' || Date.now() > end) return j
    await new Promise((r) => setTimeout(r, 1000))
  }
}

function readQueue(): { body: Record<string, unknown>; expiresAt: number }[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')
  } catch {
    return []
  }
}
export const queuedCount = () => readQueue().length

/** Retries queued signed actions (same idempotency key) until they are accepted or expire. */
export async function flushQueue() {
  if (!client?.session) return
  const keep: ReturnType<typeof readQueue> = []
  for (const item of readQueue()) {
    if (item.expiresAt * 1000 < Date.now()) continue
    try {
      await client.request('POST', '/v1/relay', item.body)
    } catch (e) {
      if (e instanceof KlyroApiError && (e.code === 'provider_unreachable' || e.status >= 502)) keep.push(item)
    }
  }
  localStorage.setItem(QUEUE_KEY, JSON.stringify(keep))
}

/* ---------------------------------------------------------------- data */

export interface ServerContact {
  id: string
  name: string
  chain: import('./stellar').ChainId
  address: string
  version: number
  paidBefore: boolean
  deleted: boolean
  nameOwnerChanged: { savedOwner: string; currentOwner: string } | null
  createdAt: string
}
export const contacts = {
  list: () => client!.request<{ contacts: ServerContact[]; cursor: string }>('GET', '/v1/contacts'),
  put: (id: string, c: { name: string; chain?: import('./stellar').ChainId; address: string; version?: number }) => client!.request<{ contact: ServerContact }>('PUT', `/v1/contacts/${id}`, c),
  remove: (id: string, version?: number) => client!.request('DELETE', `/v1/contacts/${id}${version ? `?version=${version}` : ''}`),
}

export interface ServerActivity {
  id: string
  kind: string
  signature: string
  at: string | null
  status: string
  detail: Record<string, unknown>
}
export const activity = () => client!.request<{ items: ServerActivity[]; nextCursor: string | null }>('GET', '/v1/activity?limit=50')

export const resolveName = (name: string) => client!.request<{ owner: string | null; registered: boolean; stale: boolean }>('GET', `/v1/names/${encodeURIComponent(name)}`)

/* ---------------------------------------------------------------- recovery */

/** Opens a guardian recovery for `account` with a brand-new signer (which must sign the request). */
export async function openRecovery(account: string, rec: PasskeyRecord, pin?: string) {
  const st = await client!.request<{ epoch: number; programId: string; chainId: number }>('GET', `/v1/recovery/state?account=${account}`, undefined, { auth: false })
  const expiresAt = Math.floor(Date.now() / 1000) + 300
  const msg = encodeInitRecoveryMessage({ chainId: st.chainId, programId: st.programId, smartAccount: account, newPublicKey: fromB64(rec.publicKey), kind: rec.kind ?? 'webauthn', epoch: st.epoch, expiresAt: BigInt(expiresAt) })
  const a = await signChallenge(rec, sha256(msg), pin)
  return client!.request<RecoveryView>('POST', '/v1/recovery', { account, newSigner: { publicKey: toB64url(fromB64(rec.publicKey)), kind: rec.kind ?? 'webauthn', credentialId: rec.credentialId }, expiresAt, assertion: wire(a) }, { auth: false })
}
export interface RecoveryView {
  id: string
  account: string
  status: 'pending' | 'executing' | 'executed' | 'cancelled' | 'stale'
  approvals: number
  threshold: number
  executableAt: string | null
  timelockSecs: number | null
  epoch: number
  newSigner: { publicKey: string; kind: string }
  guardians: { index: number; address: string; approved: boolean }[]
  approvalMessage: { text: string; base64: string } | null
}
export const getRecovery = (id: string) => client!.request<RecoveryView>('GET', `/v1/recovery/${id}`, undefined, { auth: false })
export const myRecoveries = () => client!.request<{ requests: RecoveryView[] }>('GET', '/v1/recovery')
/** A guardian approves with their Solana wallet's signMessage (Phantom, Solflare, …). */
export async function approveWithWallet(id: string, view: RecoveryView) {
  const w = (globalThis as { solana?: { connect(): Promise<{ publicKey: { toString(): string } }>; signMessage(m: Uint8Array, e?: string): Promise<{ signature: Uint8Array } | Uint8Array> } }).solana
  if (!w) throw new KlyroApiError('No Solana wallet found in this browser.', 'not_configured', 400)
  const { publicKey } = await w.connect()
  const msg = fromB64(view.approvalMessage!.base64)
  const out = await w.signMessage(msg, 'utf8')
  const sig = out instanceof Uint8Array ? out : out.signature
  return client!.request<RecoveryView>('POST', `/v1/recovery/${id}/approve`, { guardian: publicKey.toString(), signature: toB64(sig) }, { auth: false })
}

export { encodeCreateMessage }
