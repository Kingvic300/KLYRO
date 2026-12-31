/** Dates of birth as people type them. */
export const typedDate = (s: string) => {
  const d = s.replace(/\D/g, '').slice(0, 8)
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('/')
}
/** "05/11/1998" as 1998-11-05. Only a real day, of someone 18 or older. */
export function birthDate(s: string, now = new Date()): { ok: true; iso: string } | { ok: false; why: string } {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s)
  if (!m) return { ok: false, why: 'Enter your date of birth.' }
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const t = new Date(Date.UTC(y, mo - 1, d))
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d || y < 1900) return { ok: false, why: 'That day does not exist. Use day, month, year.' }
  if (Date.UTC(y + 18, mo - 1, d) > now.getTime()) return { ok: false, why: 'You must be 18 or older.' }
  return { ok: true, iso: `${m[3]}-${m[2]}-${m[1]}` }
}
