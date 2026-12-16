/**
 * Every call to a market data provider goes through here: a timeout, a few retries with backoff, one request in flight per URL,
 * and a circuit breaker so a provider that is down is skipped instead of waited on. Keys are never logged.
 */
export class UpstreamError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface UpstreamStats {
  provider: string
  state: 'closed' | 'open'
  ok: number
  failed: number
  rateLimited: number
  lastMs: number | null
  lastOkAt: string | null
  lastError: string | null
}

interface Opts {
  timeoutMs?: number
  retries?: number
  /** Base delay of the backoff, in ms. */
  backoffMs?: number
  /** Failures in a row before the breaker opens, and how long it stays open. */
  breakAfter?: number
  breakForMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

const registry = new Map<string, Upstream>()
export const upstreamStats = (): UpstreamStats[] => [...registry.values()].map((u) => u.stats())
export const resetUpstreams = () => registry.clear()

export class Upstream {
  private inflight = new Map<string, Promise<unknown>>()
  private streak = 0
  private openUntil = 0
  private s: UpstreamStats
  private o: Required<Opts>

  constructor(
    readonly provider: string,
    private readonly fetcher: typeof fetch,
    opts: Opts = {},
  ) {
    this.o = { timeoutMs: 8000, retries: 2, backoffMs: 300, breakAfter: 5, breakForMs: 30_000, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(), ...opts }
    this.s = { provider, state: 'closed', ok: 0, failed: 0, rateLimited: 0, lastMs: null, lastOkAt: null, lastError: null }
    registry.set(provider, this)
  }

  stats(): UpstreamStats {
    return { ...this.s, state: this.o.now() < this.openUntil ? 'open' : 'closed' }
  }

  /** GET and parse JSON. The same URL asked twice at once is fetched once. */
  json<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
    const key = url + JSON.stringify(Object.keys(headers).sort())
    const hit = this.inflight.get(key) as Promise<T> | undefined
    if (hit) return hit
    const p = this.run<T>(url, headers).finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }

  private async run<T>(url: string, headers: Record<string, string>): Promise<T> {
    if (this.o.now() < this.openUntil) throw new UpstreamError(this.provider, 503, `${this.provider} is paused after repeated failures`)
    let last: UpstreamError | null = null
    for (let attempt = 0; attempt <= this.o.retries; attempt++) {
      const t0 = this.o.now()
      try {
        const r = await this.fetcher(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(this.o.timeoutMs) })
        this.s.lastMs = this.o.now() - t0
        if (r.ok) {
          const body = (await r.json()) as T
          this.streak = 0
          this.s.ok++
          this.s.lastOkAt = new Date(this.o.now()).toISOString()
          return body
        }
        if (r.status === 429) this.s.rateLimited++
        last = new UpstreamError(this.provider, r.status, `${this.provider} answered ${r.status}`)
        // A client error other than 429 will not get better by asking again.
        if (r.status < 500 && r.status !== 429) break
        const wait = Number(r.headers.get('retry-after'))
        if (attempt < this.o.retries) await this.o.sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait * 1000, 2000) : this.o.backoffMs * 2 ** attempt)
      } catch (e) {
        last = new UpstreamError(this.provider, 0, `${this.provider} did not answer (${(e as Error).name === 'TimeoutError' ? 'timed out' : 'network error'})`)
        if (attempt < this.o.retries) await this.o.sleep(this.o.backoffMs * 2 ** attempt)
      }
    }
    this.s.failed++
    this.s.lastError = last!.message
    // Only the provider's own trouble counts toward the breaker, not a request it rightly refused.
    if (last!.status === 0 || last!.status === 429 || last!.status >= 500) {
      if (++this.streak >= this.o.breakAfter) this.openUntil = this.o.now() + this.o.breakForMs
    }
    throw last!
  }
}
