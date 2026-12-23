/**
 * Link previews: the title, text and picture a chat app shows when a Klyro link is shared. The page is a single-page app, so
 * crawlers that don't run scripts would otherwise see one generic card for every link. Only what a link already shows to
 * anyone who opens it goes in a card, and a claim link's secret is in the part after the `#`, which never reaches the server.
 */
export interface Card {
  title: string
  description: string
  /** One of the pictures under /og. */
  image: 'default' | 'pay' | 'claim' | 'receipt' | 'invite' | 'recover'
}

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const short = (a: string) => (a.length > 14 ? `${a.slice(0, 5)}…${a.slice(-4)}` : a)
/** A username or an address, safe to show: nothing else is let through. */
const who = (v: string) => (/^@?[a-z0-9_.-]{1,32}$/i.test(v) ? v : /^G[A-Z2-7]{55}$/.test(v) ? short(v) : /^0x[0-9a-fA-F]{40}$/.test(v) ? short(v) : null)

export const DEFAULT_CARD: Card = { title: 'Klyro: your money across chains, in one place', description: 'Hold, receive, swap and send digital dollars across networks, then cash out to a Nigerian bank. All from one app.', image: 'default' }

export interface PayRow {
  amount: string | null
  asset: string
  memo: string | null
  status: string
  to: string
}

export function payCard(r: PayRow | null): Card {
  if (!r) return { ...DEFAULT_CARD, title: 'Klyro payment request', description: 'This payment request could not be found.', image: 'pay' }
  const what = r.amount ? `${r.amount} ${r.asset}` : r.asset
  if (r.status === 'paid') return { title: `Paid: ${what} on Klyro`, description: 'This payment request has been paid.', image: 'pay' }
  if (r.status !== 'open') return { title: `Payment request: ${what}`, description: `This request is ${r.status}.`, image: 'pay' }
  const note = r.memo ? clip(r.memo.replace(/\s+/g, ' ').trim(), 110) : ''
  return {
    title: r.amount ? `Pay ${what} on Klyro` : `Pay ${r.asset} on Klyro`,
    description: `${note ? `${note}. ` : ''}Requested by ${short(r.to)}. Open the link and pay with your passkey.`,
    image: 'pay',
  }
}

export function receiptCard(title: string | null): Card {
  return { title: title ? clip(title, 90) : 'Klyro payment receipt', description: 'A payment made with Klyro. Open the link for the full receipt.', image: 'receipt' }
}

export const CLAIM_CARD: Card = { title: 'You were sent money on Klyro', description: 'Open the link and claim it with a passkey. No seed phrase, no app to install.', image: 'claim' }
export const RECOVER_CARD: Card = { title: 'Help recover a Klyro wallet', description: 'A recovery request is waiting for you. Open the link to review it.', image: 'recover' }

export function inviteCard(ref: string | null): Card {
  const w = ref ? who(ref) : null
  return { title: w ? `${w} invited you to Klyro` : 'Join me on Klyro', description: 'Your money across chains, in one place. Receive, swap, send and cash out to a Nigerian bank.', image: 'invite' }
}

export function payMeCard(to: string | null): Card {
  const w = to ? who(to) : null
  return { title: w ? `Pay ${w} on Klyro` : 'Pay on Klyro', description: 'Open the link, check the amount and pay with your passkey.', image: 'pay' }
}

export const nameCard = (name: string): Card => ({ title: `Pay ${name}@klyro`, description: 'Pay from any wallet. Pick a coin and a network, and get the right address and code.', image: 'pay' })

/** The card page for a shared link, as the HTML a crawler reads. People who open it are sent on to the real page. */
export function cardHtml(card: Card, appUrl: string, url: string) {
  const app = appUrl.replace(/\/$/, '')
  const image = `${app}/og/${card.image}.png`
  const t = esc(card.title)
  const d = esc(card.description)
  const u = esc(url)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${t}</title>
<meta name="description" content="${d}">
<meta property="og:site_name" content="Klyro"><meta property="og:type" content="website">
<meta property="og:title" content="${t}"><meta property="og:description" content="${d}"><meta property="og:url" content="${u}">
<meta property="og:image" content="${esc(image)}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${t}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${t}"><meta name="twitter:description" content="${d}"><meta name="twitter:image" content="${esc(image)}">
<meta http-equiv="refresh" content="0;url=${u}">
</head><body><a href="${u}">Open in Klyro</a></body></html>`
}

/** Which card a path asks for. `lookup` is only called for the paths that need a database. */
export async function cardFor(
  path: string,
  query: URLSearchParams,
  lookup: { pay: (id: string) => Promise<PayRow | null>; name: (typed: string) => Promise<string | null>; receipt: (hash: string) => Promise<string | null> },
): Promise<{ card: Card; url: string }> {
  const p = path.replace(/\/+$/, '') || '/'
  let m: RegExpExecArray | null
  // A name, or a payment request: a request's id is 12 characters, and a name that long is linked with an @.
  if ((m = /^\/pay\/(@?[A-Za-z0-9_]{3,20})$/.exec(p)) && m[1]!.length !== 12) {
    const name = await lookup.name(m[1]!)
    if (name) return { card: nameCard(name), url: `/pay/${m[1]}` }
  }
  if ((m = /^\/pay\/([A-Za-z0-9_-]{1,64})$/.exec(p))) return { card: payCard(await lookup.pay(m[1]!)), url: `/pay/${m[1]}` }
  if ((m = /^\/receipt\/([0-9a-f]{64})$/.exec(p))) return { card: receiptCard(await lookup.receipt(m[1]!)), url: `/receipt/${m[1]}` }
  if (p === '/claim') return { card: CLAIM_CARD, url: '/claim' }
  if (p === '/recover' || p === '/recover-wallet') return { card: RECOVER_CARD, url: p }
  if (p === '/app') {
    const ref = query.get('ref')
    return { card: inviteCard(ref), url: ref && who(ref) ? `/app?ref=${encodeURIComponent(ref)}` : '/app' }
  }
  if (p === '/app/pay') {
    const to = query.get('to')
    return { card: payMeCard(to), url: to && who(to) ? `/app/pay?to=${encodeURIComponent(to)}` : '/app/pay' }
  }
  return { card: DEFAULT_CARD, url: '/' }
}
