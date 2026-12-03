/**
 * Test helpers. VirtualPasskey is a genuine P-256 credential that produces WebAuthn-shaped
 * assertions (authenticatorData, clientDataJSON in Chrome's serialization, DER signature).
 * It is a cryptographic test fixture, NOT a browser or hardware authenticator.
 */
import { inject } from 'vitest'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js'
import { getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token'
import { challengeFor, deriveSmartAccount, encodeActionMessage, encodeCreateMessage, type Action, type Policy } from '@klyro/sdk/protocol'
import { loadConfig } from '../src/configuration/config'
import { buildCtx } from '../src/configuration/bootstrap'
import { MemoryProvider, type EmailProvider } from '../src/gateway/email'
import type { KmsLike } from '../src/gateway/solana/signer'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { b64url, sha256 } from '../src/utils/encoding'
import { clearBalanceCache } from '../src/service/sponsor/sponsor'

export const ORIGIN = 'http://localhost:5180'
export const RP_ID = 'localhost'

export function testEnv(extra: Record<string, string> = {}) {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test',
    REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6391/15',
    CORS_ALLOWED_ORIGINS: ORIGIN,
    WEBAUTHN_RP_ID: RP_ID,
    DEVNET_RPC_URL: inject('rpc'),
    DEVNET_PROGRAM_ID: inject('programId'),
    DEVNET_CHAIN: 'localnet',
    DEVNET_PAYMASTER_KEYPAIR: inject('paymasterPath'),
    DEVNET_USDC_MINT: inject('mint'),
    PAYMASTER_SIGNER: 'local',
    WORKERS: '0',
    GUARDIAN_KEY_DIR: '.keys/test-guardians',
    PAYMASTER_MIN_BALANCE_LAMPORTS: '10000000',
    CREATE_PER_IP_PER_DAY: '1000',
    ...extra,
  }
}

export async function testCtx(extra: Record<string, string> = {}, opts: { fetch?: typeof fetch; email?: EmailProvider | null; kms?: KmsLike } = {}): Promise<Ctx> {
  const cfg = loadConfig(testEnv(extra) as NodeJS.ProcessEnv)
  clearBalanceCache()
  return buildCtx(cfg, { fetch: opts.fetch, email: opts.email === undefined ? new MemoryProvider() : opts.email, kms: opts.kms })
}

export async function closeCtx(ctx: Ctx) {
  await Promise.allSettled([ctx.db.end(), ctx.redis.quit()])
}

export { VirtualPasskey } from './virtual-passkey'
import { VirtualPasskey } from './virtual-passkey'

export class Api {
  constructor(
    readonly app: ReturnType<typeof createApp>,
    public token?: string,
    readonly network = 'devnet',
    readonly ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
  ) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        'x-network': this.network,
        'x-test-ip': this.ip,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json: any
    try {
      json = JSON.parse(text)
    } catch {
      json = text
    }
    return { status: res.status, body: json, headers: res.headers }
  }
  get = (p: string, h?: Record<string, string>) => this.req('GET', p, undefined, h)
  post = (p: string, b?: unknown, h?: Record<string, string>) => this.req('POST', p, b ?? {}, h)
  put = (p: string, b?: unknown) => this.req('PUT', p, b)
  del = (p: string) => this.req('DELETE', p)
}

export function defaultPolicy(mint = inject('mint')): Policy {
  return { solPerTx: 2n * BigInt(LAMPORTS_PER_SOL), solDaily: 5n * BigInt(LAMPORTS_PER_SOL), tokenMint: mint, tokenPerTx: 200_000_000n, tokenDaily: 500_000_000n }
}
export const policyJson = (p: Policy) => ({ solPerTx: p.solPerTx.toString(), solDaily: p.solDaily.toString(), tokenMint: p.tokenMint, tokenPerTx: p.tokenPerTx.toString(), tokenDaily: p.tokenDaily.toString() })

/** Bootstrap flow: register challenge → create message → assertion → POST /v1/accounts. */
export async function register(api: Api, pk: VirtualPasskey, o: { policy?: Policy; tamperBody?: (b: any) => void; headers?: Record<string, string> } = {}) {
  const ch = await api.post('/v1/auth/challenge', { purpose: 'register' })
  if (ch.status !== 200) throw new Error(`challenge failed: ${JSON.stringify(ch.body)}`)
  const policy = o.policy ?? defaultPolicy()
  const expiresAt = Math.floor(Date.now() / 1000) + 300
  const message = encodeCreateMessage({ chainId: 3, programId: inject('programId'), publicKey: pk.publicKey, kind: pk.kind, serverNonce: Buffer.from(ch.body.challenge, 'base64url'), expiresAt: BigInt(expiresAt), policy })
  const body: any = { challengeId: ch.body.challengeId, publicKey: b64url(pk.publicKey), kind: pk.kind, policy: policyJson(policy), expiresAt, assertion: pk.assert(sha256(message)) }
  o.tamperBody?.(body)
  return api.post('/v1/accounts', body, o.headers)
}

export async function signIn(api: Api, pk: VirtualPasskey, purpose: 'session' | 'lookup' = 'session', o: Parameters<VirtualPasskey['assert']>[1] = {}) {
  const ch = await api.post('/v1/auth/challenge', { purpose })
  const challenge = Buffer.from(ch.body.challenge, 'base64url')
  return api.post(purpose === 'lookup' ? '/v1/accounts/lookup' : '/v1/auth/session', { challengeId: ch.body.challengeId, purpose, assertion: pk.assert(challenge, o) })
}

export const actionJson = (a: Action): any => {
  switch (a.type) {
    case 'transfer_sol':
      return { type: a.type, recipient: a.recipient, lamports: a.lamports.toString() }
    case 'transfer_token':
      return { type: a.type, recipient: a.recipient, mint: a.mint, amount: a.amount.toString(), decimals: a.decimals, tokenProgram: a.tokenProgram }
    case 'remove_signer':
      return { type: a.type, publicKey: b64url(a.publicKey) }
    case 'set_policy':
      return { type: a.type, policy: policyJson(a.policy) }
    case 'add_signer':
      throw new Error('use addSignerJson')
    case 'create_session':
      return { type: a.type, sessionKey: a.sessionKey, expiresAt: a.expiresAt.toString(), solLimit: a.solLimit.toString(), tokenLimit: a.tokenLimit.toString(), recipient: a.recipient ?? null }
    case 'revoke_session':
      return { type: a.type, sessionKey: a.sessionKey }
    case 'set_fee_mode':
      return { type: a.type, mode: a.mode }
  }
}

/** Builds and signs a relay request for `action` at the account's current nonce. */
export async function signedRelay(api: Api, pk: VirtualPasskey, action: Action, o: { nonce?: bigint; expiresAt?: number; vaultFee?: bigint; key?: string; json?: any } = {}) {
  const me = await api.get('/v1/accounts/me')
  if (me.status !== 200) throw new Error(`me failed ${JSON.stringify(me.body)}`)
  const nonce = o.nonce ?? BigInt(me.body.nonce)
  const expiresAt = o.expiresAt ?? Math.floor(Date.now() / 1000) + 300
  const vaultFee = o.vaultFee ?? 0n
  const msg = encodeActionMessage({ chainId: 3, programId: inject('programId'), smartAccount: me.body.address, signer: pk.publicKey, nonce, expiresAt: BigInt(expiresAt), vaultFee, action })
  return {
    idempotencyKey: o.key ?? randomUUID(),
    nonce: nonce.toString(),
    expiresAt,
    vaultFee: vaultFee.toString(),
    action: o.json ?? actionJson(action),
    assertion: pk.assert(Buffer.from(challengeFor(msg), 'base64url')),
  }
}

export function conn() {
  return new Connection(inject('rpc'), 'confirmed')
}
export function mintAuthority() {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(inject('mintAuthorityPath'), 'utf8'))))
}
export async function fundSol(to: string, lamports: number) {
  const c = conn()
  const from = mintAuthority()
  await sendAndConfirmTransaction(c, new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: new PublicKey(to), lamports })), [from], { commitment: 'confirmed' })
}
/** Creates the owner's token account for the test mint (if needed) and mints `amount` base units to it. */
export async function fundToken(owner: string, amount: bigint) {
  const c = conn()
  const auth = mintAuthority()
  const ata = await getOrCreateAssociatedTokenAccount(c, auth, new PublicKey(inject('mint')), new PublicKey(owner), true, 'confirmed')
  if (amount > 0n) await mintTo(c, auth, new PublicKey(inject('mint')), ata.address, auth, amount, [], { commitment: 'confirmed' })
  return ata.address.toBase58()
}
export async function tokenBalance(owner: string) {
  const c = conn()
  const r = await c.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(inject('mint')) }, 'confirmed')
  return r.value.reduce((n, v) => n + BigInt(v.account.data.parsed.info.tokenAmount.amount), 0n)
}
export const derive = (pk: VirtualPasskey) => deriveSmartAccount(pk.publicKey, inject('programId'))
export async function newAccount(api: Api, pk = new VirtualPasskey()) {
  const r = await register(api, pk)
  if (r.status !== 201) throw new Error(`register failed ${r.status} ${JSON.stringify(r.body)}`)
  api.token = r.body.session.accessToken
  return { pk, address: r.body.account.address as string, vault: r.body.account.vault as string, session: r.body.session }
}

/** Runs the relay worker until the job reaches `status` (or a terminal state), with real waiting between ticks. */
export async function waitFor(ctx: Ctx, api: Api, id: string, status = 'confirmed', ms = 30_000) {
  const { relayTick } = await import('../src/service/relayer/relayer')
  const end = Date.now() + ms
  for (;;) {
    const j = (await api.get(`/v1/relay/${id}`)).body
    if (j.status === status || j.status === 'failed' || Date.now() > end) return j
    await relayTick(ctx)
    await new Promise((r) => setTimeout(r, 250))
  }
}
