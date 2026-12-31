/** Money and dates as text. Written out by hand: phones differ in which number formats they carry. */
const group = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** 1234.5 → "1,234.50" with `min` and `max` decimals. Rounds to nearest. */
export function num(n: number, max = 2, min = 0): string {
  if (!Number.isFinite(n)) return '0'
  const [w, f = ''] = Math.abs(n).toFixed(max).split('.')
  let d = f
  while (d.length > min && d.endsWith('0')) d = d.slice(0, -1)
  return `${n < 0 && Number(Math.abs(n).toFixed(max)) > 0 ? '−' : ''}${group(w!)}${d ? `.${d}` : ''}`
}
const signed = (n: number, sign: string, body: string) => `${n < 0 ? '−' : ''}${sign}${body}`
/** ₦12,345.60 */
export const ngn = (n: number) => signed(n, '₦', num(Math.abs(n), 2, 2))
/** ₦12,346 */
export const naira = (n: number | string) => signed(Number(n), '₦', num(Math.abs(Number(n)), 2))
export const usd = (n: number) => signed(n, '$', num(Math.abs(n), 2, 2))
/** "12.5 USDC" */
export const token = (n: number | string, symbol: string) => `${num(Number(n), symbol === 'USDC' || symbol === 'USDT' ? 2 : 4)} ${symbol}`
/** Every decimal the amount has: for a review, where rounding would hide something. */
export const exact = (s: string) => {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(s)
  if (!m) return s
  const f = (m[3] ?? '').replace(/0+$/, '')
  return `${m[1] === '-' ? '−' : m[1]}${group(m[2]!)}${f ? `.${f}` : ''}`
}
export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a)

/** What someone typed as an amount: digits and one point, at most `places` after it. A phone set to French types a comma. */
export function typedAmount(s: string, places: number) {
  const [w = '', ...rest] = s.replace(/,/g, '.').replace(/[^\d.]/g, '').split('.')
  const whole = w.replace(/^0+(?=\d)/, '').slice(0, 12)
  return rest.length && places ? `${whole || '0'}.${rest.join('').slice(0, places)}` : whole
}
/** Shows a typed amount with commas, keeping a point still being typed. */
export const typed = (s: string) => {
  const [w = '', f] = s.split('.')
  return group(w) + (f === undefined ? '' : `.${f}`)
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export function dayLabel(t: number, now = Date.now()) {
  const d = new Date(t)
  const n = new Date(now)
  const days = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === n.getFullYear() ? '' : ` ${d.getFullYear()}`}`
}
export function clock(t: number) {
  const d = new Date(t)
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`
}
