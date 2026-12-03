/**
 * Devnet smoke test over the real HTTP API: registers a passkey account on-chain, funds its
 * vault, then relays a sponsored SOL transfer and waits for confirmation.
 *
 *   npm run start -w backend          # backend/.env pointed at devnet
 *   npx tsx scripts/devnet-smoke.ts   # from backend/; the Solana CLI wallet funds the vault
 *
 * The passkey is the test suite's VirtualPasskey (a real P-256 key, not a browser authenticator).
 */
import { execFileSync } from 'node:child_process'
import { Connection, Keypair, PublicKey } from '@solana/web3.js'
import { challengeFor, encodeActionMessage, encodeCreateMessage } from '@klyro/sdk/protocol'
import { VirtualPasskey, ORIGIN } from '../test/virtual-passkey'
import { b64url, sha256 } from '../src/utils/encoding'

const API = process.env.KLYRO_API ?? 'http://127.0.0.1:8787'
const RPC = process.env.DEVNET_RPC_URL ?? 'https://api.devnet.solana.com'
const VAULT_FUNDING_SOL = '0.01'
const SEND_LAMPORTS = 1_000_000n

let token = ''
async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { origin: ORIGIN, 'x-network': 'devnet' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`)
  return json as any
}
const step = (name: string, data: unknown) => console.log(`✔ ${name}`, JSON.stringify(data))

const protocol = await call('GET', '/v1/protocol')
const pk = new VirtualPasskey()
const policy = { solPerTx: 100_000_000n, solDaily: 500_000_000n, tokenMint: protocol.usdcMint, tokenPerTx: 100_000_000n, tokenDaily: 500_000_000n }

// 1. Register: the passkey signs the creation message; the paymaster pays rent.
const ch = await call('POST', '/v1/auth/challenge', { purpose: 'register' })
const expiresAt = Math.floor(Date.now() / 1000) + 300
const createMsg = encodeCreateMessage({ chainId: protocol.chainId, programId: protocol.programId, publicKey: pk.publicKey, kind: pk.kind, serverNonce: Buffer.from(ch.challenge, 'base64url'), expiresAt: BigInt(expiresAt), policy })
const reg = await call('POST', '/v1/accounts', {
  challengeId: ch.challengeId,
  publicKey: b64url(pk.publicKey),
  kind: pk.kind,
  policy: Object.fromEntries(Object.entries(policy).map(([k, v]) => [k, String(v)])),
  expiresAt,
  assertion: pk.assert(sha256(createMsg)),
})
token = reg.session.accessToken
const { address, vault } = reg.account
step('account created on devnet', { address, vault, tx: reg.account.signature ?? reg.signature })

// 2. Fund the vault from the Solana CLI wallet.
execFileSync('solana', ['-u', RPC, 'transfer', vault, VAULT_FUNDING_SOL, '--allow-unfunded-recipient'], { stdio: 'ignore' })
const conn = new Connection(RPC, 'confirmed')
step('vault funded', { lamports: await conn.getBalance(new PublicKey(vault)) })

// 3. Sponsored transfer: the passkey signs KLYRO_V1, the relayer adds the secp256r1 check and pays the fee.
const to = Keypair.generate().publicKey.toBase58()
const me = await call('GET', '/v1/accounts/me')
const action = { type: 'transfer_sol' as const, recipient: to, lamports: SEND_LAMPORTS }
const actionExpires = Math.floor(Date.now() / 1000) + 300
const msg = encodeActionMessage({ chainId: me.chainId, programId: me.programId, smartAccount: address, signer: pk.publicKey, nonce: BigInt(me.nonce), expiresAt: BigInt(actionExpires), vaultFee: 0n, action })
let job = await call('POST', '/v1/relay', {
  idempotencyKey: crypto.randomUUID(),
  nonce: me.nonce,
  expiresAt: actionExpires,
  vaultFee: '0',
  action: { type: 'transfer_sol', recipient: to, lamports: String(SEND_LAMPORTS) },
  assertion: pk.assert(Buffer.from(challengeFor(msg), 'base64url')),
})
for (let i = 0; i < 120 && !['confirmed', 'failed'].includes(job.status); i++) {
  await new Promise((r) => setTimeout(r, 1000))
  job = await call('GET', `/v1/relay/${job.id}`)
}
if (job.status !== 'confirmed') throw new Error(`relay ended as ${job.status}: ${job.error}`)
step('sponsored transfer confirmed on devnet', { signature: job.signature, feeLamports: job.feeLamports, recipientLamports: await conn.getBalance(new PublicKey(to)), explorer: `https://explorer.solana.com/tx/${job.signature}?cluster=devnet` })
