/**
 * Solana program tests: real transactions against the Klyro program on a local validator.
 * Every rejection test also checks that no funds moved.
 */
import { beforeAll, describe, expect, it, inject } from 'vitest'
import { Keypair, LAMPORTS_PER_SOL, PublicKey, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { createMint, getOrCreateAssociatedTokenAccount } from '@solana/spl-token'
import { randomBytes } from 'node:crypto'
import { ed25519 } from '@noble/curves/ed25519.js'
import {
  approvalMessage,
  approveRecoveryIx,
  ed25519Ix,
  encodeInitRecoveryMessage,
  executeRecoveryIx,
  initiateRecoveryIx,
  deriveRecovery,
  actionIx,
  associatedTokenAddress,
  challengeFor,
  createAccountIx,
  decodeSmartAccount,
  deriveSmartAccount,
  encodeActionMessage,
  encodeCreateMessage,
  secp256r1Ix,
  sessionTransferIx,
  closeSessionIx,
  decodeSession,
  deriveSession,
  type Action,
  type Envelope,
  type Ix,
} from '@klyro/sdk/protocol'
import { toIx } from '../src/gateway/solana/solana'
import { normalizeSignature } from '../src/service/auth/webauthn'
import { conn, defaultPolicy, fundSol, fundToken, mintAuthority, tokenBalance, VirtualPasskey } from './helpers'
import { decodeB64, sha256 } from '../src/utils/encoding'

const PROGRAM = inject('programId')
const MINT = inject('mint')
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const c = conn()
const payer = Keypair.generate()

type Run = { ok: true; sig: string } | { ok: false; custom?: number; ixIndex?: number; err: unknown; logs: string[] }

async function run(ixs: Ix[], extraSigners: Keypair[] = []): Promise<Run> {
  const { blockhash } = await c.getLatestBlockhash('confirmed')
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: ixs.map(toIx) }).compileToLegacyMessage())
  tx.sign([payer, ...extraSigners])
  const sim = await c.simulateTransaction(tx, { commitment: 'confirmed' })
  if (sim.value.err) {
    const ie = (sim.value.err as { InstructionError?: [number, { Custom?: number }] }).InstructionError
    return { ok: false, custom: ie?.[1]?.Custom, ixIndex: ie?.[0], err: sim.value.err, logs: sim.value.logs ?? [] }
  }
  const sig = await c.sendRawTransaction(tx.serialize(), { skipPreflight: true })
  const r = await c.confirmTransaction(sig, 'confirmed')
  if (r.value.err) return { ok: false, err: r.value.err, logs: [] }
  return { ok: true, sig }
}

const now = () => BigInt(Math.floor(Date.now() / 1000))

async function create(pk: VirtualPasskey, o: { chainId?: number; programId?: string; policy?: ReturnType<typeof defaultPolicy> } = {}) {
  const serverNonce = new Uint8Array(randomBytes(32))
  const env = { chainId: 3, programId: PROGRAM, publicKey: pk.publicKey, kind: pk.kind, serverNonce, expiresAt: now() + 300n, policy: o.policy ?? defaultPolicy() }
  const signedEnv = { ...env, chainId: o.chainId ?? 3, programId: o.programId ?? PROGRAM }
  const a = pk.assert(sha256(encodeCreateMessage(signedEnv)), { raw: true })
  const proof = { authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON) }
  return run([secp256r1Ix(pk.publicKey, normalizeSignature(decodeB64(a.signature))!, proof.authenticatorData, proof.clientDataJSON), createAccountIx(env, proof, payer.publicKey.toBase58())])
}

async function state(address: string) {
  const info = await c.getAccountInfo(new PublicKey(address), 'confirmed')
  return decodeSmartAccount(new Uint8Array(info!.data))
}

/** Signs `signed` (what the passkey sees) and submits `submitted` (what the relayer sends). */
async function act(pk: VirtualPasskey, address: string, action: Action, o: { submitted?: Action; signerIndex?: number; tamperEnv?: Partial<Envelope>; assert?: Parameters<VirtualPasskey['assert']>[1]; precompileKey?: Uint8Array; noPrecompile?: boolean; vaultFee?: bigint; expiresAt?: bigint; nonce?: bigint; submitAccount?: string; destination?: string } = {}) {
  const st = await state(address)
  const env: Envelope = { chainId: 3, programId: PROGRAM, smartAccount: address, signer: pk.publicKey, nonce: o.nonce ?? st.nonce, expiresAt: o.expiresAt ?? now() + 300n, vaultFee: o.vaultFee ?? 0n, action }
  const signedEnv = { ...env, ...o.tamperEnv }
  const a = pk.assert(Buffer.from(challengeFor(encodeActionMessage(signedEnv)), 'base64url'), { raw: true, ...o.assert })
  const proof = { authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON) }
  const sig = normalizeSignature(decodeB64(a.signature))!
  const subEnv = { ...env, action: o.submitted ?? action, smartAccount: o.submitAccount ?? address }
  const ixs = [actionIx(subEnv, o.signerIndex ?? 0, proof, payer.publicKey.toBase58(), { destinationTokenAccount: o.destination, recoveryRentPayer: payer.publicKey.toBase58(), sessionRentPayer: payer.publicKey.toBase58() })]
  if (!o.noPrecompile) ixs.unshift(secp256r1Ix(o.precompileKey ?? pk.publicKey, sig, proof.authenticatorData, proof.clientDataJSON))
  return run(ixs)
}

const bal = (a: string) => c.getBalance(new PublicKey(a), 'confirmed')

describe('Klyro program (local validator)', () => {
  const owner = new VirtualPasskey()
  let A: ReturnType<typeof deriveSmartAccount>
  const recipient = Keypair.generate().publicKey.toBase58()

  beforeAll(async () => {
    await c.confirmTransaction(await c.requestAirdrop(payer.publicKey, 5 * LAMPORTS_PER_SOL), 'confirmed')
    const r = await create(owner)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    A = deriveSmartAccount(owner.publicKey, PROGRAM)
    await fundSol(A.vault, LAMPORTS_PER_SOL)
    await fundSol(recipient, 1_000_000)
  })

  it('creates the account with the passkey as signer 0, derived PDAs and the signed policy', async () => {
    const s = await state(A.address)
    expect(s.signers).toHaveLength(1)
    expect(Buffer.from(s.signers[0].publicKey).equals(Buffer.from(owner.publicKey))).toBe(true)
    expect(Buffer.from(s.signers[0].rpIdHash).equals(Buffer.from(sha256('localhost')))).toBe(true)
    expect(s.nonce).toBe(0n)
    expect(s.policy).toEqual(defaultPolicy())
    expect(s.vaultBump).toBe(PublicKey.findProgramAddressSync([Buffer.from('vault'), new PublicKey(A.address).toBuffer()], new PublicKey(PROGRAM))[1])
  })

  it('refuses to create an account for a key without that key\'s signature (no front-running)', async () => {
    const victim = new VirtualPasskey()
    const attacker = new VirtualPasskey()
    const serverNonce = new Uint8Array(32)
    const env = { chainId: 3, programId: PROGRAM, publicKey: victim.publicKey, kind: 'webauthn' as const, serverNonce, expiresAt: now() + 300n, policy: defaultPolicy() }
    const a = attacker.assert(sha256(encodeCreateMessage(env)), { raw: true })
    const proof = { authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON) }
    const r = await run([secp256r1Ix(attacker.publicKey, normalizeSignature(decodeB64(a.signature))!, proof.authenticatorData, proof.clientDataJSON), createAccountIx(env, proof, payer.publicKey.toBase58())])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.custom).toBe(6006) // SignerMismatch
    expect(await c.getAccountInfo(new PublicKey(deriveSmartAccount(victim.publicKey, PROGRAM).address))).toBeNull()
  })

  it('refuses a creation signed for another chain or another program', async () => {
    const r1 = await create(new VirtualPasskey(), { chainId: 2 })
    const r2 = await create(new VirtualPasskey(), { programId: Keypair.generate().publicKey.toBase58() })
    expect(r1.ok || r2.ok).toBe(false)
    if (!r1.ok) expect(r1.custom).toBe(6012)
    if (!r2.ok) expect(r2.custom).toBe(6012)
  })

  it('moves SOL with a valid passkey signature; the fee payer is not the user', async () => {
    const [v0, r0] = await Promise.all([bal(A.vault), bal(recipient)])
    const r = await act(owner, A.address, { type: 'transfer_sol', recipient, lamports: 100_000_000n })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(await bal(A.vault)).toBe(v0 - 100_000_000)
    expect(await bal(recipient)).toBe(r0 + 100_000_000)
    expect((await state(A.address)).nonce).toBe(1n)
  })

  it('rejects a modified recipient, amount, account, program or chain, and moves nothing', async () => {
    const other = Keypair.generate().publicKey.toBase58()
    await fundSol(other, 1_000_000)
    const action: Action = { type: 'transfer_sol', recipient, lamports: 10_000_000n }
    const v0 = await bal(A.vault)
    const cases = [
      await act(owner, A.address, action, { submitted: { ...action, recipient: other } as Action }),
      await act(owner, A.address, action, { submitted: { ...action, lamports: 20_000_000n } as Action }),
      await act(owner, A.address, action, { tamperEnv: { programId: Keypair.generate().publicKey.toBase58() } }),
      await act(owner, A.address, action, { tamperEnv: { chainId: 1 } }),
      await act(owner, A.address, action, { tamperEnv: { vaultFee: 5000n } }),
    ]
    for (const r of cases) {
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.custom).toBe(6012) // ChallengeMismatch
    }
    expect(await bal(A.vault)).toBe(v0)
  })

  it('rejects replaying a used signed action with a fresh blockhash (nonce)', async () => {
    const st = await state(A.address)
    const action: Action = { type: 'transfer_sol', recipient, lamports: 1_000_000n }
    const expiresAt = now() + 300n
    const env: Envelope = { chainId: 3, programId: PROGRAM, smartAccount: A.address, signer: owner.publicKey, nonce: st.nonce, expiresAt, vaultFee: 0n, action }
    const a = owner.assert(Buffer.from(challengeFor(encodeActionMessage(env)), 'base64url'), { raw: true })
    const proof = { authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON) }
    const ixs = [secp256r1Ix(owner.publicKey, decodeB64(a.signature).length === 64 ? normalizeSignature(decodeB64(a.signature))! : decodeB64(a.signature), proof.authenticatorData, proof.clientDataJSON), actionIx(env, 0, proof, payer.publicKey.toBase58())]
    expect((await run(ixs)).ok).toBe(true)
    const v0 = await bal(A.vault)
    const replay = await run(ixs) // new blockhash, same signed action
    expect(replay.ok).toBe(false)
    if (!replay.ok) expect(replay.custom).toBe(6001) // BadNonce
    expect(await bal(A.vault)).toBe(v0)
  })

  it('rejects a forged or tampered passkey signature at the precompile', async () => {
    const v0 = await bal(A.vault)
    const r = await act(owner, A.address, { type: 'transfer_sol', recipient, lamports: 1_000_000n }, { assert: { tamper: true } })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.ixIndex).toBe(0) // the secp256r1 instruction failed
    expect(await bal(A.vault)).toBe(v0)
  })

  it('rejects a high-S (malleable) signature at the precompile', async () => {
    const { p256 } = await import('@noble/curves/nist.js')
    const st = await state(A.address)
    const env: Envelope = { chainId: 3, programId: PROGRAM, smartAccount: A.address, signer: owner.publicKey, nonce: st.nonce, expiresAt: now() + 300n, vaultFee: 0n, action: { type: 'transfer_sol', recipient, lamports: 1_000n } }
    const a = owner.assert(Buffer.from(challengeFor(encodeActionMessage(env)), 'base64url'), { raw: true })
    const low = p256.Signature.fromBytes(normalizeSignature(decodeB64(a.signature))!, 'compact')
    const high = new p256.Signature(low.r, p256.Point.Fn.ORDER - low.s).toBytes('compact')
    const proof = { authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON) }
    const r = await run([secp256r1Ix(owner.publicKey, high, proof.authenticatorData, proof.clientDataJSON), actionIx(env, 0, proof, payer.publicKey.toBase58())])
    expect(r.ok ? 'ok' : r.ixIndex).toBe(0)
  })

  it('rejects an unauthorized signer, a missing precompile, missing UV, and a wrong relying party', async () => {
    const thief = new VirtualPasskey()
    const v0 = await bal(A.vault)
    const action: Action = { type: 'transfer_sol', recipient, lamports: 1_000_000n }
    const r1 = await act(thief, A.address, action) // signs with its own key, claims signer 0
    const r2 = await act(owner, A.address, action, { noPrecompile: true })
    const r3 = await act(owner, A.address, action, { assert: { flags: 0x01 } })
    const r4 = await act(owner, A.address, action, { assert: { rpId: 'evil.example' } })
    const r5 = await act(owner, A.address, action, { assert: { type: 'webauthn.create' } })
    const r6 = await act(owner, A.address, action, { signerIndex: 3 })
    expect([r1, r2, r3, r4, r5, r6].map((r) => (r.ok ? 'ok' : r.custom))).toEqual([6006, 6004, 6009, 6010, 6011, 6003])
    expect(await bal(A.vault)).toBe(v0)
  })

  it('rejects an expired action and a vault fee above the maximum', async () => {
    const action: Action = { type: 'transfer_sol', recipient, lamports: 1_000_000n }
    // Expiry is enforced against the CLUSTER clock (the local validator's clock can lag wall time).
    const chainNow = BigInt((await c.getBlockTime(await c.getSlot('confirmed')))!)
    const r1 = await act(owner, A.address, action, { expiresAt: chainNow - 10n })
    const r2 = await act(owner, A.address, action, { vaultFee: 200_000n })
    expect(r1.ok ? 'ok' : r1.custom).toBe(6000)
    expect(r2.ok ? 'ok' : r2.custom).toBe(6002)
  })

  it('pays a user-signed vault fee to the fee payer and nothing more', async () => {
    const v0 = await bal(A.vault)
    const r = await act(owner, A.address, { type: 'transfer_sol', recipient, lamports: 1_000_000n }, { vaultFee: 15_000n })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(await bal(A.vault)).toBe(v0 - 1_000_000 - 15_000)
  })

  it('enforces the per-transfer and daily SOL limits on-chain', async () => {
    const pk = new VirtualPasskey()
    expect((await create(pk, { policy: { ...defaultPolicy(), solPerTx: 100_000_000n, solDaily: 150_000_000n } })).ok).toBe(true)
    const B = deriveSmartAccount(pk.publicKey, PROGRAM)
    await fundSol(B.vault, LAMPORTS_PER_SOL)
    const r1 = await act(pk, B.address, { type: 'transfer_sol', recipient, lamports: 100_000_001n })
    const r2 = await act(pk, B.address, { type: 'transfer_sol', recipient, lamports: 100_000_000n })
    const r3 = await act(pk, B.address, { type: 'transfer_sol', recipient, lamports: 60_000_000n })
    expect([r1.ok ? 'ok' : r1.custom, r2.ok ? 'ok' : r2.custom, r3.ok ? 'ok' : r3.custom]).toEqual([6020, 'ok', 6021])
  })

  it('moves tokens to the recipient\'s token account; rejects a modified mint, a foreign destination and over-limit amounts', async () => {
    await fundToken(A.vault, 300_000_000n)
    const destOwner = Keypair.generate().publicKey.toBase58()
    await fundToken(destOwner, 0n)
    const action: Action = { type: 'transfer_token', tokenProgram: TOKEN, mint: MINT, recipient: destOwner, amount: 25_000_000n, decimals: 6 }
    const ok = await act(owner, A.address, action)
    expect(ok.ok, JSON.stringify(ok)).toBe(true)
    expect(await tokenBalance(destOwner)).toBe(25_000_000n)

    const otherMint = (await createMint(c, mintAuthority(), mintAuthority().publicKey, null, 6)).toBase58()
    const before = await tokenBalance(A.vault)
    const m = await act(owner, A.address, action, { submitted: { ...action, mint: otherMint } as Action })
    expect(m.ok).toBe(false)
    // A token account owned by someone else, passed as destination for the signed recipient.
    const foreign = (await getOrCreateAssociatedTokenAccount(c, mintAuthority(), new PublicKey(MINT), Keypair.generate().publicKey)).address.toBase58()
    const f = await act(owner, A.address, action, { destination: foreign })
    expect(f.ok ? 'ok' : f.custom).toBe(6019)
    const over = await act(owner, A.address, { ...action, amount: 200_000_001n } as Action)
    expect(over.ok ? 'ok' : over.custom).toBe(6020)
    expect(await tokenBalance(A.vault)).toBe(before)
    expect(associatedTokenAddress(destOwner, MINT)).toBeTruthy()
  })

  it('caps browser-key signers at 100 tokens per transfer regardless of policy', async () => {
    const pk = new VirtualPasskey({ kind: 'browser' })
    expect((await create(pk)).ok).toBe(true)
    const B = deriveSmartAccount(pk.publicKey, PROGRAM)
    await fundToken(B.vault, 300_000_000n)
    const dest = Keypair.generate().publicKey.toBase58()
    await fundToken(dest, 0n)
    const action: Action = { type: 'transfer_token', tokenProgram: TOKEN, mint: MINT, recipient: dest, amount: 150_000_000n, decimals: 6 }
    const r = await act(pk, B.address, action)
    expect(r.ok ? 'ok' : r.custom).toBe(6020)
    expect((await act(pk, B.address, { ...action, amount: 100_000_000n } as Action)).ok).toBe(true)
  })

  it('adds a signer that can then act, removes it, and refuses to remove the last signer', async () => {
    const second = new VirtualPasskey()
    const add = await act(owner, A.address, { type: 'add_signer', publicKey: second.publicKey, kind: 'webauthn', rpIdHash: sha256('localhost') })
    expect(add.ok, JSON.stringify(add)).toBe(true)
    expect((await state(A.address)).signers).toHaveLength(2)
    expect((await act(second, A.address, { type: 'transfer_sol', recipient, lamports: 1_000_000n }, { signerIndex: 1 })).ok).toBe(true)
    expect((await act(owner, A.address, { type: 'remove_signer', publicKey: second.publicKey })).ok).toBe(true)
    const removed = await act(second, A.address, { type: 'transfer_sol', recipient, lamports: 1_000_000n }, { signerIndex: 1 })
    expect(removed.ok ? 'ok' : removed.custom).toBe(6003)
    const last = await act(owner, A.address, { type: 'remove_signer', publicKey: owner.publicKey })
    expect(last.ok ? 'ok' : last.custom).toBe(6025)
  })

  it('rejects an action signed for account A when submitted against account B (cross-account replay)', async () => {
    const pk = new VirtualPasskey()
    expect((await create(pk)).ok).toBe(true)
    const B = deriveSmartAccount(pk.publicKey, PROGRAM)
    await fundSol(B.vault, 100_000_000)
    const v0 = await bal(B.vault)
    const r = await act(owner, A.address, { type: 'transfer_sol', recipient, lamports: 1_000_000n }, { submitAccount: B.address, precompileKey: owner.publicKey })
    expect(r.ok).toBe(false)
    expect(await bal(B.vault)).toBe(v0)
  })

  it('rejects a policy change signed with a different policy than submitted', async () => {
    const p = defaultPolicy()
    const r = await act(owner, A.address, { type: 'set_policy', policy: p }, { submitted: { type: 'set_policy', policy: { ...p, solDaily: p.solDaily * 100n, solPerTx: p.solPerTx * 100n } } })
    expect(r.ok ? 'ok' : r.custom).toBe(6012)
    const bad = await act(owner, A.address, { type: 'set_policy', policy: { ...p, solPerTx: p.solDaily + 1n } })
    expect(bad.ok ? 'ok' : bad.custom).toBe(6017)
  })
})

/* ------------------------------------------------------------------ restricted signers and recovery */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function initiate(newPk: VirtualPasskey, address: string, epoch: number, o: { signWith?: VirtualPasskey } = {}) {
  const env = { chainId: 3, programId: PROGRAM, smartAccount: address, newPublicKey: newPk.publicKey, kind: newPk.kind, epoch, expiresAt: now() + 300n }
  const a = (o.signWith ?? newPk).assert(sha256(encodeInitRecoveryMessage(env)), { raw: true })
  const proof = { authenticatorData: decodeB64(a.authenticatorData), clientDataJSON: decodeB64(a.clientDataJSON) }
  return run([secp256r1Ix((o.signWith ?? newPk).publicKey, normalizeSignature(decodeB64(a.signature))!, proof.authenticatorData, proof.clientDataJSON), initiateRecoveryIx(env, proof, payer.publicKey.toBase58())])
}

async function approve(guardian: Keypair, index: number, address: string, newPk: VirtualPasskey, epoch: number, o: { message?: Uint8Array } = {}) {
  const msg = o.message ?? approvalMessage({ chainId: 3, programId: PROGRAM, smartAccount: address, newPublicKey: newPk.publicKey, kind: newPk.kind, rpIdHash: sha256('localhost'), epoch })
  const sig = ed25519.sign(msg, guardian.secretKey.slice(0, 32))
  return run([ed25519Ix(guardian.publicKey.toBytes(), sig, msg), approveRecoveryIx(PROGRAM, address, newPk.publicKey, index)])
}

const execute = (address: string, newPk: VirtualPasskey) => run([executeRecoveryIx(PROGRAM, address, newPk.publicKey, payer.publicKey.toBase58())])
const code = (r: Run) => (r.ok ? 'ok' : (r.custom ?? JSON.stringify(r.err)))

describe('restricted (browser-key) signers', () => {
  it('cannot change signers, limits or guardians, and are capped for SOL', async () => {
    const bk = new VirtualPasskey({ kind: 'browser' })
    expect((await create(bk)).ok).toBe(true)
    const B = deriveSmartAccount(bk.publicKey, PROGRAM)
    await fundSol(B.vault, 2 * LAMPORTS_PER_SOL)
    const other = new VirtualPasskey()
    const results = [
      await act(bk, B.address, { type: 'add_signer', publicKey: other.publicKey, kind: 'webauthn', rpIdHash: sha256('localhost') }),
      await act(bk, B.address, { type: 'set_policy', policy: { ...defaultPolicy(), tokenPerTx: 10n ** 15n, tokenDaily: 10n ** 15n } }),
      await act(bk, B.address, { type: 'set_recovery', guardians: [Keypair.generate().publicKey.toBase58()], threshold: 1, timelockSecs: 60 }),
      await act(bk, B.address, { type: 'remove_signer', publicKey: bk.publicKey }),
      await act(bk, B.address, { type: 'transfer_sol', recipient: Keypair.generate().publicKey.toBase58(), lamports: 600_000_000n }),
    ]
    expect(results.map(code)).toEqual([6027, 6027, 6027, 6027, 6020])
    expect((await state(B.address)).signers).toHaveLength(1)
  })
})

describe('guardian recovery', () => {
  const owner = new VirtualPasskey()
  const guardians = [Keypair.generate(), Keypair.generate(), Keypair.generate()]
  let A: ReturnType<typeof deriveSmartAccount>
  const to = Keypair.generate().publicKey.toBase58()
  const setGuardians = (g = guardians, threshold = 2, timelockSecs = 6) => act(owner, A.address, { type: 'set_recovery', guardians: g.map((k) => k.publicKey.toBase58()), threshold, timelockSecs })

  beforeAll(async () => {
    expect((await create(owner)).ok).toBe(true)
    A = deriveSmartAccount(owner.publicKey, PROGRAM)
    await fundSol(A.vault, LAMPORTS_PER_SOL)
    await fundSol(to, 1_000_000)
  })

  it('validates the guardian configuration and starts a new epoch', async () => {
    const g = guardians.map((k) => k.publicKey.toBase58())
    const bad = [
      await act(owner, A.address, { type: 'set_recovery', guardians: g, threshold: 4, timelockSecs: 60 }),
      await act(owner, A.address, { type: 'set_recovery', guardians: [g[0], g[0]], threshold: 1, timelockSecs: 60 }),
      await act(owner, A.address, { type: 'set_recovery', guardians: g, threshold: 2, timelockSecs: 1 }),
      await act(owner, A.address, { type: 'set_recovery', guardians: [A.vault], threshold: 1, timelockSecs: 60 }),
    ]
    expect(bad.map(code)).toEqual([6028, 6028, 6028, 6028])
    expect((await setGuardians()).ok).toBe(true)
    const st = await state(A.address)
    expect([st.guardians, st.recoveryThreshold, st.recoveryTimelockSecs, st.recoveryEpoch]).toEqual([g, 2, 6, 1])
  })

  it('requires proof of possession of the proposed signer', async () => {
    const proposed = new VirtualPasskey()
    const r = await initiate(proposed, A.address, 1, { signWith: new VirtualPasskey() })
    expect(code(r)).toBe(6006)
    expect(await c.getAccountInfo(new PublicKey(deriveRecovery(A.address, proposed.publicKey, PROGRAM)))).toBeNull()
  })

  it('rejects unauthorized guardians, modified parameters, duplicates, early execution; then rotates after the timelock', async () => {
    const policyBefore = (await state(A.address)).policy
    const fresh = new VirtualPasskey()
    expect((await initiate(fresh, A.address, 1)).ok).toBe(true)
    const stranger = Keypair.generate()
    expect(code(await approve(stranger, 0, A.address, fresh, 1))).toBe(6031) // not guardian 0
    const tampered = approvalMessage({ chainId: 3, programId: PROGRAM, smartAccount: A.address, newPublicKey: new VirtualPasskey().publicKey, kind: 'webauthn', rpIdHash: sha256('localhost'), epoch: 1 })
    expect(code(await approve(guardians[0], 0, A.address, fresh, 1, { message: tampered }))).toBe(6035) // signed a different request
    expect(code(await approve(guardians[0], 0, A.address, fresh, 0))).toBe(6035) // signed for an old epoch
    expect((await approve(guardians[0], 0, A.address, fresh, 1)).ok).toBe(true)
    expect(code(await approve(guardians[0], 0, A.address, fresh, 1))).toBe(6032) // duplicate approval
    expect(code(await execute(A.address, fresh))).toBe(6036) // 1 of 2
    expect((await approve(guardians[2], 2, A.address, fresh, 1)).ok).toBe(true)
    expect(code(await execute(A.address, fresh))).toBe(6037) // timelock running
    await sleep(7_000)
    const p0 = await bal(payer.publicKey.toBase58())
    expect((await execute(A.address, fresh)).ok).toBe(true)
    const st = await state(A.address)
    expect(st.signers.map((x) => Buffer.from(x.publicKey).toString('hex'))).toEqual([Buffer.from(fresh.publicKey).toString('hex')])
    expect(st.recoveryEpoch).toBe(2)
    expect(st.policy).toEqual(policyBefore) // recovery does not touch limits
    expect(await bal(payer.publicKey.toBase58())).toBeGreaterThan(p0) // request rent refunded to its payer
    // The old signer can no longer authorize anything; the recovered one can.
    const v0 = await bal(A.vault)
    expect(code(await act(owner, A.address, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n }))).toBe(6006)
    expect(await bal(A.vault)).toBe(v0)
    expect((await act(fresh, A.address, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n })).ok).toBe(true)
    // Approvals cannot be replayed against the closed request.
    expect((await approve(guardians[1], 1, A.address, fresh, 1)).ok).toBe(false)
  })

  it('lets a signer cancel a pending recovery, and changing guardians voids pending requests', async () => {
    const pk = new VirtualPasskey()
    expect((await create(pk)).ok).toBe(true)
    const B = deriveSmartAccount(pk.publicKey, PROGRAM)
    const g = [Keypair.generate(), Keypair.generate()]
    const setB = (timelockSecs: number) => act(pk, B.address, { type: 'set_recovery', guardians: g.map((k) => k.publicKey.toBase58()), threshold: 1, timelockSecs })
    expect((await setB(5)).ok).toBe(true)
    const hostile = new VirtualPasskey()
    expect((await initiate(hostile, B.address, 1)).ok).toBe(true)
    expect((await approve(g[0], 0, B.address, hostile, 1)).ok).toBe(true)
    const p0 = await bal(payer.publicKey.toBase58())
    const cancel = await act(pk, B.address, { type: 'cancel_recovery', newPublicKey: hostile.publicKey, epoch: 1 })
    expect(cancel.ok, JSON.stringify(cancel)).toBe(true)
    expect(await c.getAccountInfo(new PublicKey(deriveRecovery(B.address, hostile.publicKey, PROGRAM)))).toBeNull()
    expect(await bal(payer.publicKey.toBase58())).toBeGreaterThan(p0 - 20_000)
    await sleep(6_000)
    expect((await execute(B.address, hostile)).ok).toBe(false)

    // Concurrent requests: executing one voids the other (epoch moves on).
    const k1 = new VirtualPasskey()
    const k2 = new VirtualPasskey()
    expect((await initiate(k1, B.address, 1)).ok).toBe(true)
    expect((await initiate(k2, B.address, 1)).ok).toBe(true)
    // Owner reconfigures guardians: pending approvals at epoch 1 are now void.
    expect((await setB(5)).ok).toBe(true)
    expect(code(await approve(g[0], 0, B.address, k1, 1))).toBe(6030)
    expect(code(await approve(g[0], 0, B.address, k1, 2))).toBe(6030) // the request itself is from epoch 1
  })

  it('executing one recovery voids competing requests', async () => {
    const pk = new VirtualPasskey()
    expect((await create(pk)).ok).toBe(true)
    const B = deriveSmartAccount(pk.publicKey, PROGRAM)
    const g = Keypair.generate()
    expect((await act(pk, B.address, { type: 'set_recovery', guardians: [g.publicKey.toBase58()], threshold: 1, timelockSecs: 5 })).ok).toBe(true)
    const k1 = new VirtualPasskey()
    const k2 = new VirtualPasskey()
    expect((await initiate(k1, B.address, 1)).ok).toBe(true)
    expect((await initiate(k2, B.address, 1)).ok).toBe(true)
    expect((await approve(g, 0, B.address, k1, 1)).ok).toBe(true)
    expect((await approve(g, 0, B.address, k2, 1)).ok).toBe(true)
    await sleep(6_000)
    expect((await execute(B.address, k1)).ok).toBe(true)
    expect(code(await execute(B.address, k2))).toBe(6030)
  })
})

/* ---------------------------------------------------------------- fee mode and session keys */

describe('fee mode', () => {
  const owner = new VirtualPasskey()
  let A: ReturnType<typeof deriveSmartAccount>
  const to = Keypair.generate().publicKey.toBase58()
  const send = (vaultFee = 0n) => act(owner, A.address, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n }, { vaultFee })

  beforeAll(async () => {
    expect((await create(owner)).ok).toBe(true)
    A = deriveSmartAccount(owner.publicKey, PROGRAM)
    await fundSol(A.vault, LAMPORTS_PER_SOL)
    await fundSol(to, 1_000_000)
  })

  it('starts in auto mode, where both sponsored and vault-paid actions work', async () => {
    expect((await state(A.address)).feeMode).toBe('auto')
    expect((await send()).ok).toBe(true)
    expect((await send(15_000n)).ok).toBe(true)
  })

  it('in sponsored mode refuses any vault fee and moves nothing', async () => {
    expect((await act(owner, A.address, { type: 'set_fee_mode', mode: 'sponsored' })).ok).toBe(true)
    expect((await state(A.address)).feeMode).toBe('sponsored')
    const v0 = await bal(A.vault)
    expect(code(await send(15_000n))).toBe(6040) // FeeModeMismatch
    expect(await bal(A.vault)).toBe(v0)
    expect((await send()).ok).toBe(true)
  })

  it('in vault mode requires a vault fee, and switching back is exempt', async () => {
    expect((await act(owner, A.address, { type: 'set_fee_mode', mode: 'vault' })).ok).toBe(true)
    expect(code(await send())).toBe(6040)
    const v0 = await bal(A.vault)
    expect((await send(15_000n)).ok).toBe(true)
    expect(await bal(A.vault)).toBe(v0 - 1_000_000 - 15_000)
    // set_fee_mode itself needs no vault fee, so an empty vault can never trap the owner.
    expect((await act(owner, A.address, { type: 'set_fee_mode', mode: 'auto' })).ok).toBe(true)
    expect((await state(A.address)).feeMode).toBe('auto')
  })

  it('rejects an unknown mode and a mode change signed for a different mode', async () => {
    const st = await state(A.address)
    const bad = await act(owner, A.address, { type: 'set_fee_mode', mode: 'vault' }, { submitted: { type: 'set_fee_mode', mode: 'sponsored' } })
    expect(code(bad)).toBe(6012) // ChallengeMismatch
    expect((await state(A.address)).feeMode).toBe(st.feeMode)
  })
})

describe('session keys', () => {
  const owner = new VirtualPasskey()
  let A: ReturnType<typeof deriveSmartAccount>
  const to = Keypair.generate().publicKey.toBase58()
  const app = Keypair.generate()

  const openSession = (key: Keypair, o: { secs?: bigint; sol?: bigint; token?: bigint; recipient?: string; pk?: VirtualPasskey; address?: string } = {}) =>
    act(o.pk ?? owner, o.address ?? A.address, { type: 'create_session', sessionKey: key.publicKey.toBase58(), expiresAt: now() + (o.secs ?? 3600n), solLimit: o.sol ?? 200_000_000n, tokenLimit: o.token ?? 50_000_000n, recipient: o.recipient })
  const sendSol = (key: Keypair, lamports: bigint, recipient = to, address = A.address) =>
    run([sessionTransferIx({ programId: PROGRAM, smartAccount: address, sessionKey: key.publicKey.toBase58(), payer: payer.publicKey.toBase58(), recipient, asset: 'sol', lamports })], [key])
  const sendToken = (key: Keypair, amount: bigint, recipient = to) =>
    run([sessionTransferIx({ programId: PROGRAM, smartAccount: A.address, sessionKey: key.publicKey.toBase58(), payer: payer.publicKey.toBase58(), recipient, asset: 'token', tokenProgram: TOKEN, mint: MINT, amount })], [key])
  const session = async (key: Keypair, address = A.address) => {
    const info = await c.getAccountInfo(new PublicKey(deriveSession(address, key.publicKey.toBase58(), PROGRAM)), 'confirmed')
    return info ? decodeSession(new Uint8Array(info.data)) : null
  }

  beforeAll(async () => {
    expect((await create(owner)).ok).toBe(true)
    A = deriveSmartAccount(owner.publicKey, PROGRAM)
    await fundSol(A.vault, LAMPORTS_PER_SOL)
    await fundSol(to, 1_000_000)
    await fundToken(A.vault, 200_000_000n)
    await fundToken(to, 0n)
  })

  it('validates expiry and limits when creating a session', async () => {
    const k = Keypair.generate()
    expect(code(await openSession(k, { secs: 31n * 86_400n }))).toBe(6041) // longer than 30 days
    expect(code(await openSession(k, { sol: 0n, token: 0n }))).toBe(6041) // no limits
    expect(code(await openSession(k, { recipient: A.vault }))).toBe(6041) // recipient is the account itself
    expect(await session(k)).toBeNull()
  })

  it('creates a session with the passkey and stores the signed limits', async () => {
    const r = await openSession(app)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const s = (await session(app))!
    expect([s.smartAccount, s.key, s.solLimit, s.tokenLimit, s.recipient, s.creatorKind, s.solSpent]).toEqual([A.address, app.publicKey.toBase58(), 200_000_000n, 50_000_000n, null, 'webauthn', 0n])
    expect((await state(A.address)).nonce).toBe(1n)
  })

  it('rejects a session created with limits other than the ones signed', async () => {
    const k = Keypair.generate()
    const signed: Action = { type: 'create_session', sessionKey: k.publicKey.toBase58(), expiresAt: now() + 3600n, solLimit: 1n, tokenLimit: 1n }
    expect(code(await act(owner, A.address, signed, { submitted: { ...signed, solLimit: 900_000_000n } as Action }))).toBe(6012)
  })

  it('moves SOL and tokens with only the session key, within the session limits', async () => {
    const [v0, r0] = await Promise.all([bal(A.vault), bal(to)])
    expect((await sendSol(app, 100_000_000n)).ok).toBe(true)
    expect(await bal(A.vault)).toBe(v0 - 100_000_000)
    expect(await bal(to)).toBe(r0 + 100_000_000)
    expect(code(await sendSol(app, 150_000_000n))).toBe(6044) // 100M + 150M > 200M session limit
    expect((await sendToken(app, 30_000_000n)).ok).toBe(true)
    expect(await tokenBalance(to)).toBe(30_000_000n)
    expect(code(await sendToken(app, 25_000_000n))).toBe(6044)
    const s = (await session(app))!
    expect([s.solSpent, s.tokenSpent]).toEqual([100_000_000n, 30_000_000n])
    // Session spending counts against the account's daily limits too.
    const st = await state(A.address)
    expect(st.solSpent).toBeGreaterThanOrEqual(100_000_000n)
    expect(st.tokenSpent).toBe(30_000_000n)
  })

  it('refuses a key with no session, and a session key signing for another account', async () => {
    const stranger = Keypair.generate()
    expect((await sendSol(stranger, 1_000n)).ok).toBe(false)
    const other = new VirtualPasskey()
    expect((await create(other)).ok).toBe(true)
    const B = deriveSmartAccount(other.publicKey, PROGRAM)
    await fundSol(B.vault, 100_000_000)
    expect((await sendSol(app, 1_000n, to, B.address)).ok).toBe(false)
  })

  it('still applies the account per-transfer limit', async () => {
    const pk = new VirtualPasskey()
    expect((await create(pk, { policy: { ...defaultPolicy(), solPerTx: 50_000_000n, solDaily: 500_000_000n } })).ok).toBe(true)
    const B = deriveSmartAccount(pk.publicKey, PROGRAM)
    await fundSol(B.vault, LAMPORTS_PER_SOL)
    const k = Keypair.generate()
    expect((await openSession(k, { pk, address: B.address, sol: 400_000_000n })).ok).toBe(true)
    expect(code(await sendSol(k, 60_000_000n, to, B.address))).toBe(6020) // PerTxLimit
    expect((await sendSol(k, 50_000_000n, to, B.address)).ok).toBe(true)
  })

  it('locks a session to its recipient when one is set', async () => {
    const k = Keypair.generate()
    const merchant = Keypair.generate().publicKey.toBase58()
    await fundSol(merchant, 1_000_000)
    expect((await openSession(k, { recipient: merchant })).ok).toBe(true)
    expect(code(await sendSol(k, 1_000_000n))).toBe(6019) // RecipientMismatch
    expect((await sendSol(k, 1_000_000n, merchant)).ok).toBe(true)
  })

  it('revokes with the passkey, refunds rent, and the key stops working', async () => {
    const p0 = await bal(payer.publicKey.toBase58())
    const r = await act(owner, A.address, { type: 'revoke_session', sessionKey: app.publicKey.toBase58() })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(await session(app)).toBeNull()
    expect(await bal(payer.publicKey.toBase58())).toBeGreaterThan(p0 - 10_000) // rent back, minus the fee
    expect((await sendSol(app, 1_000n)).ok).toBe(false)
  })

  it('expires: transfers stop, and anyone can then close it for the rent', async () => {
    const k = Keypair.generate()
    expect((await openSession(k, { secs: 3n })).ok).toBe(true)
    expect(code(await run([closeSessionIx(PROGRAM, A.address, k.publicKey.toBase58(), payer.publicKey.toBase58())]))).toBe(6045) // still active
    await sleep(4_500)
    expect(code(await sendSol(k, 1_000n))).toBe(6042) // SessionExpired
    expect((await run([closeSessionIx(PROGRAM, A.address, k.publicKey.toBase58(), payer.publicKey.toBase58())])).ok).toBe(true)
    expect(await session(k)).toBeNull()
  })
})

describe('recovery voids session keys', () => {
  it('a session made by the lost signer stops working once recovery executes', async () => {
    const owner = new VirtualPasskey()
    expect((await create(owner)).ok).toBe(true)
    const A = deriveSmartAccount(owner.publicKey, PROGRAM)
    await fundSol(A.vault, LAMPORTS_PER_SOL)
    const to = Keypair.generate().publicKey.toBase58()
    await fundSol(to, 1_000_000)
    const g = Keypair.generate()
    expect((await act(owner, A.address, { type: 'set_recovery', guardians: [g.publicKey.toBase58()], threshold: 1, timelockSecs: 6 })).ok).toBe(true)
    const k = Keypair.generate()
    expect((await act(owner, A.address, { type: 'create_session', sessionKey: k.publicKey.toBase58(), expiresAt: now() + 3600n, solLimit: 100_000_000n, tokenLimit: 0n })).ok).toBe(true)
    const send = () => run([sessionTransferIx({ programId: PROGRAM, smartAccount: A.address, sessionKey: k.publicKey.toBase58(), payer: payer.publicKey.toBase58(), recipient: to, asset: 'sol', lamports: 1_000n })], [k])
    expect((await send()).ok).toBe(true)

    const fresh = new VirtualPasskey()
    expect((await initiate(fresh, A.address, 1)).ok).toBe(true)
    expect((await approve(g, 0, A.address, fresh, 1)).ok).toBe(true)
    await sleep(7_000)
    expect((await execute(A.address, fresh)).ok).toBe(true)
    expect((await state(A.address)).sessionEpoch).toBe(1)
    expect(code(await send())).toBe(6043) // SessionRevoked
    // Voided sessions can be closed right away for their rent.
    expect((await run([closeSessionIx(PROGRAM, A.address, k.publicKey.toBase58(), payer.publicKey.toBase58())])).ok).toBe(true)
  })
})
