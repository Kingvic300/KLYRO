/**
 * A Klyro account's state on Starknet, in the same shape as on Stellar (service/stellar/state.ts),
 * so the app shows both the same way. Read from the account's views; balances from the tokens.
 */
import { p256 } from '@noble/curves/nist.js'
import { normalize } from '../../gateway/starknet'
import { balancesOf, classHashAt, isDeployed, view } from './core'
import type { StarknetDeployment } from './net'

export interface AccountState {
  address: string
  exists: boolean
  /** base64 of the 65-byte uncompressed P-256 keys. */
  passkeys: string[]
  /** Per token contract, in base units. */
  limits: Record<string, { perTx: string; daily: string; spentToday: string }>
  allowlistOn: boolean
  allowlist: string[]
  lock: { by: string; at: number; byGuardian: boolean } | null
  recoveryConfig: { guardians: string[]; threshold: number; timelockSecs: number } | null
  recovery: { newKey: string; approvals: string[]; executableAt: number } | null
  sessionEpoch: number
  /** By symbol, in base units. */
  balances: Record<string, string>
  nonce: string
  classHash: string | null
}

const keyB64 = (x: bigint, y: bigint) => Buffer.from(p256.Point.fromAffine({ x, y }).toBytes(false)).toString('base64')
const u256At = (r: bigint[], i: number) => r[i] + (r[i + 1] << 128n)
const addr = (v: bigint) => normalize(v)

export async function readAccount(n: StarknetDeployment, address: string): Promise<AccountState> {
  const [deployed, balances] = await Promise.all([isDeployed(n, address), balancesOf(n, address)])
  const out: AccountState = { address, exists: deployed, passkeys: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, sessionEpoch: 0, balances, nonce: '0', classHash: null }
  if (!deployed) return out
  const v = (fn: string, cd: string[] = []) => view(n, address, fn, cd)
  const tokens = Object.values(n.tokens)
  const [keys, lock, alOn, al, cfg, rec, epoch, nonce, cls, limits] = await Promise.all([
    v('get_passkeys'),
    v('get_lock'),
    v('allowlist_on'),
    v('get_allowlist'),
    v('get_recovery_config'),
    v('get_recovery'),
    v('session_epoch'),
    v('get_nonce'),
    classHashAt(n, address),
    Promise.all(tokens.map(async (t) => [t.contract, await v('get_limit', [t.contract]), await v('spent_today', [t.contract])] as const)),
  ])
  for (let i = 0; i < Number(keys[0]); i++) out.passkeys.push(keyB64(u256At(keys, 1 + i * 4), u256At(keys, 3 + i * 4)))
  // Option<LockState>: variant 0 is Some(by, at), 1 is None.
  if (lock[0] === 0n) out.lock = { by: addr(lock[1]), at: Number(lock[2]), byGuardian: addr(lock[1]) !== normalize(address) }
  out.allowlistOn = alOn[0] === 1n
  out.allowlist = al.slice(1, 1 + Number(al[0])).map(addr)
  const g = Number(cfg[0])
  if (g > 0) out.recoveryConfig = { guardians: cfg.slice(1, 1 + g).map(addr), threshold: Number(cfg[1 + g]), timelockSecs: Number(cfg[2 + g]) }
  // Recovery { active, new_x, new_y, approvals, executable_at }
  if (rec[0] === 1n) {
    const k = Number(rec[5])
    out.recovery = { newKey: keyB64(u256At(rec, 1), u256At(rec, 3)), approvals: rec.slice(6, 6 + k).map(addr), executableAt: Number(rec[6 + k]) }
  }
  out.sessionEpoch = Number(epoch[0])
  out.nonce = nonce[0].toString()
  out.classHash = cls
  for (const [token, l, spent] of limits) {
    const daily = u256At(l, 2)
    if (daily > 0n) out.limits[token] = { perTx: u256At(l, 0).toString(), daily: daily.toString(), spentToday: u256At(spent, 0).toString() }
  }
  return out
}

/** A session key's state, or null when it has none. */
export async function readSession(n: StarknetDeployment, address: string, key: string) {
  const r = await view(n, address, 'get_session', [key]).catch(() => null)
  if (!r || r[0] === 0n) return null
  return { token: addr(r[0]), limit: u256At(r, 1), spent: u256At(r, 3), expiresAt: Number(r[5]), recipient: r[6] === 0n ? null : addr(r[6]), epoch: Number(r[7]), nonce: r[8] }
}
