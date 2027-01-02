/** The recovery code against the server: saving it, covering Base and Monad with it, and using it. Also email recovery's calls. */
import { sha256 } from '@noble/hashes/sha2.js'
import { hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { fromB64url } from './bytes'
import type { SolInfo } from './solTx'
import { signChallenge } from './passkey'
import { evmOwnerOf, joinHalves, readCode, readHalf, seal, signSuiWithCode, signWithCode, suiOwnerOf, unseal, vaultId, type Vault } from './recoveryKey'
import { assertionWire, call, checkSuiBytes, evmWallet, isWalletSuiAccount, myAddress, myPasskey, rememberSuiCode, passkeyOwners, StellarError, type EvmAsset, type EvmNetwork, type EvmPrepared } from './stellar'

/* ------------------------------------------------------------------ saving it, signed by a passkey */

export interface SavedCode {
  evmOwner: string
  btc: boolean
  gno: boolean
  /** Klyro keeps one half of it, and the person the other. */
  halves?: boolean
  /** Its Sui address. Null for a code made before Sui was covered. */
  sui?: string | null
  createdAt: string
}
const path = (wallet: string) => `/v1/stellar/accounts/${wallet}/recovery-code`

/** The text the passkey signs; the server builds the same (service/recovery-code.service.ts). */
async function signed(op: 'save' | 'remove' | 'half', wallet: string, v?: { id: string; evmOwner: string; btc: boolean; gno: boolean; ciphertext: string; klyroHalf?: string; suiOwner?: string }) {
  const rec = myPasskey()
  if (!rec) throw new StellarError('This device has no fingerprint or face sign-in for Klyro.', 'no_passkey', 400)
  const at = Date.now()
  const text = ['klyro/recovery-code/v1', op, wallet, at, ...(v ? [v.id, v.evmOwner, v.btc, v.gno, v.ciphertext] : []), ...(v?.klyroHalf ? [`half:${v.klyroHalf}`] : []), ...(v?.suiOwner ? [`sui:${v.suiOwner}`] : [])].join('\n')
  return { ...v, at, publicKey: rec.publicKey, assertion: assertionWire(await signChallenge(rec, sha256(utf8ToBytes(text)))) }
}

/** The code's address as this device knows it, so the server cannot name another one to add to the wallet. */
const KNOWN = (wallet: string) => `klyro.recoveryCode.${wallet}`
export const knownOwner = (wallet: string) => localStorage.getItem(KNOWN(wallet))
export const rememberOwner = (wallet: string, owner: string) => localStorage.setItem(KNOWN(wallet), owner)

export const recoveryCode = {
  get: (wallet: string) => call<{ code: SavedCode | null }>('GET', path(wallet), undefined, true),
  /** `klyroHalf`: Klyro's part, when the person keeps only the other. */
  async save(secret: Uint8Array, vault: Vault, klyroHalf?: string) {
    const v = { id: vaultId(secret), evmOwner: evmOwnerOf(secret), btc: !!vault.btc, gno: !!vault.gno, ciphertext: await seal(secret, vault), ...(klyroHalf ? { klyroHalf } : {}), suiOwner: suiOwnerOf(secret) }
    const r = await call<{ code: SavedCode | null }>('PUT', path(vault.wallet), await signed('save', vault.wallet, v), true)
    rememberOwner(vault.wallet, v.evmOwner)
    rememberSuiCode(vault.wallet, v.suiOwner)
    // Read back and opened with the code: a copy that cannot be opened is worse than none.
    const back = await openVault(secret)
    if (back.vault.btc !== vault.btc || back.vault.gno !== vault.gno) throw new Error('The saved copy does not match. Make a new code.')
    return r
  },
  async remove(wallet: string) {
    const r = await call<{ code: null }>('DELETE', path(wallet), await signed('remove', wallet), true)
    localStorage.removeItem(KNOWN(wallet))
    return r
  },
}

/**
 * The code's secret from what the person typed: the whole code, or their half joined with Klyro's. Klyro gives its half only
 * to a passkey this wallet's account on Stellar accepts now, so after losing every device that account is recovered first.
 */
export async function secretFrom(text: string): Promise<Uint8Array> {
  const whole = readCode(text)
  if (whole) return whole
  return joinHalves(halfOf(text), await klyroHalf())
}
/** The person's half as typed, or a plain refusal. */
export function halfOf(text: string): Uint8Array {
  const half = readHalf(text)
  if (!half) throw new Error('Check the code. It has 32 letters and numbers, and one of them looks wrong.')
  return half
}
async function klyroHalf(): Promise<string> {
  const wallet = myAddress()
  if (!wallet || !myPasskey()) throw new Error('This is your half of the code. Recover your Klyro account on this device first, then come back with it.')
  return (await call<{ half: string }>('POST', '/v1/recovery-code/half', { wallet, ...(await signed('half', wallet)) })).half
}
/** The same from halves kept in Google Drive: the one that fits Klyro's half now. Klyro is asked once. */
export async function secretFromAny(halves: string[]): Promise<Uint8Array> {
  const klyro = await klyroHalf()
  for (const h of halves) {
    const secret = joinHalves(halfOf(h), klyro)
    try {
      await openVault(secret)
      return secret
    } catch (e) {
      secret.fill(0)
      if (!(e instanceof StellarError && e.status === 404)) throw e
    }
  }
  throw new Error('The half in that Google Drive is from an older code. Type the half of your current one.')
}

/* ------------------------------------------------------------------ Base and Monad */

export interface OwnersPrepared extends EvmPrepared {
  /** Nothing to change on that network. */
  done?: boolean
  request?: { owners?: string; amount: string; asset: EvmAsset; to: string }
}
const bytesOf = (hex: string) => hexToBytes(hex.slice(2))
const unverifiable = () => new StellarError('This request cannot be checked on this device. Update Klyro and try again.', 'unverifiable', 400)

async function checkOwners(p: OwnersPrepared, net: EvmNetwork, wallet: string, sender: string, recovery?: string | null) {
  if (!p.challenge || !p.op || !p.request) throw unverifiable()
  const { checkEvmOwners } = await import('@klyro/sdk/verify/evm')
  try {
    checkEvmOwners({ op: p.op, chainId: net.chainId, challenge: p.challenge, sender, owners: await passkeyOwners(wallet), recovery, fee: p.preview.fee.amount, feeAsset: p.request.asset, native: net.native, usdc: net.usdc })
  } catch (e) {
    throw new StellarError((e as Error).message, 'payload_mismatch', 400)
  }
}

/** The wallet's devices on one network, made the same as on the account itself. */
export const evmDevices = {
  prepare: (wallet: string, network: string) => call<OwnersPrepared>('POST', '/v1/evm/wallet/devices/prepare', { wallet, publicKey: myPasskey()?.publicKey, network }),
  confirm: (p: OwnersPrepared, net: EvmNetwork, wallet: string, sender: string) => evmCode.confirm(p, net, wallet, sender, undefined),
}

export const evmCode = {
  /** Sets the code on one network (`owner`), or takes it off (null). */
  prepare: (wallet: string, network: string, owner: string | null) => call<OwnersPrepared>('POST', '/v1/evm/wallet/recovery/prepare', { wallet, publicKey: myPasskey()?.publicKey, network, owner }),
  async confirm(p: OwnersPrepared, net: EvmNetwork, wallet: string, sender: string, owner: string | null | undefined) {
    const rec = myPasskey()
    if (!rec || !p.id || !p.challenge) throw unverifiable()
    await checkOwners(p, net, wallet, sender, owner)
    return evmWallet.submit(p.id, rec.publicKey, assertionWire(await signChallenge(rec, bytesOf(p.challenge))))
  },
}

/* ------------------------------------------------------------------ using it, with every passkey lost */

export interface SuiByCode {
  id: string | null
  challenge?: string
  txBytes?: string
  blocked: boolean
  /** Nothing to change. */
  done?: boolean
  signer?: string
  amount?: string
  asset?: 'SUI' | 'USDC'
  fee?: { to: string; units: string }
  preview: { title: string; summary?: string; fee: { amount: string; asset: string }; risks?: { title: string; explain: string }[] }
}
export interface CodeNetwork {
  id: string
  name: string
  covered?: boolean
  inSync?: boolean | null
  balances?: Record<string, string>
  error?: string
}
/** A Sui address the code may sign for. `inSync`: the wallet's current devices are in charge there. */
export interface CodeSui {
  address: string
  balances: Record<string, string>
  inSync: boolean
}
export async function openVault(secret: Uint8Array) {
  const r = await call<{ wallet: string; ciphertext: string; evm: { address: string | null; networks: CodeNetwork[] }; sui?: CodeSui[] | null }>('POST', '/v1/recovery-code/open', { id: vaultId(secret) })
  const vault = await unseal(secret, r.ciphertext)
  if (vault.wallet !== r.wallet) throw new Error('The saved keys are for a different wallet.')
  return { vault, networks: r.evm.networks, sui: r.sui === undefined ? [] : r.sui }
}

const post = <T>(p: string, body: unknown) => call<T>('POST', `/v1/recovery-code/${p}`, body)
export const byCode = {
  /** Everything of one coin to `to`; without `to`, the wallet's current devices are put back in control. */
  prepare: (secret: Uint8Array, network: string, move?: { to: string; asset: EvmAsset }) => post<OwnersPrepared>('evm/prepare', { id: vaultId(secret), network, ...move }),
  async confirm(secret: Uint8Array, vault: Vault, p: OwnersPrepared, net: EvmNetwork, move?: { to: string; asset: EvmAsset }) {
    if (!p.id || !p.challenge || !p.op || !p.request || !vault.evm) throw unverifiable()
    if (move) {
      const { checkEvmSend } = await import('@klyro/sdk/verify/evm')
      try {
        checkEvmSend({ op: p.op, chainId: net.chainId, challenge: p.challenge, sender: vault.evm, to: move.to, asset: move.asset, amount: p.request.amount, native: net.native, usdc: net.usdc, fee: p.preview.fee.amount, owners: [] })
      } catch (e) {
        throw new StellarError((e as Error).message, 'payload_mismatch', 400)
      }
    } else await checkOwners(p, net, vault.wallet, vault.evm)
    return post<{ hash: string; explorer: string }>('evm/submit', { id: p.id, signature: signWithCode(secret, bytesOf(p.challenge)) })
  },
  /** On Sui: the wallet's current devices back in charge of `address` (its own), or without them, one coin moved to `to`. */
  suiPrepare: (secret: Uint8Array, address: string, move?: { to: string; asset: 'SUI' | 'USDC' }) => post<SuiByCode>('sui/prepare', { id: vaultId(secret), address, ...move }),
  async suiConfirm(secret: Uint8Array, vault: Vault, p: SuiByCode, address: string, move?: { to: string; asset: 'SUI' | 'USDC' }) {
    if (!p.id || !p.challenge || !p.txBytes || !p.fee || !p.asset) throw unverifiable()
    const challenge = fromB64url(p.challenge)
    const fee = { to: p.fee.to, amount: BigInt(p.fee.units) }
    if (move) await checkSuiBytes({ txBytes: p.txBytes, challenge, sender: address, to: move.to, asset: move.asset, amount: p.amount!, fee })
    else {
      // Only the account the wallet's keys on Stellar make now, worked out here, and this same code.
      if (!p.signer || !(await isWalletSuiAccount(vault.wallet, p.signer))) throw new StellarError('This would give your Sui account to someone else. Nothing was signed.', 'payload_mismatch', 400)
      await checkSuiBytes({ txBytes: p.txBytes, challenge, sender: address, to: fee.to, asset: p.asset, amount: fee.amount, alias: { signer: p.signer, code: suiOwnerOf(secret) } })
    }
    return post<{ digest: string; explorer: string }>('sui/submit', { id: p.id, signature: signSuiWithCode(secret, challenge) })
  },
  btcInfo: (secret: Uint8Array) => post<{ address: string; utxos: { txid: string; vout: number; value: number; confirmed: boolean }[]; fees: { fast: number; normal: number; slow: number; min: number } }>('btc/info', { id: vaultId(secret) }),
  solInfo: (secret: Uint8Array, to?: string) => post<SolInfo>('sol/info', { id: vaultId(secret), ...(to ? { to } : {}) }),
  solBroadcast: (secret: Uint8Array, tx: string) => post<{ id: string }>('sol/broadcast', { id: vaultId(secret), tx }),
  btcBroadcast: (secret: Uint8Array, hex: string) => post<{ txid: string }>('btc/broadcast', { id: vaultId(secret), hex }),
}

/* ------------------------------------------------------------------ email recovery (Stellar) */

export type EmailRecovery = { enabled: false } | { enabled: true; guardian: string; on: boolean; email: string | null; verifiedEmail: string | null }
export const emailRecovery = {
  /** Whether this server can recover by email at all, and the address Klyro guards accounts with. */
  on: () => call<{ enabled: boolean; guardian?: string | null }>('GET', '/v1/email-recovery'),
  state: (wallet: string) => call<EmailRecovery>('GET', `/v1/stellar/accounts/${wallet}/email-recovery`, undefined, true),
  bind: (wallet: string) => call<{ guardian: string; email: string }>('POST', `/v1/stellar/accounts/${wallet}/email-recovery`, {}, true),
  start: (b: { email: string; wallet?: string; publicKey: string; credentialId: string }) => call<{ id: string }>('POST', '/v1/email-recovery/start', b),
  /** Lost the email too: a code to give Klyro, who can approve this phone as the account's guardian. */
  help: (wallet: string, publicKey: string, credentialId: string) => call<{ code: string; expiresIn: number }>('POST', '/v1/email-recovery/help', { wallet, publicKey, credentialId }),
  verify: (id: string, code: string) => call<{ wallet: string }>('POST', '/v1/email-recovery/verify', { id, code }),
}
