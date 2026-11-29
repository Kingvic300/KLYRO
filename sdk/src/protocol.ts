/**
 * Klyro signed-action protocol, v1. Shared by the app, the SDK and the relayer, and
 * mirrored byte-for-byte by the on-chain program (contracts/programs/klyro/src/lib.rs).
 *
 * The passkey signs a WebAuthn assertion whose challenge is sha256(message), where
 *
 *   message = "KLYRO_V1" ‖ op u8 ‖ chainId u8 ‖ programId[32] ‖ smartAccount[32] ‖ signer[33]
 *             ‖ nonce u64le ‖ expiresAt i64le ‖ vaultFee u64le ‖ payload
 *
 * The program rebuilds the message from its own arguments and account keys, so a relayer
 * cannot change a recipient, amount, mint, account, chain or program after signing.
 */
import { concat, enc, fromB58, sha256, toB58, toB64url } from './bytes.js'
import { findProgramAddress, PROGRAMS } from './chain.js'

export const DOMAIN = enc.encode('KLYRO_V1')
export const CHAIN_IDS = { mainnet: 1, devnet: 2, localnet: 3 } as const
export type ChainName = keyof typeof CHAIN_IDS

export const OP = { create: 1, transfer_sol: 2, transfer_token: 3, add_signer: 4, remove_signer: 5, set_policy: 6, set_recovery: 7, init_recovery: 8, cancel_recovery: 9, create_session: 10, revoke_session: 11, set_fee_mode: 12 } as const
export const FEE_MODE = { auto: 0, sponsored: 1, vault: 2 } as const
export type FeeModeName = keyof typeof FEE_MODE
/** Longest a session key may live (the program's MAX_SESSION_SECS). */
export const MAX_SESSION_SECS = 30 * 86_400
const DEFAULT_KEY = '11111111111111111111111111111111'
export const ED25519_PROGRAM = 'Ed25519SigVerify111111111111111111111111111'
export const KIND = { webauthn: 0, browser: 1 } as const
export type SignerKindName = keyof typeof KIND
export const INSTRUCTIONS_SYSVAR = 'Sysvar1nstructions1111111111111111111111111'
export const MAX_VAULT_FEE = 100_000n

export interface Policy {
  solPerTx: bigint
  solDaily: bigint
  tokenMint: string
  tokenPerTx: bigint
  tokenDaily: bigint
}

export type Action =
  | { type: 'transfer_sol'; recipient: string; lamports: bigint }
  | { type: 'transfer_token'; tokenProgram: string; mint: string; recipient: string; amount: bigint; decimals: number }
  | { type: 'add_signer'; publicKey: Uint8Array; kind: SignerKindName; rpIdHash: Uint8Array }
  | { type: 'remove_signer'; publicKey: Uint8Array }
  | { type: 'set_policy'; policy: Policy }
  | { type: 'set_recovery'; guardians: string[]; threshold: number; timelockSecs: number }
  | { type: 'cancel_recovery'; newPublicKey: Uint8Array; epoch: number }
  /** `recipient` omitted = any recipient. */
  | { type: 'create_session'; sessionKey: string; expiresAt: bigint; solLimit: bigint; tokenLimit: bigint; recipient?: string }
  | { type: 'revoke_session'; sessionKey: string }
  | { type: 'set_fee_mode'; mode: FeeModeName }

export interface Envelope {
  chainId: number
  programId: string
  smartAccount: string
  /** Compressed P-256 key of the signing signer (33 bytes). */
  signer: Uint8Array
  nonce: bigint
  expiresAt: bigint
  vaultFee: bigint
  action: Action
}

/* ---------------------------------------------------------------- little-endian helpers */

const u8 = (n: number) => Uint8Array.of(n & 0xff)
function u64(n: bigint) {
  if (n < 0n || n > 0xffff_ffff_ffff_ffffn) throw new RangeError('u64 out of range')
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, n, true)
  return b
}
function i64(n: bigint) {
  if (n < -(2n ** 63n) || n >= 2n ** 63n) throw new RangeError('i64 out of range')
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigInt64(0, n, true)
  return b
}
const u32 = (n: number) => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  return b
}
const key = (s: string) => {
  const b = fromB58(s)
  if (b.length !== 32) throw new Error(`Not a 32-byte address: ${s}`)
  return b
}
function fixed(b: Uint8Array, n: number, what: string) {
  if (b.length !== n) throw new Error(`${what} must be ${n} bytes`)
  return b
}
const vec = (b: Uint8Array) => concat(u32(b.length), b)

function sessionArgs(a: { expiresAt: bigint; solLimit: bigint; tokenLimit: bigint; recipient?: string }) {
  return concat(i64(a.expiresAt), u64(a.solLimit), u64(a.tokenLimit), key(a.recipient ?? DEFAULT_KEY))
}

export function policyBytes(p: Policy) {
  return concat(u64(p.solPerTx), u64(p.solDaily), key(p.tokenMint), u64(p.tokenPerTx), u64(p.tokenDaily))
}

/* ---------------------------------------------------------------- addresses */

export function deriveSmartAccount(publicKey: Uint8Array, programId: string) {
  const seedHash = sha256(fixed(publicKey, 33, 'publicKey'))
  const [address, bump] = findProgramAddress([enc.encode('smart_account'), seedHash], programId)
  const [vault, vaultBump] = findProgramAddress([enc.encode('vault'), fromB58(address)], programId)
  return { address, vault, bump, vaultBump, seedHash }
}

/* ---------------------------------------------------------------- messages */

function header(op: number, e: { chainId: number; programId: string; smartAccount: string; signer: Uint8Array; nonce: bigint; expiresAt: bigint; vaultFee: bigint }) {
  return concat(DOMAIN, u8(op), u8(e.chainId), key(e.programId), key(e.smartAccount), fixed(e.signer, 33, 'signer'), u64(e.nonce), i64(e.expiresAt), u64(e.vaultFee))
}

export function actionPayload(a: Action): Uint8Array {
  switch (a.type) {
    case 'transfer_sol':
      return concat(key(a.recipient), u64(a.lamports))
    case 'transfer_token':
      return concat(key(a.tokenProgram), key(a.mint), key(a.recipient), u64(a.amount), u8(a.decimals))
    case 'add_signer':
      return concat(fixed(a.publicKey, 33, 'publicKey'), u8(KIND[a.kind]), fixed(a.rpIdHash, 32, 'rpIdHash'))
    case 'remove_signer':
      return fixed(a.publicKey, 33, 'publicKey')
    case 'set_policy':
      return policyBytes(a.policy)
    case 'set_recovery':
      return concat(u8(a.guardians.length), ...a.guardians.map(key), u8(a.threshold), u32(a.timelockSecs))
    case 'cancel_recovery':
      return concat(fixed(a.newPublicKey, 33, 'newPublicKey'), u32(a.epoch))
    case 'create_session':
      return concat(key(a.sessionKey), sessionArgs(a))
    case 'revoke_session':
      return key(a.sessionKey)
    case 'set_fee_mode':
      return u8(FEE_MODE[a.mode])
  }
}

/** The exact bytes a passkey signs (as sha256) for an action. */
export function encodeActionMessage(e: Envelope) {
  return concat(header(OP[e.action.type], e), actionPayload(e.action))
}

export interface CreateEnvelope {
  chainId: number
  programId: string
  publicKey: Uint8Array
  kind: SignerKindName
  /** 32-byte server challenge from POST /v1/auth/challenge (purpose "register"). */
  serverNonce: Uint8Array
  expiresAt: bigint
  policy: Policy
}

export function encodeCreateMessage(c: CreateEnvelope) {
  const { address } = deriveSmartAccount(c.publicKey, c.programId)
  return concat(
    header(OP.create, { ...c, smartAccount: address, signer: c.publicKey, nonce: 0n, vaultFee: 0n }),
    u8(KIND[c.kind]),
    fixed(c.serverNonce, 32, 'serverNonce'),
    policyBytes(c.policy),
  )
}

export interface InitRecoveryEnvelope {
  chainId: number
  programId: string
  smartAccount: string
  newPublicKey: Uint8Array
  kind: SignerKindName
  /** The account's current recovery epoch (GET /v1/recovery/... returns it). */
  epoch: number
  expiresAt: bigint
}

/** What the NEW signer's passkey signs to open a recovery request (proof of possession). */
export function encodeInitRecoveryMessage(r: InitRecoveryEnvelope) {
  return concat(header(OP.init_recovery, { ...r, signer: r.newPublicKey, nonce: BigInt(r.epoch), vaultFee: 0n }), u8(KIND[r.kind]))
}

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

/** The exact text each guardian's Solana wallet signs (Ed25519) to approve a recovery request. */
export function approvalMessage(r: { chainId: number; programId: string; smartAccount: string; newPublicKey: Uint8Array; kind: SignerKindName; rpIdHash: Uint8Array; epoch: number }) {
  return enc.encode(
    `Klyro recovery approval v1\nchain: ${r.chainId}\nprogram: ${hexOf(key(r.programId))}\naccount: ${hexOf(key(r.smartAccount))}\nnew signer: ${hexOf(r.newPublicKey)}\nkind: ${KIND[r.kind]}\nrp: ${hexOf(r.rpIdHash)}\nepoch: ${r.epoch}`,
  )
}

export function deriveSession(smartAccount: string, sessionKey: string, programId: string) {
  return findProgramAddress([enc.encode('session'), fromB58(smartAccount), key(sessionKey)], programId)[0]
}

export function deriveRecovery(smartAccount: string, newPublicKey: Uint8Array, programId: string) {
  return findProgramAddress([enc.encode('recovery'), fromB58(smartAccount), sha256(newPublicKey)], programId)[0]
}

/** WebAuthn challenge for a message: sha256(message), base64url without padding. */
export const challengeFor = (message: Uint8Array) => toB64url(sha256(message))

/* ---------------------------------------------------------------- instructions */

export interface Ix {
  programId: string
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]
  data: Uint8Array
}

/** Secp256r1SigVerify instruction over authenticatorData ‖ sha256(clientDataJSON). */
export function secp256r1Ix(publicKey: Uint8Array, signature: Uint8Array, authenticatorData: Uint8Array, clientDataJSON: Uint8Array): Ix {
  const msg = concat(authenticatorData, sha256(clientDataJSON))
  const pk = 16
  const sig = pk + 33
  const m = sig + 64
  const head = new Uint8Array(16)
  const v = new DataView(head.buffer)
  head[0] = 1
  ;[sig, 0xffff, pk, 0xffff, m, msg.length, 0xffff].forEach((x, i) => v.setUint16(2 + i * 2, x, true))
  return { programId: PROGRAMS.secp256r1, keys: [], data: concat(head, fixed(publicKey, 33, 'publicKey'), fixed(signature, 64, 'signature'), msg) }
}

/** Ed25519SigVerify instruction (offsets point into itself, as the program requires). */
export function ed25519Ix(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Ix {
  const pk = 16
  const sig = pk + 32
  const m = sig + 64
  const head = new Uint8Array(16)
  const v = new DataView(head.buffer)
  head[0] = 1
  ;[sig, 0xffff, pk, 0xffff, m, message.length, 0xffff].forEach((x, i) => v.setUint16(2 + i * 2, x, true))
  return { programId: ED25519_PROGRAM, keys: [], data: concat(head, fixed(publicKey, 32, 'publicKey'), fixed(signature, 64, 'signature'), message) }
}

const disc = (name: string) => sha256(enc.encode(`global:${name}`)).slice(0, 8)
export const DISCRIMINATORS = {
  set_recovery: disc('set_recovery'),
  initiate_recovery: disc('initiate_recovery'),
  approve_recovery: disc('approve_recovery'),
  cancel_recovery: disc('cancel_recovery'),
  execute_recovery: disc('execute_recovery'),
  create_account: disc('create_account'),
  transfer_sol: disc('transfer_sol'),
  transfer_token: disc('transfer_token'),
  add_signer: disc('add_signer'),
  remove_signer: disc('remove_signer'),
  set_policy: disc('set_policy'),
  set_fee_mode: disc('set_fee_mode'),
  create_session: disc('create_session'),
  revoke_session: disc('revoke_session'),
  close_session: disc('close_session'),
  session_transfer_sol: disc('session_transfer_sol'),
  session_transfer_token: disc('session_transfer_token'),
} as const

export interface Proof {
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}

function authBytes(signerIndex: number, e: Envelope, p: Proof) {
  return concat(u8(signerIndex), u64(e.nonce), i64(e.expiresAt), u64(e.vaultFee), vec(p.authenticatorData), vec(p.clientDataJSON))
}

const w = (pubkey: string, isSigner = false) => ({ pubkey, isSigner, isWritable: true })
const r = (pubkey: string) => ({ pubkey, isSigner: false, isWritable: false })

export function associatedTokenAddress(owner: string, mint: string, tokenProgram: string = PROGRAMS.token) {
  return findProgramAddress([fromB58(owner), fromB58(tokenProgram), fromB58(mint)], PROGRAMS.ata)[0]
}

/**
 * The Klyro instruction for a signed action. Only these account layouts exist:
 * there is no generic "execute arbitrary instruction" entry point.
 */
export function actionIx(e: Envelope, signerIndex: number, proof: Proof, payer: string, opts: { destinationTokenAccount?: string; recoveryRentPayer?: string; sessionRentPayer?: string } = {}): Ix {
  const { vault } = deriveVault(e.smartAccount, e.programId)
  const a = e.action
  const auth = authBytes(signerIndex, e, proof)
  const tail = [r(INSTRUCTIONS_SYSVAR), r(PROGRAMS.system)]
  const base = [w(payer, true), w(e.smartAccount), w(vault)]
  switch (a.type) {
    case 'transfer_sol':
      return { programId: e.programId, keys: [...base, w(a.recipient), ...tail], data: concat(DISCRIMINATORS.transfer_sol, auth, key(a.recipient), u64(a.lamports)) }
    case 'transfer_token': {
      const source = associatedTokenAddress(vault, a.mint, a.tokenProgram)
      const dest = opts.destinationTokenAccount ?? associatedTokenAddress(a.recipient, a.mint, a.tokenProgram)
      return {
        programId: e.programId,
        keys: [...base, w(source), r(a.mint), w(dest), r(a.tokenProgram), ...tail],
        data: concat(DISCRIMINATORS.transfer_token, auth, key(a.recipient), u64(a.amount)),
      }
    }
    case 'add_signer':
      return { programId: e.programId, keys: [...base, ...tail], data: concat(DISCRIMINATORS.add_signer, auth, a.publicKey, u8(KIND[a.kind]), a.rpIdHash) }
    case 'remove_signer':
      return { programId: e.programId, keys: [...base, ...tail], data: concat(DISCRIMINATORS.remove_signer, auth, a.publicKey) }
    case 'set_policy':
      return { programId: e.programId, keys: [...base, ...tail], data: concat(DISCRIMINATORS.set_policy, auth, policyBytes(a.policy)) }
    case 'set_recovery':
      return {
        programId: e.programId,
        keys: [...base, ...tail],
        data: concat(DISCRIMINATORS.set_recovery, auth, u32(a.guardians.length), ...a.guardians.map(key), u8(a.threshold), u32(a.timelockSecs)),
      }
    case 'cancel_recovery': {
      if (!opts.recoveryRentPayer) throw new Error('cancel_recovery needs recoveryRentPayer')
      const recovery = deriveRecovery(e.smartAccount, a.newPublicKey, e.programId)
      return { programId: e.programId, keys: [...base, w(recovery), w(opts.recoveryRentPayer), ...tail], data: concat(DISCRIMINATORS.cancel_recovery, auth) }
    }
    case 'set_fee_mode':
      return { programId: e.programId, keys: [...base, ...tail], data: concat(DISCRIMINATORS.set_fee_mode, auth, u8(FEE_MODE[a.mode])) }
    case 'create_session': {
      const session = deriveSession(e.smartAccount, a.sessionKey, e.programId)
      return { programId: e.programId, keys: [...base, w(session), ...tail], data: concat(DISCRIMINATORS.create_session, auth, key(a.sessionKey), sessionArgs(a)) }
    }
    case 'revoke_session': {
      if (!opts.sessionRentPayer) throw new Error('revoke_session needs sessionRentPayer')
      const session = deriveSession(e.smartAccount, a.sessionKey, e.programId)
      return { programId: e.programId, keys: [...base, w(session), w(opts.sessionRentPayer), ...tail], data: concat(DISCRIMINATORS.revoke_session, auth) }
    }
  }
}

/** A transfer signed by a session key (Ed25519, as a transaction signer) instead of a passkey. */
export function sessionTransferIx(
  x: { programId: string; smartAccount: string; sessionKey: string; payer: string; recipient: string } & ({ asset: 'sol'; lamports: bigint } | { asset: 'token'; tokenProgram: string; mint: string; amount: bigint; destinationTokenAccount?: string }),
): Ix {
  const { vault } = deriveVault(x.smartAccount, x.programId)
  const session = deriveSession(x.smartAccount, x.sessionKey, x.programId)
  const head = [w(x.payer, true), { pubkey: x.sessionKey, isSigner: true, isWritable: false }, w(x.smartAccount), w(session)]
  if (x.asset === 'sol') return { programId: x.programId, keys: [...head, w(vault), w(x.recipient), r(PROGRAMS.system)], data: concat(DISCRIMINATORS.session_transfer_sol, key(x.recipient), u64(x.lamports)) }
  const source = associatedTokenAddress(vault, x.mint, x.tokenProgram)
  const dest = x.destinationTokenAccount ?? associatedTokenAddress(x.recipient, x.mint, x.tokenProgram)
  return { programId: x.programId, keys: [...head, r(vault), w(source), r(x.mint), w(dest), r(x.tokenProgram)], data: concat(DISCRIMINATORS.session_transfer_token, key(x.recipient), u64(x.amount)) }
}

/** Closes an expired or recovery-voided session and refunds its rent. Anyone may send it. */
export function closeSessionIx(programId: string, smartAccount: string, sessionKey: string, rentPayer: string): Ix {
  return { programId, keys: [r(smartAccount), w(deriveSession(smartAccount, sessionKey, programId)), w(rentPayer)], data: DISCRIMINATORS.close_session }
}

export function initiateRecoveryIx(x: InitRecoveryEnvelope, proof: Proof, payer: string): Ix {
  const recovery = deriveRecovery(x.smartAccount, x.newPublicKey, x.programId)
  const data = concat(DISCRIMINATORS.initiate_recovery, fixed(x.newPublicKey, 33, 'newPublicKey'), sha256(x.newPublicKey), u8(KIND[x.kind]), i64(x.expiresAt), vec(proof.authenticatorData), vec(proof.clientDataJSON))
  return { programId: x.programId, keys: [w(payer, true), r(x.smartAccount), w(recovery), r(INSTRUCTIONS_SYSVAR), r(PROGRAMS.system)], data }
}

export function approveRecoveryIx(programId: string, smartAccount: string, newPublicKey: Uint8Array, guardianIndex: number): Ix {
  const recovery = deriveRecovery(smartAccount, newPublicKey, programId)
  return { programId, keys: [r(smartAccount), w(recovery), r(INSTRUCTIONS_SYSVAR)], data: concat(DISCRIMINATORS.approve_recovery, u8(guardianIndex)) }
}

export function executeRecoveryIx(programId: string, smartAccount: string, newPublicKey: Uint8Array, rentPayer: string): Ix {
  const recovery = deriveRecovery(smartAccount, newPublicKey, programId)
  return { programId, keys: [w(smartAccount), w(recovery), w(rentPayer)], data: DISCRIMINATORS.execute_recovery }
}

export function createAccountIx(c: CreateEnvelope, proof: Proof, payer: string): Ix {
  const { address, vault, seedHash } = deriveSmartAccount(c.publicKey, c.programId)
  const data = concat(
    DISCRIMINATORS.create_account,
    c.publicKey,
    seedHash,
    u8(KIND[c.kind]),
    policyBytes(c.policy),
    c.serverNonce,
    i64(c.expiresAt),
    vec(proof.authenticatorData),
    vec(proof.clientDataJSON),
  )
  return { programId: c.programId, keys: [w(payer, true), w(address), r(vault), r(INSTRUCTIONS_SYSVAR), r(PROGRAMS.system)], data }
}

export function deriveVault(smartAccount: string, programId: string) {
  const [vault, bump] = findProgramAddress([enc.encode('vault'), fromB58(smartAccount)], programId)
  return { vault, bump }
}

/* ---------------------------------------------------------------- decoding */

class Reader {
  o = 0
  constructor(readonly b: Uint8Array) {}
  private v = () => new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength)
  bytes(n: number) {
    if (this.o + n > this.b.length) throw new Error('Unexpected end of data')
    const out = this.b.slice(this.o, this.o + n)
    this.o += n
    return out
  }
  u8 = () => this.bytes(1)[0]
  u32 = () => (this.bytes(4), this.v().getUint32(this.o - 4, true))
  u64 = () => (this.bytes(8), this.v().getBigUint64(this.o - 8, true))
  i64 = () => (this.bytes(8), this.v().getBigInt64(this.o - 8, true))
  key = () => toB58(this.bytes(32))
  vec = () => this.bytes(this.u32())
}

const readPolicy = (r: Reader): Policy => ({ solPerTx: r.u64(), solDaily: r.u64(), tokenMint: r.key(), tokenPerTx: r.u64(), tokenDaily: r.u64() })
const kindName = (k: number): SignerKindName => (k === 1 ? 'browser' : 'webauthn')

export interface OnchainSigner {
  publicKey: Uint8Array
  kind: SignerKindName
  rpIdHash: Uint8Array
  addedAt: bigint
}
export interface OnchainAccount {
  version: number
  bump: number
  vaultBump: number
  seedHash: Uint8Array
  nonce: bigint
  signers: OnchainSigner[]
  policy: Policy
  spendDay: bigint
  solSpent: bigint
  tokenSpent: bigint
  guardians: string[]
  recoveryThreshold: number
  recoveryTimelockSecs: number
  recoveryEpoch: number
  createdAt: bigint
  lastActiveAt: bigint
  feeMode: FeeModeName
  sessionEpoch: number
}

const feeModeName = (m: number): FeeModeName => (m === 1 ? 'sponsored' : m === 2 ? 'vault' : 'auto')

export const ACCOUNT_DISCRIMINATOR = sha256(enc.encode('account:SmartAccount')).slice(0, 8)

export function decodeSmartAccount(data: Uint8Array): OnchainAccount {
  if (data.length < 8 || !ACCOUNT_DISCRIMINATOR.every((b, i) => data[i] === b)) throw new Error('Not a Klyro smart account')
  const r = new Reader(data.slice(8))
  const version = r.u8()
  const bump = r.u8()
  const vaultBump = r.u8()
  const seedHash = r.bytes(32)
  const nonce = r.u64()
  const signers = Array.from({ length: r.u32() }, () => ({ publicKey: r.bytes(33), kind: kindName(r.u8()), rpIdHash: r.bytes(32), addedAt: r.i64() }))
  const policy = readPolicy(r)
  const spendDay = r.i64()
  const solSpent = r.u64()
  const tokenSpent = r.u64()
  const guardians = Array.from({ length: r.u32() }, () => r.key())
  const recoveryThreshold = r.u8()
  const recoveryTimelockSecs = r.u32()
  const recoveryEpoch = r.u32()
  const createdAt = r.i64()
  const lastActiveAt = r.i64()
  const feeMode = feeModeName(r.u8())
  const sessionEpoch = r.u32()
  return { version, bump, vaultBump, seedHash, nonce, signers, policy, spendDay, solSpent, tokenSpent, guardians, recoveryThreshold, recoveryTimelockSecs, recoveryEpoch, createdAt, lastActiveAt, feeMode, sessionEpoch }
}

export const SESSION_DISCRIMINATOR = sha256(enc.encode('account:Session')).slice(0, 8)
export interface OnchainSession {
  smartAccount: string
  key: string
  epoch: number
  creatorKind: SignerKindName
  /** null = any recipient. */
  recipient: string | null
  solLimit: bigint
  solSpent: bigint
  tokenLimit: bigint
  tokenSpent: bigint
  expiresAt: bigint
  createdAt: bigint
  rentPayer: string
}
export function decodeSession(data: Uint8Array): OnchainSession {
  if (data.length < 8 || !SESSION_DISCRIMINATOR.every((b, i) => data[i] === b)) throw new Error('Not a Klyro session')
  const r = new Reader(data.slice(8))
  const smartAccount = r.key()
  const k = r.key()
  const epoch = r.u32()
  const creatorKind = kindName(r.u8())
  const recipient = r.key()
  return { smartAccount, key: k, epoch, creatorKind, recipient: recipient === DEFAULT_KEY ? null : recipient, solLimit: r.u64(), solSpent: r.u64(), tokenLimit: r.u64(), tokenSpent: r.u64(), expiresAt: r.i64(), createdAt: r.i64(), rentPayer: r.key() }
}

export const RECOVERY_DISCRIMINATOR = sha256(enc.encode('account:RecoveryRequest')).slice(0, 8)
export interface OnchainRecovery {
  smartAccount: string
  newPublicKey: Uint8Array
  kind: SignerKindName
  rpIdHash: Uint8Array
  epoch: number
  approvals: number
  thresholdMetAt: bigint
  executableAt: bigint
  createdAt: bigint
  rentPayer: string
}
export function decodeRecoveryRequest(data: Uint8Array): OnchainRecovery {
  if (data.length < 8 || !RECOVERY_DISCRIMINATOR.every((b, i) => data[i] === b)) throw new Error('Not a Klyro recovery request')
  const r = new Reader(data.slice(8))
  const smartAccount = r.key()
  const newPublicKey = r.bytes(33)
  r.bytes(32)
  const kind = kindName(r.u8())
  const rpIdHash = r.bytes(32)
  const epoch = r.u32()
  const approvals = r.u8()
  return { smartAccount, newPublicKey, kind, rpIdHash, epoch, approvals, thresholdMetAt: r.i64(), executableAt: r.i64(), createdAt: r.i64(), rentPayer: r.key() }
}

export type DecodedIx =
  | { name: 'create_account'; publicKey: Uint8Array; kind: SignerKindName; policy: Policy }
  | { name: 'transfer_sol'; nonce: bigint; signerIndex: number; recipient: string; lamports: bigint }
  | { name: 'transfer_token'; nonce: bigint; signerIndex: number; recipient: string; amount: bigint }
  | { name: 'add_signer'; nonce: bigint; signerIndex: number; publicKey: Uint8Array; kind: SignerKindName }
  | { name: 'remove_signer'; nonce: bigint; signerIndex: number; publicKey: Uint8Array }
  | { name: 'set_policy'; nonce: bigint; signerIndex: number; policy: Policy }
  | { name: 'set_recovery'; nonce: bigint; signerIndex: number; guardians: string[]; threshold: number; timelockSecs: number }
  | { name: 'cancel_recovery'; nonce: bigint; signerIndex: number }
  | { name: 'initiate_recovery'; newPublicKey: Uint8Array; kind: SignerKindName }
  | { name: 'approve_recovery'; guardianIndex: number }
  | { name: 'execute_recovery' }
  | { name: 'set_fee_mode'; nonce: bigint; signerIndex: number; mode: FeeModeName }
  | { name: 'create_session'; nonce: bigint; signerIndex: number; sessionKey: string; expiresAt: bigint; solLimit: bigint; tokenLimit: bigint; recipient: string | null }
  | { name: 'revoke_session'; nonce: bigint; signerIndex: number }
  | { name: 'close_session' }
  | { name: 'session_transfer_sol'; recipient: string; lamports: bigint }
  | { name: 'session_transfer_token'; recipient: string; amount: bigint }

/** Decodes a Klyro instruction's data (for the indexer). Returns null for anything unknown. */
export function decodeKlyroIx(data: Uint8Array): DecodedIx | null {
  const name = (Object.keys(DISCRIMINATORS) as (keyof typeof DISCRIMINATORS)[]).find((n) => DISCRIMINATORS[n].every((b, i) => data[i] === b))
  if (!name) return null
  const r = new Reader(data.slice(8))
  try {
    if (name === 'create_account') {
      const publicKey = r.bytes(33)
      r.bytes(32)
      const kind = kindName(r.u8())
      return { name, publicKey, kind, policy: readPolicy(r) }
    }
    if (name === 'initiate_recovery') {
      const newPublicKey = r.bytes(33)
      r.bytes(32)
      return { name, newPublicKey, kind: kindName(r.u8()) }
    }
    if (name === 'approve_recovery') return { name, guardianIndex: r.u8() }
    if (name === 'execute_recovery') return { name }
    if (name === 'close_session') return { name }
    if (name === 'session_transfer_sol') return { name, recipient: r.key(), lamports: r.u64() }
    if (name === 'session_transfer_token') return { name, recipient: r.key(), amount: r.u64() }
    const signerIndex = r.u8()
    const nonce = r.u64()
    r.i64()
    r.u64()
    r.vec()
    r.vec()
    switch (name) {
      case 'transfer_sol':
        return { name, nonce, signerIndex, recipient: r.key(), lamports: r.u64() }
      case 'transfer_token':
        return { name, nonce, signerIndex, recipient: r.key(), amount: r.u64() }
      case 'add_signer':
        return { name, nonce, signerIndex, publicKey: r.bytes(33), kind: kindName(r.u8()) }
      case 'remove_signer':
        return { name, nonce, signerIndex, publicKey: r.bytes(33) }
      case 'set_policy':
        return { name, nonce, signerIndex, policy: readPolicy(r) }
      case 'set_recovery': {
        const guardians = Array.from({ length: r.u32() }, () => r.key())
        return { name, nonce, signerIndex, guardians, threshold: r.u8(), timelockSecs: r.u32() }
      }
      case 'cancel_recovery':
        return { name, nonce, signerIndex }
      case 'set_fee_mode':
        return { name, nonce, signerIndex, mode: feeModeName(r.u8()) }
      case 'create_session': {
        const sessionKey = r.key()
        const expiresAt = r.i64()
        const solLimit = r.u64()
        const tokenLimit = r.u64()
        const recipient = r.key()
        return { name, nonce, signerIndex, sessionKey, expiresAt, solLimit, tokenLimit, recipient: recipient === DEFAULT_KEY ? null : recipient }
      }
      case 'revoke_session':
        return { name, nonce, signerIndex }
    }
  } catch {
    return null
  }
}
