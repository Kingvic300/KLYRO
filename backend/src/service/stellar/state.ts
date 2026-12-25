/**
 * Reads a Klyro account's whole state in one ledger read: the contract instance holds every
 * setting (passkeys, limits, spent today, allowlist, lock, recovery). Balances come from the
 * token contracts by simulation.
 */
import { Account, Address, Contract, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { unavailable } from '../../exception/errors'
import { server } from './core'
import { tokens, type StellarDeployment } from './net'

export interface AccountState {
  address: string
  exists: boolean
  passkeys: string[] // base64 of the 65-byte uncompressed keys
  limits: Record<string, { perTx: string; daily: string; spentToday: string }>
  allowlistOn: boolean
  allowlist: string[]
  lock: { by: string; at: number; byGuardian: boolean } | null
  recoveryConfig: { guardians: string[]; threshold: number; timelockSecs: number } | null
  recovery: { newKey: string; approvals: string[]; executableAt: number } | null
  /** An announced upgrade: the code it installs and when it may run (unix seconds). */
  pendingUpgrade?: { wasmHash: string; at: number } | null
  sessionEpoch: number
  balances: Record<string, string>
  /** Hex hash of the WASM this account runs. */
  wasmHash: string | null
}

const b64 = (b: Uint8Array | Buffer) => Buffer.from(b).toString('base64')
const DAY = 86_400

export async function readAccount(n: StellarDeployment, address: string): Promise<AccountState> {
  const s = server(n)
  const [instance, balances] = await Promise.all([s.getContractInstance(address).catch(() => null), balancesOf(n, address)])
  const out: AccountState = { address, exists: false, passkeys: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, sessionEpoch: 0, balances, wasmHash: null }
  if (!instance) return out
  out.exists = true
  const ex = instance.executable
  if (ex.type === 'contractExecutableWasm') out.wasmHash = Buffer.from(ex.wasmHash.value).toString('hex')
  const storage = instance.storage ?? []
  // "Today" is the UTC day; the ledger timestamp tracks wall-clock time within seconds.
  const today = Math.floor(Date.now() / 1000 / DAY)
  const spent: Record<string, [number, bigint]> = {}
  for (const e of storage) {
    const k = scValToNative(e.key) as unknown[]
    const v = e.val
    const tag = k[0] as string
    switch (tag) {
      case 'Passkeys':
        out.passkeys = (scValToNative(v) as Buffer[]).map(b64)
        break
      case 'Limit': {
        const l = scValToNative(v) as { per_tx: bigint; daily: bigint }
        out.limits[k[1] as string] = { perTx: l.per_tx.toString(), daily: l.daily.toString(), spentToday: '0' }
        break
      }
      case 'Spent': {
        const [d, amt] = scValToNative(v) as [bigint, bigint]
        spent[k[1] as string] = [Number(d), amt]
        break
      }
      case 'AllowlistOn':
        out.allowlistOn = true
        break
      case 'Allowlist':
        out.allowlist = scValToNative(v) as string[]
        break
      case 'Lock': {
        const l = scValToNative(v) as { by: string; at: bigint }
        out.lock = { by: l.by, at: Number(l.at), byGuardian: l.by !== address }
        break
      }
      case 'RecoveryConfig': {
        const r = scValToNative(v) as { guardians: string[]; threshold: number; timelock_secs: bigint }
        out.recoveryConfig = { guardians: r.guardians, threshold: Number(r.threshold), timelockSecs: Number(r.timelock_secs) }
        break
      }
      case 'Recovery': {
        const r = scValToNative(v) as { new_key: Buffer; approvals: string[]; executable_at: bigint }
        out.recovery = { newKey: b64(r.new_key), approvals: r.approvals, executableAt: Number(r.executable_at) }
        break
      }
      case 'PendingUpgrade': {
        const [h, at] = scValToNative(v) as [Buffer, bigint]
        out.pendingUpgrade = { wasmHash: Buffer.from(h).toString('hex'), at: Number(at) }
        break
      }
      case 'SessionEpoch':
        out.sessionEpoch = Number(scValToNative(v))
        break
    }
  }
  for (const [token, l] of Object.entries(out.limits)) {
    const sp = spent[token]
    if (sp && sp[0] === today) l.spentToday = sp[1].toString()
  }
  return out
}

/**
 * Only the keys: passkeys and recovery config, from the contract instance alone (one ledger read, no
 * balance simulations). For callers that need who controls the account, not what it holds.
 */
export async function readKeys(n: StellarDeployment, address: string): Promise<{ passkeys: string[]; recoveryConfig: AccountState['recoveryConfig'] }> {
  // Only "no such contract" (404) is an empty wallet. A node that is busy or down must not read as one:
  // it is tried again, then reported as unavailable.
  let instance: Awaited<ReturnType<ReturnType<typeof server>['getContractInstance']>> | null = null
  for (let i = 0; ; i++) {
    try {
      instance = await server(n).getContractInstance(address)
      break
    } catch (e) {
      if ((e as { code?: number })?.code === 404) break
      if (i >= 2) throw unavailable('The Stellar network is busy. Try again shortly.')
      await new Promise((r) => setTimeout(r, 300 * (i + 1)))
    }
  }
  const out: { passkeys: string[]; recoveryConfig: AccountState['recoveryConfig'] } = { passkeys: [], recoveryConfig: null }
  for (const e of instance?.storage ?? []) {
    const tag = (scValToNative(e.key) as unknown[])[0]
    if (tag === 'Passkeys') out.passkeys = (scValToNative(e.val) as Buffer[]).map(b64)
    else if (tag === 'RecoveryConfig') {
      const r = scValToNative(e.val) as { guardians: string[]; threshold: number; timelock_secs: bigint }
      out.recoveryConfig = { guardians: r.guardians, threshold: Number(r.threshold), timelockSecs: Number(r.timelock_secs) }
    }
  }
  return out
}

/**
 * Who controls a wallet, for its accounts on other networks. A new wallet is only created on Stellar with its first
 * payment there; until then its one key is the passkey it was made with, so it can already be paid on Sui or Base. A
 * wallet that has been on Stellar never falls back to that record: its passkeys may have changed since.
 */
export async function walletKeys(ctx: Ctx, n: StellarDeployment, address: string) {
  const k = await readKeys(n, address)
  if (k.passkeys.length) return k
  const { rows } = await ctx.db.query<{ public_key: Buffer }>(
    `select a.public_key from stellar_accounts a where a.address = $1 and a.network = $2
        and not exists (select 1 from stellar_devices d where d.address = a.address and (d.public_key <> a.public_key or d.removed_at is not null))
        and not exists (select 1 from stellar_events e where e.address = a.address and e.tx_hash is not null and e.status = 'confirmed')`,
    [address, n.name],
  )
  return rows[0] ? { ...k, passkeys: [b64(rows[0].public_key)] } : k
}

/** Read-only call of a contract function by simulation. */
export async function view(n: StellarDeployment, contract: string, fn: string, args: xdr.ScVal[] = []) {
  const s = server(n)
  // Simulation never checks the source's sequence number, so skip the round trip that fetches it.
  const source = new Account(n.paymaster.publicKey(), '0')
  const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: n.passphrase }).addOperation(new Contract(contract).call(fn, ...args)).setTimeout(60).build()
  const sim = await s.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim) || !sim.result) throw new Error(`${fn} failed: ${rpc.Api.isSimulationError(sim) ? sim.error : 'no result'}`)
  return scValToNative(sim.result.retval)
}

export async function balancesOf(n: StellarDeployment, holder: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  await Promise.all(
    Object.values(tokens(n)).map(async (t) => {
      for (let i = 0; ; i++) {
        try {
          out[t.symbol] = String(await view(n, t.contract, 'balance', [new Address(holder).toScVal()]))
          return
        } catch (e) {
          // Token contract errors 6 (AccountMissing) and 13 (TrustlineMissing) mean it really holds
          // none. Anything else (a flaky RPC) must not show as a zero balance: retry, then fail so
          // the app keeps the last balance it had.
          if (/Error\(Contract, #(6|13)\)/.test((e as Error).message)) {
            out[t.symbol] = '0'
            return
          }
          if (i >= 2) throw e
          await new Promise((r) => setTimeout(r, 300 * (i + 1)))
        }
      }
    }),
  )
  return out
}

/** Session keys are persistent entries keyed by the Ed25519 public key. */
export async function readSession(n: StellarDeployment, address: string, sessionKey: Uint8Array) {
  try {
    const v = (await view(n, address, 'session', [xdr.ScVal.scvBytes(Buffer.from(sessionKey))])) as null | { token: string; limit: bigint; spent: bigint; expires_at: bigint; recipient?: string | null; epoch: number }
    if (!v) return null
    return { token: v.token, limit: v.limit.toString(), spent: v.spent.toString(), expiresAt: Number(v.expires_at), recipient: v.recipient ?? null, epoch: Number(v.epoch) }
  } catch {
    return null
  }
}

/** Latest ledger and how fresh it is, for the network health indicator. */
export async function health(n: StellarDeployment) {
  const t = Date.now()
  try {
    const s = server(n)
    const [h, l] = await Promise.all([s.getHealth(), s.getLatestLedger()])
    return { ok: h.status === 'healthy', latencyMs: Date.now() - t, ledger: l.sequence, status: h.status }
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - t, ledger: null, status: (e as Error).message.slice(0, 120) }
  }
}
