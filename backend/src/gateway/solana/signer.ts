/**
 * Service signing: the paymaster (fee payer) and email-guardian keys.
 *
 * Signers receive message bytes and return a 64-byte Ed25519 signature. Every signature is
 * verified locally against the expected public key before it is used, so a misbehaving signer
 * (wrong key, wrong algorithm, pre-hashed signing) fails closed instead of producing a bad tx.
 *
 *  - AwsKmsSigner: AWS KMS key spec ECC_NIST_EDWARDS25519, algorithm ED25519_SHA_512 with
 *    MessageType RAW (pure Ed25519, as Solana requires). Key bytes never leave KMS.
 *    Verified against AWS documentation and the SDK's enums; NOT verified against a live AWS
 *    account (no credentials were available).
 *  - LocalDevSigner: a key file for local development and tests ONLY. loadConfig() refuses it
 *    in production and on mainnet. It is not key management.
 */
import { PublicKey } from '@solana/web3.js'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ed25519 } from '@noble/curves/ed25519.js'
import { CreateKeyCommand, GetPublicKeyCommand, KMSClient, SignCommand } from '@aws-sdk/client-kms'

export interface ServiceSigner {
  readonly publicKey: PublicKey
  readonly kind: 'local-dev' | 'aws-kms'
  sign(message: Uint8Array): Promise<Uint8Array>
}

export class SignerError extends Error {}

function checked(pub: PublicKey, message: Uint8Array, sig: Uint8Array) {
  if (sig.length !== 64 || !ed25519.verify(sig, message, pub.toBytes())) throw new SignerError('Service signer returned an invalid Ed25519 signature')
  return sig
}

export class LocalDevSigner implements ServiceSigner {
  readonly kind = 'local-dev' as const
  readonly publicKey: PublicKey
  #secret: Uint8Array
  /** `source` is a keypair file path, or the keypair JSON itself (for hosts that only offer env secrets). */
  constructor(source: string) {
    const raw = Uint8Array.from(JSON.parse(source.trimStart().startsWith('[') ? source : readFileSync(source, 'utf8')))
    this.#secret = raw.slice(0, 32)
    this.publicKey = new PublicKey(ed25519.getPublicKey(this.#secret))
  }
  async sign(message: Uint8Array) {
    return checked(this.publicKey, message, ed25519.sign(message, this.#secret))
  }
}

/** Minimal surface of KMSClient, so tests can substitute a labelled fake. */
export interface KmsLike {
  send(cmd: unknown): Promise<any>
}

/** DER SubjectPublicKeyInfo for Ed25519 is a fixed 12-byte prefix + the 32-byte key. */
export function ed25519FromSpki(spki: Uint8Array) {
  const prefix = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]
  if (spki.length !== 44 || !prefix.every((b, i) => spki[i] === b)) throw new SignerError('KMS key is not an Ed25519 public key')
  return spki.slice(12)
}

export class AwsKmsSigner implements ServiceSigner {
  readonly kind = 'aws-kms' as const
  private constructor(
    private kms: KmsLike,
    private keyId: string,
    readonly publicKey: PublicKey,
  ) {}
  /** Fetches and checks the public key. Throws (fail closed) if the key is not Ed25519 SIGN_VERIFY. */
  static async open(kms: KmsLike, keyId: string) {
    const r = await kms.send(new GetPublicKeyCommand({ KeyId: keyId }))
    if (r.KeySpec !== 'ECC_NIST_EDWARDS25519' || r.KeyUsage !== 'SIGN_VERIFY') throw new SignerError(`KMS key ${keyId} is not an ECC_NIST_EDWARDS25519 signing key`)
    if (!(r.SigningAlgorithms ?? []).includes('ED25519_SHA_512')) throw new SignerError(`KMS key ${keyId} does not offer ED25519_SHA_512`)
    return new AwsKmsSigner(kms, keyId, new PublicKey(ed25519FromSpki(new Uint8Array(r.PublicKey))))
  }
  async sign(message: Uint8Array) {
    const r = await this.kms.send(new SignCommand({ KeyId: this.keyId, Message: message, MessageType: 'RAW', SigningAlgorithm: 'ED25519_SHA_512' }))
    return checked(this.publicKey, message, new Uint8Array(r.Signature))
  }
}

export const awsKms = (region?: string): KmsLike => new KMSClient(region ? { region } : {})

/* ---------------------------------------------------------------- guardian keys */

/** One Ed25519 key per opted-in account. The database stores only `ref`. */
export interface GuardianKeyStore {
  readonly kind: 'local-dev' | 'aws-kms'
  create(label: string): Promise<{ ref: string; publicKey: string }>
  signer(ref: string): Promise<ServiceSigner>
}

export class LocalDevGuardianStore implements GuardianKeyStore {
  readonly kind = 'local-dev' as const
  constructor(private dir: string) {}
  async create() {
    mkdirSync(this.dir, { recursive: true })
    const ref = `dev:${randomUUID()}`
    const secret = ed25519.utils.randomSecretKey()
    writeFileSync(join(this.dir, `${ref.slice(4)}.json`), JSON.stringify(Array.from(secret)), { mode: 0o600 })
    return { ref, publicKey: new PublicKey(ed25519.getPublicKey(secret)).toBase58() }
  }
  async signer(ref: string) {
    if (!ref.startsWith('dev:')) throw new SignerError('Not a development guardian key')
    const p = join(this.dir, `${ref.slice(4)}.json`)
    if (!existsSync(p)) throw new SignerError('Guardian key not found')
    return new LocalDevSigner(p)
  }
}

export class AwsKmsGuardianStore implements GuardianKeyStore {
  readonly kind = 'aws-kms' as const
  constructor(private kms: KmsLike) {}
  async create(label: string) {
    const r = await this.kms.send(
      new CreateKeyCommand({ KeySpec: 'ECC_NIST_EDWARDS25519', KeyUsage: 'SIGN_VERIFY', Description: `Klyro email guardian ${label}`, Tags: [{ TagKey: 'klyro', TagValue: 'email-guardian' }] }),
    )
    const id = r.KeyMetadata?.KeyId as string
    const s = await AwsKmsSigner.open(this.kms, id)
    return { ref: `aws-kms:${id}`, publicKey: s.publicKey.toBase58() }
  }
  async signer(ref: string) {
    if (!ref.startsWith('aws-kms:')) throw new SignerError('Not a KMS guardian key')
    return AwsKmsSigner.open(this.kms, ref.slice('aws-kms:'.length))
  }
}
