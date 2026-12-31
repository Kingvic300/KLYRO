/** Every request to the Klyro server goes through call(). */
import { API_URL } from './config'
import { dropToken, liveToken, slideToken } from './session'

export class KlyroError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'KlyroError'
  }
}
/** Waits between retries while the server restarts: about 20 seconds in all. */
const RETRY_MS = [500, 1000, 2000, 3000, 5000, 8000]
const TIMEOUT_MS = 60_000

/**
 * A deploy restarts the server for a few seconds, so reads are tried again on any failure. A write is tried again only on 502 or
 * 503 from the proxy, which mean it never arrived; any other lost write is `unreachable`: it may have gone through.
 */
export async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, auth = false): Promise<T> {
  const token = auth ? liveToken() : null
  const headers: Record<string, string> = { accept: 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  const safe = method === 'GET'
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= RETRY_MS.length
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), TIMEOUT_MS)
    try {
      const res = await fetch(API_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: stop.signal })
      const text = await res.text()
      let data: any = {}
      try {
        data = text ? JSON.parse(text) : {}
      } catch (e) {
        // An answer cut off half way is a lost connection, not an empty answer.
        if (res.ok) throw e
      }
      // A chain staff paused answers 503 on purpose: say so at once.
      const paused = data.code === 'chain_paused' || data.retry === false
      const busy = !paused && (res.status === 502 || res.status === 503 || (safe && res.status === 504))
      if (busy && !last) {
        await wait(RETRY_MS[attempt]!)
        continue
      }
      if (res.status === 401 && token) dropToken(token)
      if (!res.ok) throw new KlyroError(data.error ?? `Something went wrong (${res.status}).`, data.code ?? 'error', res.status)
      if (token) slideToken()
      return data as T
    } catch (e) {
      if (e instanceof KlyroError) throw e
      if (!safe || last) throw new KlyroError('Could not reach Klyro. Check your connection.', 'unreachable', 0)
      await wait(RETRY_MS[attempt]!)
    } finally {
      clearTimeout(timer)
    }
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
