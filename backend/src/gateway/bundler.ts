/**
 * The outside sender for networks where people pay their own gas (EVM_USER_GAS_NETWORKS): an ERC-4337 bundler, by its standard JSON-RPC.
 * It puts a signed operation on the network and is repaid by the EntryPoint from the wallet that signed, so Klyro holds no coin there.
 * It cannot change an operation, only send it or not. Its URL carries an API key: it is never logged, thrown or returned.
 */
import { toHex, type Hex } from 'viem'

export class BundlerError extends Error {
  /** `refused`: it answered no, so nothing was sent. Otherwise nobody knows, and the operation may still go through. */
  constructor(
    message: string,
    readonly refused: boolean,
  ) {
    super(message)
  }
}

export type Bundler = <T>(method: string, params: unknown[]) => Promise<T>

/** Hides anything that could be the URL or its key. */
const clean = (s: string) => s.replace(/https?:\/\/\S+/g, '[bundler]').slice(0, 300)

/** `template`: the bundler's URL, with {chainId} where it goes. */
export function bundlerAt(template: string, chainId: number, fetcher: typeof fetch = fetch): Bundler {
  const url = template.replace('{chainId}', String(chainId))
  return async <T>(method: string, params: unknown[]) => {
    let res: Response
    let body: { result?: T; error?: { message?: string } } | null
    try {
      res = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) })
      body = (await res.json().catch(() => null)) as typeof body
    } catch {
      throw new BundlerError('The bundler did not answer.', false)
    }
    if (body?.error) throw new BundlerError(clean(body.error.message ?? 'refused'), true)
    // 4xx: turned away at the door (a bad key, too many requests). Anything else without a result is unknown.
    if (!body || !('result' in body)) throw new BundlerError(`The bundler answered ${res.status}.`, res.status >= 400 && res.status < 500)
    return body.result as T
  }
}

/** An operation as JSON-RPC takes it: numbers as hex. */
export const rpcOp = (op: object) => Object.fromEntries(Object.entries(op).map(([k, v]) => [k, typeof v === 'bigint' ? toHex(v) : v])) as Record<string, Hex>
