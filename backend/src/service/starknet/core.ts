/**
 * Talking to Starknet: reads, the relayer's dry runs and sends.
 *
 *   dryRun   [factory.deploy (first use)] + account.simulate(calls), simulated as the relayer.
 *            `simulate` runs the calls under every account rule, then always reverts with
 *            'klyro: simulated', so a clean run is that revert; anything else is the refusal.
 *   send     [factory.deploy (first use)] + account.execute_signed(calls, nonce, expiry, passkey
 *            signature), sent and paid by the relayer. The account checks the signature itself.
 */
import { TransactionType, type Call } from 'starknet'
import { callsCalldata, constructorCalldata, normalize, u256, type SnCall } from '../../gateway/starknet'
import type { StarknetDeployment } from './net'

export const SIMULATED = 'klyro: simulated'
const SIMULATED_HEX = Buffer.from(SIMULATED).toString('hex')

/** Calldata for one read-only call. */
export async function view(n: StarknetDeployment, contract: string, entrypoint: string, calldata: string[] = []) {
  return (await n.provider.callContract({ contractAddress: contract, entrypoint, calldata })).map((x) => BigInt(x))
}

/** Whether a contract is deployed at the address. Network errors throw (never "not deployed"). */
export async function isDeployed(n: StarknetDeployment, address: string) {
  try {
    await n.provider.getClassHashAt(address)
    return true
  } catch (e) {
    if (/contract not found|20\b/i.test((e as Error).message)) return false
    throw e
  }
}

export async function classHashAt(n: StarknetDeployment, address: string) {
  return normalize(await n.provider.getClassHashAt(address))
}

/** Token balances in base units, by symbol. A flaky RPC throws rather than reporting zero. */
export async function balancesOf(n: StarknetDeployment, holder: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  await Promise.all(
    Object.values(n.tokens).map(async (t) => {
      for (let i = 0; ; i++) {
        try {
          const [low, high] = await view(n, t.contract, 'balance_of', [holder])
          out[t.symbol] = (low + (high << 128n)).toString()
          return
        } catch (e) {
          if (i >= 2) throw e
          await new Promise((r) => setTimeout(r, 300 * (i + 1)))
        }
      }
    }),
  )
  return out
}

export interface Owner {
  x: bigint
  y: bigint
  rpIdHash: bigint
}

/** The factory call that deploys a passkey's account (only before its first transaction). */
export const deployCall = (n: StarknetDeployment, o: Owner): Call => ({ contractAddress: n.factory, entrypoint: 'deploy', calldata: constructorCalldata(o.x, o.y, o.rpIdHash) })

const asCall = (account: string, entrypoint: string, calldata: string[]): Call => ({ contractAddress: account, entrypoint, calldata })

/** The revert text of a simulation, or null when it ran clean (reverted only with 'klyro: simulated'). */
function revertOf(trace: unknown): string | null {
  const t = trace as { execute_invocation?: { revert_reason?: string } }
  const reason = t.execute_invocation?.revert_reason
  if (!reason) return 'The dry run did not revert as expected.'
  if (reason.includes(SIMULATED) || reason.includes(SIMULATED_HEX)) {
    // A refusal from an earlier call shows before ours; only our own marker alone is clean.
    const other = /klyro: (?!simulated)[a-z -]+/.exec(reason)
    return other ? other[0] : null
  }
  return reason
}

/**
 * Dry-runs the calls as the account (deploying it first if needed). Returns the network fee of the
 * dry run in FRI (the real one also checks the passkey: see feeFri), or the refusal.
 */
export async function dryRun(n: StarknetDeployment, account: string, deploy: Owner | null, calls: SnCall[]): Promise<{ ok: true; feeFri: bigint } | { ok: false; error: string }> {
  const payload = [...(deploy ? [deployCall(n, deploy)] : []), asCall(account, 'simulate', callsCalldata(calls))]
  try {
    const r = await n.relayer.simulateTransaction([{ type: TransactionType.INVOKE, payload }], { skipValidate: true })
    const s = r.simulated_transactions[0]
    const err = revertOf(s.transaction_trace)
    return err ? { ok: false, error: err } : { ok: true, feeFri: BigInt(s.overall_fee) }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** The real transaction checks a WebAuthn signature (sha256, base64url, P-256) on top: about 3x the dry run. */
export const feeFri = (dryRunFri: bigint) => dryRunFri * 3n + 10n ** 15n

export interface Sent {
  hash: string
  feeFri: string
  block: number | null
}

/**
 * Every relayer transaction in this process goes through one queue: they share the relayer's
 * nonce. (Several server instances need a relayer account each, or a shared lock.)
 */
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

/** Sends the calls from the relayer and waits for the receipt. A revert throws with its reason. */
export function send(n: StarknetDeployment, calls: Call[]): Promise<Sent> {
  return serial(async () => {
    const est = await n.relayer.estimateInvokeFee(calls)
    if (est.overall_fee > n.maxFeeFri) throw new Error(`fee ${est.overall_fee} FRI is above the cap of ${n.maxFeeFri}`)
    const { transaction_hash: hash } = await n.relayer.execute(calls, { resourceBounds: est.resourceBounds })
    const r = (await n.provider.waitForTransaction(hash, { retryInterval: 2000 })) as { execution_status?: string; revert_reason?: string; actual_fee?: { amount: string }; block_number?: number }
    if (r.execution_status === 'REVERTED') throw new Error(r.revert_reason ?? `transaction ${hash} reverted`)
    return { hash, feeFri: BigInt(r.actual_fee?.amount ?? 0).toString(), block: r.block_number ?? null }
  })
}

/** account.execute_signed(calls, nonce, expires_at, signature), with the deploy first when needed. */
export function executeSigned(n: StarknetDeployment, account: string, deploy: Owner | null, calls: SnCall[], nonce: bigint, expiresAt: bigint, signature: string[]) {
  return send(n, [...(deploy ? [deployCall(n, deploy)] : []), asCall(account, 'execute_signed', [...callsCalldata(calls), nonce.toString(), expiresAt.toString(), ...signature])])
}

/** account.execute_joint(calls, nonce, expires_at, signature, hashes, index): one confirmation for several accounts. */
export function executeJoint(n: StarknetDeployment, account: string, deploy: Owner | null, calls: SnCall[], nonce: bigint, expiresAt: bigint, signature: string[], hashes: bigint[], index: number) {
  return send(n, [...(deploy ? [deployCall(n, deploy)] : []), asCall(account, 'execute_joint', [...callsCalldata(calls), nonce.toString(), expiresAt.toString(), ...signature, hashes.length.toString(), ...hashes.flatMap((h) => u256(h)), index.toString()])])
}

/** account.execute_session(key, recipient, amount, expires_at, r, s). */
export function executeSession(n: StarknetDeployment, account: string, key: string, recipient: string, amount: bigint, expiresAt: bigint, r: string, s: string) {
  return send(n, [asCall(account, 'execute_session', [key, recipient, ...u256(amount), expiresAt.toString(), r, s])])
}

/** Latest block and how fresh it is, for the health indicator. */
export async function health(n: StarknetDeployment) {
  const t = Date.now()
  try {
    const b = await n.provider.getBlockNumber()
    return { ok: true, latencyMs: Date.now() - t, block: b, status: 'healthy' }
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - t, block: null, status: (e as Error).message.slice(0, 120) }
  }
}
