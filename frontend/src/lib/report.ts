/**
 * Sends crashes in this browser to the Klyro server, which lists them in Admin.
 * Refusals from our own API are left out: the server has already logged those.
 */
import { API_URL, ApiError } from './api'

const sent = new Set<string>()

/** Claim secrets and tokens travel in query strings and fragments, so neither leaves the browser. */
const clean = (s: string) => s.replace(/(https?:\/\/[^\s?#)]+)[?#][^\s):]*/g, '$1')

/** Not ours to fix: a dropped connection, a cancelled request, another extension's script. */
const NOISE = /AbortError|Failed to fetch|NetworkError|Load failed|ResizeObserver loop|^Script error|extension:\/\/|__firefox__/i

/** A script put into the page by the browser or an add-on: Firefox names it "anonymous code", and no file of ours is in the stack. */
const injected = (stack = '') => stack.includes('<anonymous code>') && !stack.includes(location.origin)

let leaving = false
/** The page is reloading to pick up a new build: whatever breaks in that moment is not a fault. */
export const stopReports = () => void (leaving = true)

export function report(err: unknown) {
  if (leaving || !API_URL || import.meta.env.DEV || err instanceof ApiError) return
  const e = err instanceof Error ? err : null
  const message = clean(e ? `${e.name}: ${e.message}` : String(err)).slice(0, 500)
  const stack = e?.stack ? clean(e.stack).slice(0, 4000) : undefined
  // Once each, and a handful per visit: a render loop must not flood the log.
  if (!message || NOISE.test(`${message} ${stack ?? ''}`) || injected(stack) || sent.has(message) || sent.size >= 10) return
  sent.add(message)
  void fetch(API_URL.replace(/\/$/, '') + '/v1/client-errors', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, stack, path: location.pathname.slice(0, 200), browser: navigator.userAgent.slice(0, 300) }),
    keepalive: true,
  }).catch(() => {})
}

export function listenForErrors() {
  window.addEventListener('error', (e) => report(e.error ?? e.message))
  window.addEventListener('unhandledrejection', (e) => report(e.reason))
}
