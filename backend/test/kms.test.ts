/**
 * KMS signer contract tests. FakeKms is a SIMULATED AWS KMS (local Ed25519 keys behind the real
 * @aws-sdk/client-kms command objects). It verifies our adapter's contract, not AWS itself:
 * live AWS KMS signing is unverified (no AWS credentials were available).
 */
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest'
import { readFileSync } from 'node:fs'
import { Keypair } from '@solana/web3.js'
import { ed25519 } from '@noble/curves/ed25519.js'
import { CreateKeyCommand, GetPublicKeyCommand, SignCommand } from '@aws-sdk/client-kms'
import { AwsKmsGuardianStore, AwsKmsSigner, SignerError, type KmsLike } from '../src/gateway/solana/signer'
import { loadConfig } from '../src/configuration/config'
import { createApp } from '../src/app'
import type { Ctx } from '../src/configuration/context'
import { Api, closeCtx, fundSol, newAccount, signedRelay, testCtx, testEnv, waitFor } from './helpers'

const SPKI = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])

class FakeKms implements KmsLike {
  keys = new Map<string, { secret: Uint8Array; spec: string }>()
  corrupt = false
  calls: string[] = []
  add(id: string, secret: Uint8Array, spec = 'ECC_NIST_EDWARDS25519') {
    this.keys.set(id, { secret, spec })
  }
  async send(cmd: any) {
    this.calls.push(cmd.constructor.name)
    if (cmd instanceof CreateKeyCommand) {
      const id = `fake-${this.keys.size + 1}`
      this.add(id, ed25519.utils.randomSecretKey())
      return { KeyMetadata: { KeyId: id } }
    }
    const k = this.keys.get(cmd.input.KeyId)
    if (!k) throw new Error('NotFoundException')
    if (cmd instanceof GetPublicKeyCommand)
      return { KeySpec: k.spec, KeyUsage: 'SIGN_VERIFY', SigningAlgorithms: k.spec === 'ECC_NIST_EDWARDS25519' ? ['ED25519_SHA_512', 'ED25519_PH_SHA_512'] : ['ECDSA_SHA_256'], PublicKey: new Uint8Array([...SPKI, ...ed25519.getPublicKey(k.secret)]) }
    if (cmd instanceof SignCommand) {
      expect(cmd.input.MessageType).toBe('RAW')
      expect(cmd.input.SigningAlgorithm).toBe('ED25519_SHA_512')
      const sig = ed25519.sign(cmd.input.Message as Uint8Array, k.secret)
      if (this.corrupt) sig[0] ^= 1
      return { Signature: sig }
    }
    throw new Error('unsupported')
  }
}

describe('AWS KMS signer adapter (simulated KMS)', () => {
  it('opens an Ed25519 key, signs pure Ed25519 over RAW messages, and fails closed on a bad signature or wrong key spec', async () => {
    const kms = new FakeKms()
    kms.add('pm', ed25519.utils.randomSecretKey())
    kms.add('ec', ed25519.utils.randomSecretKey(), 'ECC_NIST_P256')
    const s = await AwsKmsSigner.open(kms, 'pm')
    const msg = new TextEncoder().encode('solana message bytes')
    expect(ed25519.verify(await s.sign(msg), msg, s.publicKey.toBytes())).toBe(true)
    await expect(AwsKmsSigner.open(kms, 'ec')).rejects.toBeInstanceOf(SignerError)
    kms.corrupt = true
    await expect(s.sign(msg)).rejects.toBeInstanceOf(SignerError)
  })

  it('creates one guardian key per account in KMS and stores only a reference', async () => {
    const kms = new FakeKms()
    const store = new AwsKmsGuardianStore(kms)
    const k = await store.create('acct')
    expect(k.ref).toMatch(/^aws-kms:fake-/)
    const signer = await store.signer(k.ref)
    expect(signer.publicKey.toBase58()).toBe(k.publicKey)
  })

  it('production configuration fails closed without secure signing', () => {
    const base = { ...testEnv(), NODE_ENV: 'production', IP_HASH_SECRET: 'x'.repeat(32), OTP_PEPPER: 'y'.repeat(32) }
    expect(() => loadConfig({ ...base, PAYMASTER_SIGNER: 'local' } as never)).toThrow(/development-only/)
    expect(() => loadConfig({ ...base, PAYMASTER_SIGNER: 'aws-kms', GUARDIAN_SIGNER: 'local', DEVNET_PAYMASTER_KMS_KEY_ID: 'k' } as never)).toThrow(/GUARDIAN_SIGNER=local/)
    expect(() => loadConfig({ ...base, PAYMASTER_SIGNER: 'aws-kms', GUARDIAN_SIGNER: 'aws-kms' } as never)).toThrow(/KMS_KEY_ID/)
    expect(() => loadConfig({ ...base, PAYMASTER_SIGNER: 'aws-kms', GUARDIAN_SIGNER: 'aws-kms', DEVNET_PAYMASTER_KMS_KEY_ID: 'k', EMAIL_PROVIDER: 'console' } as never)).toThrow(/console/)
    expect(() => loadConfig({ ...base, PAYMASTER_SIGNER: 'aws-kms', GUARDIAN_SIGNER: 'aws-kms', DEVNET_PAYMASTER_KMS_KEY_ID: 'k', OTP_PEPPER: 'dev-only-otp-pepper-change-me' } as never)).toThrow(/OTP_PEPPER/)
    expect(() => loadConfig({ ...base, PAYMASTER_SIGNER: 'aws-kms', GUARDIAN_SIGNER: 'aws-kms', DEVNET_PAYMASTER_KMS_KEY_ID: 'k' } as never)).not.toThrow()
  })
})

describe('relaying with the paymaster behind the KMS interface', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  const kms = new FakeKms()
  beforeAll(async () => {
    // The simulated KMS holds the funded dev paymaster key, so the real chain accepts its signatures.
    const secret = Uint8Array.from(JSON.parse(readFileSync(inject('paymasterPath'), 'utf8'))).slice(0, 32)
    kms.add('paymaster', secret)
    ctx = await testCtx({ PAYMASTER_SIGNER: 'aws-kms', DEVNET_PAYMASTER_KMS_KEY_ID: 'paymaster' }, { kms })
    app = createApp(ctx)
  })
  afterAll(() => closeCtx(ctx))

  it('creates an account and confirms a sponsored transfer signed through KMS Sign calls', async () => {
    expect(ctx.chains.devnet!.paymaster!.kind).toBe('aws-kms')
    const api = new Api(app)
    const { pk, vault } = await newAccount(api)
    await fundSol(vault, 20_000_000)
    const to = Keypair.generate().publicKey.toBase58()
    await fundSol(to, 1_000_000)
    const r = await api.post('/v1/relay', await signedRelay(api, pk, { type: 'transfer_sol', recipient: to, lamports: 1_000_000n }))
    expect((await waitFor(ctx, api, r.body.id)).status).toBe('confirmed')
    expect(kms.calls.filter((c) => c === 'SignCommand').length).toBeGreaterThanOrEqual(2)
  })
})
