/** Shared by scheduled payments and rules: exact amounts and who a payment goes to. */
import { useEffect, useState } from 'react'
import { isStellarAddress, looksLikePhone, looksLikeUsername, myAddress, phones, prettyPhone, usernames } from './stellar'
import { findContact } from './payees'

/** "1.5" × 3 → "4.5", exactly: amounts are 7-decimal fixed point, never floats. */
const SCALE = 10_000_000n
export function times(amount: string, n: number): string | null {
  const m = /^(\d*)(?:\.(\d{0,7}))?$/.exec(amount.trim())
  if (!m || (!m[1] && !m[2])) return null
  const u = BigInt((m[1] || '0') + (m[2] ?? '').padEnd(7, '0')) * BigInt(n)
  const frac = (u % SCALE).toString().padStart(7, '0').replace(/0+$/, '')
  return `${u / SCALE}${frac ? `.${frac}` : ''}`
}

/** Who to pay: a Stellar address, a saved recipient, an @username or a phone number on Klyro. */
export async function resolvePayee(text: string): Promise<{ address: string; name: string | null }> {
  const t = text.trim()
  if (isStellarAddress(t)) return { address: t, name: null }
  const c = findContact(t)
  if (c && isStellarAddress(c.address)) return { address: c.address, name: c.name }
  if (looksLikePhone(t)) {
    const w = await phones.lookup(myAddress()!, t).catch(() => null)
    if (!w) throw new Error(`${prettyPhone(t)} is not on Klyro yet.`)
    return { address: w.address, name: w.name ? `@${w.name}` : prettyPhone(t) }
  }
  if (looksLikeUsername(t)) {
    const u = await usernames.resolve(t).catch(() => null)
    if (!u) throw new Error(`No Klyro user or saved recipient called ${t}.`)
    return { address: u.address, name: `@${u.name}` }
  }
  throw new Error('Enter a Stellar address, an @username, a phone number or a saved recipient.')
}

export type Payee = { address: string; name: string | null }
/** Looks the recipient up as it is typed, quietly, so the form can show who it will pay. */
export function usePayee(text: string) {
  const [payee, setPayee] = useState<Payee | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setPayee(null)
    setError(null)
    const t = text.trim()
    if (!t) return
    let live = true
    const timer = setTimeout(
      () =>
        resolvePayee(t).then(
          (p) => live && setPayee(p),
          (e: Error) => live && setError(e.message),
        ),
      400,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [text])
  return { payee, error }
}
