import { fromB64, toB64 } from './bytes.js'
import { DEFAULT_PROGRAM_ID, DEFAULT_RPC, Rpc, USDC, deriveAccount, newSessionKeypair, resolveName, solPrice, type Cluster } from './chain.js'
import {
  capabilities,
  createBrowserKey,
  createPasskey,
  discoverPasskey,
  setRpId,
  signCountOf,
  signWithPasskey,
  unlockBrowserKey,
  verifyAssertion,
  type Assertion,
  type Check,
} from './passkey.js'
import * as prep from './prepare.js'
import type { PreparedTx } from './prepare.js'
import { DEFAULT_STATE, browserStorage, memoryStorage, type Account, type Storage, type WalletState } from './types.js'

export interface KlyroOptions {
  cluster?: Cluster
  /** Solana RPC endpoint. Defaults to the public one for the cluster. */
  rpc?: string
  /** Deployed Klyro program id. */
  programId?: string
  /** Your Klyro server; enables relaying and sponsored fees. */
  apiUrl?: string
  /** WebAuthn relying-party id. Defaults to the page hostname. */
  rpId?: string
  /** Where to keep account metadata. Defaults to localStorage in browsers. */
  storage?: Storage
}

export interface ConnectOptions {
  /** Create a new account when none is found. */
  create?: boolean
  label?: string
  /** 'passkey' (default) or 'pin' for a PIN-locked browser key, for devices without an authenticator. */
  method?: 'passkey' | 'pin'
  pin?: string
}

export interface Approval {
  /** base64 of the exact bytes that were signed */
  message: string
  credentialId: string
  publicKey: string
  authenticatorData: string
  clientDataJSON: string
  signature: string
}

export interface ApproveResult {
  status: 'relayed' | 'signed'
  checks: Check[]
  approval: Approval
  /** Present when a server relayed the transaction. */
  signature?: string
}

export class KlyroError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = 'KlyroError'
  }
}

const KEY = 'klyro.sdk.v1'

export class Klyro {
  readonly cluster: Cluster
  readonly rpc: Rpc
  readonly programId: string
  readonly apiUrl?: string
  readonly storage: Storage

  constructor(opts: KlyroOptions = {}) {
    this.cluster = opts.cluster ?? 'devnet'
    this.rpc = new Rpc(opts.rpc ?? DEFAULT_RPC[this.cluster])
    this.programId = opts.programId ?? DEFAULT_PROGRAM_ID
    this.apiUrl = opts.apiUrl?.replace(/\/$/, '')
    this.storage = opts.storage ?? (typeof localStorage === 'undefined' ? memoryStorage() : browserStorage())
    if (opts.rpId) setRpId(opts.rpId)
  }

  /** What this device supports: platform passkeys, phone (Bluetooth), PIN-locked browser keys. */
  capabilities = capabilities

  /**
   * Sign in with an existing passkey, or create an account.
   * Accounts are remembered per credential in `storage`.
   */
  async connect(opts: ConnectOptions = {}): Promise<Wallet> {
    const saved = await this.load()
    if (opts.method === 'pin') {
      if (!opts.pin) throw new KlyroError('A PIN is required for method "pin".', 'invalid_request')
      const existing = Object.values(saved).find((a) => a.account.signer.kind === 'browser')
      if (existing) {
        await unlockBrowserKey(existing.account.signer, opts.pin)
        return new Wallet(this, existing.account, existing.state)
      }
      if (!opts.create) throw new KlyroError('No PIN wallet on this device.', 'not_found')
      return this.adopt(await createBrowserKey(opts.label ?? 'Klyro wallet', opts.pin))
    }
    if (opts.create && !Object.keys(saved).length) return this.adopt(await createPasskey(opts.label ?? 'Klyro wallet'))
    const id = await discoverPasskey()
    const hit = saved[id]
    if (hit) return new Wallet(this, hit.account, hit.state)
    throw new KlyroError('This passkey belongs to an account this device has not seen. Restore it from a backup.', 'not_found')
  }

  /** Create a new passkey account without trying sign-in first. */
  async create(label = 'Klyro wallet') {
    return this.adopt(await createPasskey(label))
  }

  /** Restore from `wallet.backup()` output. */
  async restore(backup: string, pin?: string): Promise<Wallet> {
    const b = JSON.parse(backup) as { v: 1; account: Account; state?: WalletState }
    if (b.v !== 1 || !b.account?.address) throw new KlyroError('Not a Klyro backup.', 'invalid_request')
    if (b.account.signer.kind === 'browser') await unlockBrowserKey(b.account.signer, pin ?? '')
    const w = new Wallet(this, b.account, b.state ?? DEFAULT_STATE)
    await w.save()
    return w
  }

  /** SOL price in USDC (Jupiter, mainnet market). */
  price = solPrice

  /** Resolve a .sol name to its owner (mainnet Name Service). */
  resolveName = (name: string) => resolveName(name)

  /** Smart account and vault for a compressed P-256 public key (base64). */
  deriveAccount(publicKeyB64: string) {
    return deriveAccount(fromB64(publicKeyB64), this.programId)
  }

  get usdc() {
    return USDC[this.cluster]
  }

  private async adopt(signer: Awaited<ReturnType<typeof createPasskey>>) {
    const { address, vault, bump } = deriveAccount(fromB64(signer.publicKey), this.programId)
    const account: Account = { address, vault, bump, signer: { ...signer, kind: signer.kind ?? 'webauthn' } as Account['signer'] }
    const w = new Wallet(this, account, structuredClone(DEFAULT_STATE))
    await w.save()
    return w
  }

  /** @internal */
  async load(): Promise<Record<string, { account: Account; state: WalletState }>> {
    try {
      return JSON.parse((await this.storage.get(KEY)) ?? '{}')
    } catch {
      return {}
    }
  }
  /** @internal */
  async persist(w: Wallet) {
    const all = await this.load()
    all[w.account.signer.credentialId] = { account: w.account, state: w.state }
    await this.storage.set(KEY, JSON.stringify(all))
  }
}

export class Wallet {
  constructor(
    readonly klyro: Klyro,
    public account: Account,
    public state: WalletState,
  ) {}

  get address() {
    return this.account.address
  }
  /** Deposit address for SOL and SPL tokens. */
  get vault() {
    return this.account.vault
  }
  get signerKind() {
    return this.account.signer.kind
  }

  /** Balances, with everything valued in USDC. */
  async balances() {
    const [lamports, usdc, price] = await Promise.all([
      this.klyro.rpc.lamports(this.vault),
      this.klyro.rpc.tokenBalance(this.vault, this.klyro.usdc.mint).catch(() => 0),
      solPrice().catch(() => null),
    ])
    const sol = lamports / 1e9
    return { sol, usdc, solPrice: price, totalUsd: usdc + (price ? sol * price : 0) }
  }

  /** Devnet only: request 1 SOL for fees. */
  airdrop() {
    if (this.klyro.cluster !== 'devnet') throw new KlyroError('Airdrops are devnet only.', 'invalid_network')
    return this.klyro.rpc.airdrop(this.vault)
  }

  private ctx(): prep.Ctx {
    return { account: this.account, state: this.state, programId: this.klyro.programId, usdcMint: this.klyro.usdc.mint, usdcDecimals: this.klyro.usdc.decimals }
  }

  /** Build transactions for review. Nothing here signs or sends. */
  readonly prepare = {
    transfer: (p: Parameters<typeof prep.transfer>[1]) => prep.transfer(this.ctx(), p),
    addGuardian: (p: Parameters<typeof prep.addGuardian>[1]) => prep.addGuardian(this.ctx(), p),
    removeGuardian: (p: Parameters<typeof prep.removeGuardian>[1]) => prep.removeGuardian(this.ctx(), p),
    recoveryConfig: (p: Parameters<typeof prep.recoveryConfig>[1]) => prep.recoveryConfig(this.ctx(), p),
    limits: (p: Parameters<typeof prep.limits>[1]) => prep.limits(this.ctx(), p),
    sponsorship: (p: Parameters<typeof prep.sponsorship>[1]) => prep.sponsorship(this.ctx(), p),
  }

  readonly sessions = {
    /** Make an ed25519 session key and the transaction that authorizes it. */
    create: (p: { app: string; limitUsd: number; hours: number; programs?: string[] }) => {
      const key = newSessionKeypair()
      return { ...key, tx: prep.session(this.ctx(), { ...p, publicKey: key.publicKey }) }
    },
    revoke: (publicKey: string) => prep.revokeSession(this.ctx(), { publicKey }),
  }

  /**
   * Sign a prepared transaction with the passkey (or PIN), verify the assertion
   * exactly as the program will, then relay it if a server is configured.
   */
  async approve(tx: PreparedTx, opts: { pin?: string; idempotencyKey?: string } = {}): Promise<ApproveResult> {
    if (tx.blocked) throw new KlyroError(tx.risks.filter((r) => r.level === 'block').map((r) => r.text).join(' '), 'blocked_by_policy')
    const message = tx.message(this.account, this.klyro.programId, crypto.randomUUID())
    const a: Assertion = await signWithPasskey(this.account.signer, message, opts.pin)
    const checks = await verifyAssertion(this.account.signer, a)
    if (!checks.every((c) => c.ok)) throw new KlyroError(`Verification failed: ${checks.filter((c) => !c.ok).map((c) => c.label).join(', ')}`, 'signature_mismatch')

    this.account = { ...this.account, signer: { ...this.account.signer, signCount: signCountOf(a) } }
    if (tx.onApproved) this.state = tx.onApproved(this.state)
    await this.save()

    const approval: Approval = {
      message: toB64(message),
      credentialId: a.credentialId,
      publicKey: this.account.signer.publicKey,
      authenticatorData: toB64(a.authenticatorData),
      clientDataJSON: toB64(a.clientDataJSON),
      signature: toB64(a.signatureRaw),
    }
    if (!this.klyro.apiUrl) return { status: 'signed', checks, approval }

    const res = await fetch(`${this.klyro.apiUrl}/relay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account: this.address, approval, idempotencyKey: opts.idempotencyKey ?? crypto.randomUUID() }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new KlyroError(body.error ?? `Relay failed (${res.status})`, body.code ?? 'relay_failed')
    return { status: 'relayed', checks, approval, signature: body.signature }
  }

  /** JSON that `klyro.restore()` accepts. A browser key stays encrypted with its PIN. */
  backup() {
    return JSON.stringify({ v: 1, account: this.account, state: this.state })
  }

  /** @internal */
  save() {
    return this.klyro.persist(this)
  }
}
