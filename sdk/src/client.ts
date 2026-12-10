/**
 * KlyroClient: the same /v1 API the Klyro web app uses.
 *
 * Signing is always done by an AssertionSigner you provide: a browser passkey
 * (`passkeySigner`), a PIN-locked browser key, or your own WebAuthn integration. The SDK never
 * generates or stores signing keys on a server, and an app key (X-Klyro-App-Key) only selects
 * who sponsors fees; it never replaces the user's session or passkey signature.
 */
import { toB64url, fromB64url, sha256 } from './bytes.js'
import { signChallenge, type PasskeyRecord } from './passkey.js'
import { encodeActionMessage, encodeCreateMessage, encodeInitRecoveryMessage, type Action, type Policy } from './protocol.js'
import { loginChallenge } from './login.js'

export interface WireAssertion {
  credentialId: string
  authenticatorData: string
  clientDataJSON: string
  signature: string
}

/** Anything that can produce a WebAuthn assertion over a challenge with a P-256 key. */
export interface AssertionSigner {
  readonly publicKey: Uint8Array
  readonly credentialId: string
  readonly kind: 'webauthn' | 'browser'
  sign(challenge: Uint8Array): Promise<WireAssertion>
}

/** A browser passkey (or PIN-locked browser key) from `createPasskey` / `createBrowserKey`. */
export function passkeySigner(rec: PasskeyRecord, pin?: string): AssertionSigner {
  return {
    publicKey: fromB64(rec.publicKey),
    credentialId: rec.credentialId,
    kind: rec.kind ?? 'webauthn',
    async sign(challenge) {
      const a = await signChallenge(rec, challenge, pin)
      return { credentialId: a.credentialId, authenticatorData: toB64url(a.authenticatorData), clientDataJSON: toB64url(a.clientDataJSON), signature: toB64url(a.signatureRaw) }
    },
  }
}

function fromB64(s: string) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
}

export class KlyroApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'KlyroApiError'
  }
  get retryAfterSeconds() {
    return this.details.retryAfterSeconds as number | undefined
  }
}

export interface Session {
  accessToken: string
  refreshToken: string
  accessExpiresAt: string
  refreshExpiresAt: string
}

export interface RelayJob {
  id: string
  status: 'queued' | 'submitted' | 'confirmed' | 'failed'
  internalStatus: string
  uncertain?: boolean
  signature: string | null
  feeMode: 'sponsored' | 'vault'
  feeLamports: string | null
  error: string | null
  errorCode: string | null
}

export interface KlyroClientOptions {
  /** e.g. "https://app.example.com/api" or "http://127.0.0.1:8787" */
  apiUrl: string
  network?: 'devnet' | 'mainnet'
  /** Selects your sponsor for fees. Needs the "relay" scope to relay. */
  appKey?: string
  fetch?: typeof fetch
  session?: Session
}

const jsonAction = (a: Action): Record<string, unknown> => {
  switch (a.type) {
    case 'transfer_sol':
      return { type: a.type, recipient: a.recipient, lamports: a.lamports.toString() }
    case 'transfer_token':
      return { type: a.type, recipient: a.recipient, mint: a.mint, amount: a.amount.toString(), decimals: a.decimals, tokenProgram: a.tokenProgram }
    case 'add_signer':
      throw new KlyroApiError('Use relay(action, signer, { newCredentialId }) for add_signer.', 'invalid_request', 400)
    case 'remove_signer':
      return { type: a.type, publicKey: toB64url(a.publicKey) }
    case 'set_policy':
      return { type: a.type, policy: { solPerTx: a.policy.solPerTx.toString(), solDaily: a.policy.solDaily.toString(), tokenMint: a.policy.tokenMint, tokenPerTx: a.policy.tokenPerTx.toString(), tokenDaily: a.policy.tokenDaily.toString() } }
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

export class KlyroClient {
  session?: Session
  private readonly base: string
  private readonly f: typeof fetch
  constructor(private o: KlyroClientOptions) {
    this.base = o.apiUrl.replace(/\/$/, '')
    // Bound: browsers throw "Illegal invocation" when fetch is called as a method of another object.
    this.f = o.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.session = o.session
  }

  async request<T = any>(method: string, path: string, body?: unknown, opts: { auth?: boolean; retries?: number } = {}): Promise<T> {
    const headers: Record<string, string> = { 'x-network': this.o.network ?? 'devnet' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (opts.auth !== false && this.session) headers.authorization = `Bearer ${this.session.accessToken}`
    if (this.o.appKey) headers['x-klyro-app-key'] = this.o.appKey
    let lastErr: unknown
    for (let i = 0; i <= (opts.retries ?? 0); i++) {
      let res: Response
      try {
        res = await this.f(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
      } catch (e) {
        lastErr = new KlyroApiError('Could not reach the Klyro server.', 'provider_unreachable', 0)
        await new Promise((r) => setTimeout(r, 250 * 2 ** i))
        continue
      }
      const data = await res.json().catch(() => ({}))
      if (res.ok) return data as T
      const { error, code, ...rest } = data as Record<string, unknown>
      const err = new KlyroApiError(String(error ?? `Request failed (${res.status})`), String(code ?? 'internal_error'), res.status, rest)
      if (res.status >= 500 && i < (opts.retries ?? 0)) {
        lastErr = err
        await new Promise((r) => setTimeout(r, 250 * 2 ** i))
        continue
      }
      throw err
    }
    throw lastErr
  }

  protocol() {
    return this.request<{ network: string; programId: string; chainId: number; rpId: string; usdcMint: string | null }>('GET', '/v1/protocol', undefined, { auth: false })
  }

  private async challenge(purpose: 'session' | 'register' | 'lookup', credentialId?: string) {
    return this.request<{ challengeId: string; challenge: string; nonce?: string }>('POST', '/v1/auth/challenge', { purpose, credentialId }, { auth: false })
  }

  /** Creates (sponsored) the smart account for a brand-new signer and signs in. */
  async createAccount(signer: AssertionSigner, policy: Policy) {
    const p = await this.protocol()
    const ch = await this.challenge('register')
    const expiresAt = Math.floor(Date.now() / 1000) + 300
    const msg = encodeCreateMessage({ chainId: p.chainId, programId: p.programId, publicKey: signer.publicKey, kind: signer.kind, serverNonce: fromB64url(ch.challenge), expiresAt: BigInt(expiresAt), policy })
    const out = await this.request('POST', '/v1/accounts', {
      challengeId: ch.challengeId,
      publicKey: toB64url(signer.publicKey),
      kind: signer.kind,
      policy: { solPerTx: policy.solPerTx.toString(), solDaily: policy.solDaily.toString(), tokenMint: policy.tokenMint, tokenPerTx: policy.tokenPerTx.toString(), tokenDaily: policy.tokenDaily.toString() },
      expiresAt,
      assertion: await signer.sign(sha256(msg)),
    })
    this.session = out.session
    return out as { account: { address: string; vault: string; network: string }; session: Session; signature?: string }
  }

  /** Signs in with a known signer. `lookup: true` uses the discoverable (new device) flow. */
  async signIn(signer: AssertionSigner, opts: { lookup?: boolean } = {}) {
    const ch = await this.challenge(opts.lookup ? 'lookup' : 'session', opts.lookup ? undefined : signer.credentialId)
    // Sign sha256(KLYRO_LOGIN_V1 || nonce), computed here: never a raw value the server chose (T-1).
    if (!ch.nonce) throw new KlyroApiError('This server does not support safe sign-in challenges.', 'unsupported', 400)
    const assertion = await signer.sign(loginChallenge(fromB64url(ch.nonce)))
    const out = await this.request('POST', opts.lookup ? '/v1/accounts/lookup' : '/v1/auth/session', { challengeId: ch.challengeId, assertion }, { auth: false })
    this.session = out.session
    return out as { account: { address: string; vault: string; network: string }; session: Session }
  }

  async refresh() {
    if (!this.session) throw new KlyroApiError('Not signed in.', 'unauthorized', 401)
    const out = await this.request('POST', '/v1/auth/refresh', { refreshToken: this.session.refreshToken }, { auth: false })
    this.session = out.session
    return this.session!
  }

  me() {
    return this.request<{ address: string; vault: string; nonce: string; chainId: number; programId: string; signers: { index: number; publicKey: string; kind: string }[]; policy: Record<string, string> }>('GET', '/v1/accounts/me')
  }

  /** Builds the exact KLYRO_V1 message for `action` at the account's current nonce. */
  async prepare(action: Action, signer: AssertionSigner, opts: { vaultFee?: bigint; ttlSeconds?: number } = {}) {
    const me = await this.me()
    const expiresAt = Math.floor(Date.now() / 1000) + (opts.ttlSeconds ?? 300)
    const message = encodeActionMessage({ chainId: me.chainId, programId: me.programId, smartAccount: me.address, signer: signer.publicKey, nonce: BigInt(me.nonce), expiresAt: BigInt(expiresAt), vaultFee: opts.vaultFee ?? 0n, action })
    return { message, nonce: me.nonce, expiresAt }
  }

  /**
   * Signs `action` with `signer` and relays it. The same idempotencyKey is reused on transport
   * retries, so a retried request can never execute twice.
   */
  async relay(action: Action, signer: AssertionSigner, opts: { idempotencyKey?: string; vaultFee?: bigint; newCredentialId?: string; rpId?: string } = {}) {
    const p = await this.prepare(action, signer, opts)
    const json =
      action.type === 'add_signer'
        ? { type: 'add_signer', publicKey: toB64url(action.publicKey), kind: action.kind, credentialId: opts.newCredentialId, rpId: opts.rpId }
        : jsonAction(action)
    const body = { idempotencyKey: opts.idempotencyKey ?? crypto.randomUUID(), nonce: p.nonce, expiresAt: p.expiresAt, vaultFee: (opts.vaultFee ?? 0n).toString(), action: json, assertion: await signer.sign(sha256(p.message)) }
    return this.request<RelayJob>('POST', '/v1/relay', body, { retries: 2 })
  }

  job(id: string) {
    return this.request<RelayJob>('GET', `/v1/relay/${encodeURIComponent(id)}`)
  }

  /** Polls until the job is confirmed or failed. An uncertain outcome is returned as-is, not as failure. */
  async waitForConfirmation(id: string, opts: { timeoutMs?: number; intervalMs?: number } = {}) {
    const end = Date.now() + (opts.timeoutMs ?? 60_000)
    for (;;) {
      const j = await this.job(id)
      if (j.status === 'confirmed' || j.status === 'failed' || Date.now() > end) return j
      await new Promise((r) => setTimeout(r, opts.intervalMs ?? 1000))
    }
  }

  activity(cursor?: string) {
    return this.request('GET', `/v1/activity${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`)
  }

  readonly contacts = {
    list: (since?: string) => this.request('GET', `/v1/contacts${since ? `?since=${encodeURIComponent(since)}` : ''}`),
    put: (id: string, c: { name: string; address?: string; solName?: string; note?: string; version?: number }) => this.request('PUT', `/v1/contacts/${encodeURIComponent(id)}`, c),
    remove: (id: string, version?: number) => this.request('DELETE', `/v1/contacts/${encodeURIComponent(id)}${version ? `?version=${version}` : ''}`),
  }

  readonly recovery = {
    state: (account: string) => this.request('GET', `/v1/recovery/state?account=${account}`, undefined, { auth: false }),
    /** Opens a recovery for `account` with a NEW signer (proof of possession signed by it). */
    open: async (account: string, newSigner: AssertionSigner) => {
      const st = await this.recovery.state(account)
      const expiresAt = Math.floor(Date.now() / 1000) + 300
      const msg = encodeInitRecoveryMessage({ chainId: st.chainId, programId: st.programId, smartAccount: account, newPublicKey: newSigner.publicKey, kind: newSigner.kind, epoch: st.epoch, expiresAt: BigInt(expiresAt) })
      return this.request('POST', '/v1/recovery', { account, newSigner: { publicKey: toB64url(newSigner.publicKey), kind: newSigner.kind, credentialId: newSigner.credentialId }, expiresAt, assertion: await newSigner.sign(sha256(msg)) }, { auth: false })
    },
    get: (id: string) => this.request('GET', `/v1/recovery/${id}`, undefined, { auth: false }),
    /** `signature` is the guardian wallet's Ed25519 signature over `approvalMessage` (base64). */
    approve: (id: string, guardian: string, signature: string) => this.request('POST', `/v1/recovery/${id}/approve`, { guardian, signature }, { auth: false }),
  }

  readonly sponsor = {
    usage: () => this.request('GET', '/v1/sponsor/usage'),
    policy: () => this.request('GET', '/v1/sponsor/policy'),
    setPolicy: (p: { maxFeeLamports?: number; dailyTxPerUser?: number; dailyTxPerApp?: number; dailyLamportsPerApp?: string }) => this.request('PUT', '/v1/sponsor/policy', p),
    keys: () => this.request('GET', '/v1/sponsor/keys'),
    createKey: (k: { scopes: ('relay' | 'sponsor:read' | 'sponsor:admin')[]; label?: string; expiresInDays?: number }) => this.request('POST', '/v1/sponsor/keys', k),
    revokeKey: (id: string) => this.request('DELETE', `/v1/sponsor/keys/${encodeURIComponent(id)}`),
  }
}
