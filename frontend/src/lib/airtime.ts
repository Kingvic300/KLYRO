/** Nigerian mobile numbers for airtime and data: one way to write them, and the network each was issued on. */

/** Prefixes, so the network is picked from the number. A ported number keeps its old prefix. */
const PREFIX: [string, string[]][] = [
  ['MTN', ['0703', '0704', '0706', '0707', '0803', '0806', '0810', '0813', '0814', '0816', '0903', '0906', '0913', '0916']],
  ['Airtel', ['0701', '0708', '0802', '0808', '0812', '0901', '0902', '0904', '0907', '0911', '0912']],
  ['Glo', ['0705', '0805', '0807', '0811', '0815', '0905', '0915']],
  ['9mobile', ['0809', '0817', '0818', '0908', '0909']],
]
export const networkOf = (n: string) => (n.length >= 4 ? PREFIX.find(([, ps]) => ps.includes(n.slice(0, 4)))?.[0] : undefined)

/** Whatever was typed or pasted ("+234 803 123 4567", "803 123 4567") as 08031234567. Works on a number half typed. */
export function mobile(typed: string): string {
  let d = typed.replace(/\D/g, '')
  if (d.startsWith('234')) d = `0${d.slice(3)}`
  else if (/^[789][01]/.test(d)) d = `0${d}`
  return d.replace(/^0+(?=0)/, '').slice(0, 11)
}
/** The same rule the server has. */
export const isMobile = (n: string) => /^0[789][01]\d{8}$/.test(n)

/** The numbers bought for lately, newest first, each once, with the network that delivered. */
export function recentNumbers(orders: { customerId: string; product: string; category: string; status: string }[], leaveOut: string[], most = 4) {
  const out: { number: string; provider: string }[] = []
  for (const o of orders) {
    if (o.status !== 'delivered' || (o.category !== 'airtime' && o.category !== 'data') || !isMobile(o.customerId) || leaveOut.includes(o.customerId)) continue
    if (out.length < most && !out.some((x) => x.number === o.customerId)) out.push({ number: o.customerId, provider: o.product.split(' ')[0]! })
  }
  return out
}
