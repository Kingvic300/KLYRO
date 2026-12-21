/**
 * Address poisoning: a scammer makes an address that starts and ends like one you have paid and sends you
 * a tiny amount from it, so you copy theirs from your history next time. The server blocks a payment to
 * such an address; this marks the scammer's payment in your activity so you don't copy it.
 */
const base = (a: string) => a.replace(/^M/, 'G')

/** The address you have paid that `a` imitates, or null. Matches the server's check in risk.ts. */
export function lookalikeOf(a: string, paid: Iterable<string>): string | null {
  if (a.startsWith('M')) return null
  for (const k of paid) {
    const b = base(k)
    if (k.startsWith('M')) continue
    if (a !== b && a[0] === b[0] && a.slice(1, 5) === b.slice(1, 5) && a.slice(-4) === b.slice(-4)) return k
  }
  return null
}
