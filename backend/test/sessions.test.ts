/**
 * Session keys and fee mode through the HTTP relayer: the passkey creates or revokes a session,
 * the app then pays with only its session key, and the fee mode is enforced before relaying.
 */
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest'
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { decodeSession, deriveSession, sessionTransferIx } from '@klyro/sdk/protocol'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { toIx } from '../src/gateway/solana/solana'
import { Api, closeCtx, conn, fundSol, mintAuthority, newAccount, signedRelay, testCtx, waitFor } from './helpers'

const PROGRAM = inject('programId')
const c = conn()
let ctx: Ctx
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  ctx = await testCtx()
  await ctx.redis.flushdb()
  app = createApp(ctx)
})
afterAll(() => closeCtx(ctx))

const bal = (a: string) => c.getBalance(new PublicKey(a), 'confirmed')
const sessionOf = async (address: string, key: Keypair) => {
  const info = await c.getAccountInfo(new PublicKey(deriveSession(address, key.publicKey.toBase58(), PROGRAM)), 'confirmed')
  return info ? decodeSession(new Uint8Array(info.data)) : null
}

/** The app's side: a transfer signed by the session key alone; the app pays its own fee. */
async function appPays(address: string, key: Keypair, recipient: string, lamports: bigint) {
  const feePayer = mintAuthority()
  const { blockhash } = await c.getLatestBlockhash('confirmed')
  const ix = sessionTransferIx({ programId: PROGRAM, smartAccount: address, sessionKey: key.publicKey.toBase58(), payer: feePayer.publicKey.toBase58(), recipient, asset: 'sol', lamports })
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: feePayer.publicKey, recentBlockhash: blockhash, instructions: [toIx(ix)] }).compileToLegacyMessage())
  tx.sign([feePayer, key])
  const sim = await c.simulateTransaction(tx, { commitment: 'confirmed' })
  if (sim.value.err) return { ok: false as const, err: sim.value.err }
  const sig = await c.sendRawTransaction(tx.serialize())
  await c.confirmTransaction(sig, 'confirmed')
  return { ok: true as const, sig }
}

describe('session keys over the relayer', () => {
  it('creates a sponsored session, lets the app pay without a passkey, then revokes it', async () => {
    const api = new Api(app)
    const { pk, address, vault } = await newAccount(api)
    await fundSol(vault, 500_000_000)
    const to = Keypair.generate().publicKey.toBase58()
    await fundSol(to, 1_000_000)
    const key = Keypair.generate()
    const paymaster = ctx.chains.devnet!.paymaster!.publicKey.toBase58()

    const create = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'create_session', sessionKey: key.publicKey.toBase58(), expiresAt: BigInt(Math.floor(Date.now() / 1000) + 3600), solLimit: 100_000_000n, tokenLimit: 0n }))
    expect(create.status, JSON.stringify(create.body)).toBe(202)
    expect((await waitFor(ctx, api, create.body.id)).status).toBe('confirmed')
    const s = await sessionOf(address, key)
    expect(s?.rentPayer).toBe(paymaster) // the paymaster fronted the rent
    expect(s?.solLimit).toBe(100_000_000n)

    const r0 = await bal(to)
    expect((await appPays(address, key, to, 40_000_000n)).ok).toBe(true)
    expect(await bal(to)).toBe(r0 + 40_000_000)
    expect((await appPays(address, key, to, 70_000_000n)).ok).toBe(false) // over the session limit

    const p0 = await bal(paymaster)
    const revoke = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'revoke_session', sessionKey: key.publicKey.toBase58() }))
    expect(revoke.status, JSON.stringify(revoke.body)).toBe(202)
    expect((await waitFor(ctx, api, revoke.body.id)).status).toBe('confirmed')
    expect(await sessionOf(address, key)).toBeNull()
    expect(await bal(paymaster)).toBeGreaterThan(p0) // rent came back to the paymaster
    expect((await appPays(address, key, to, 1_000n)).ok).toBe(false)
  })

  it('refuses a session longer than 30 days and revoking a session that does not exist', async () => {
    const api = new Api(app)
    const { pk } = await newAccount(api)
    const key = Keypair.generate().publicKey.toBase58()
    const long = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'create_session', sessionKey: key, expiresAt: BigInt(Math.floor(Date.now() / 1000) + 31 * 86_400), solLimit: 1n, tokenLimit: 0n }))
    expect(long.status).toBe(400)
    const missing = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'revoke_session', sessionKey: key }))
    expect(missing.status).toBe(404)
  })
})

describe('fee mode over the relayer', () => {
  it('switches to vault-paid fees, refuses unsigned fees, and reports the mode', async () => {
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 200_000_000)
    const to = Keypair.generate().publicKey.toBase58()
    await fundSol(to, 1_000_000)

    const set = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'set_fee_mode', mode: 'vault' }))
    expect(set.status, JSON.stringify(set.body)).toBe(202)
    expect((await waitFor(ctx, api, set.body.id)).status).toBe('confirmed')
    expect((await api.get('/v1/accounts/me')).body.feeMode).toBe('vault')

    const free = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n }))
    expect(free.status).toBe(400)
    expect(free.body.code).toBe('fee_mode_mismatch')

    const v0 = await bal(vault)
    const paid = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n }, { vaultFee: 50_000n }))
    expect(paid.status, JSON.stringify(paid.body)).toBe(202)
    const done = await waitFor(ctx, api, paid.body.id)
    expect(done.status).toBe('confirmed')
    expect(done.feeMode).toBe('vault')
    expect(await bal(vault)).toBe(v0 - 1_000_000 - 50_000)

    // Switching back needs no vault fee: the program exempts set_fee_mode.
    const back = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'set_fee_mode', mode: 'auto' }))
    expect((await waitFor(ctx, api, back.body.id)).status).toBe('confirmed')
    expect((await api.get('/v1/accounts/me')).body.feeMode).toBe('auto')
  })
})
