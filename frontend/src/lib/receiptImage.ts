/**
 * Draws a payment receipt as a PNG (1080 × 1350, the shape WhatsApp and Instagram show whole),
 * so it can be shared as a picture rather than a link.
 */
import { arrivesText, short, type Arrives } from './stellar'

export interface ReceiptData {
  hash: string
  title: string
  status: string
  at: string
  from: string
  payments: { asset: string; delta: string; counterparty: string }[]
  feePaidBy: string
  arrives?: Arrives | null
  network: string
  /** The payment in naira at its day's market rate, already formatted. */
  naira?: string
  /** The sender's own line, e.g. "Rent for March". */
  note?: string
}

const W = 1080
const H = 1350

function loadImage(src: string) {
  return new Promise<HTMLImageElement | null>((resolve) => {
    const i = new Image()
    i.onload = () => resolve(i)
    i.onerror = () => resolve(null)
    i.src = src
  })
}

export async function receiptPng(r: ReceiptData, url: string): Promise<Blob> {
  await document.fonts?.ready
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d')!
  const display = "'Sora Variable', 'Sora', system-ui, sans-serif"
  const body = "'Atkinson Hyperlegible Next Variable', 'Atkinson Hyperlegible Next', system-ui, sans-serif"
  const mono = "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, monospace"
  const ok = r.status === 'confirmed'

  // Background and card.
  g.fillStyle = '#0b0b0e'
  g.fillRect(0, 0, W, H)
  g.fillStyle = '#16161b'
  g.beginPath()
  g.roundRect(60, 60, W - 120, H - 120, 48)
  g.fill()

  // Brand.
  const logo = await loadImage('/logo/logo-192.png')
  if (logo) g.drawImage(logo, 120, 120, 72, 72)
  g.fillStyle = '#f4f4f5'
  g.font = `600 40px ${display}`
  g.textBaseline = 'middle'
  g.fillText('Klyro receipt', logo ? 212 : 120, 156)

  // Status mark.
  const cy = 330
  g.fillStyle = ok ? 'rgba(52, 211, 153, 0.15)' : 'rgba(248, 113, 113, 0.15)'
  g.beginPath()
  g.arc(W / 2, cy, 70, 0, Math.PI * 2)
  g.fill()
  g.strokeStyle = ok ? '#34d399' : '#f87171'
  g.lineWidth = 12
  g.lineCap = 'round'
  g.beginPath()
  if (ok) {
    g.moveTo(W / 2 - 30, cy + 2)
    g.lineTo(W / 2 - 6, cy + 26)
    g.lineTo(W / 2 + 34, cy - 22)
  } else {
    g.moveTo(W / 2 - 26, cy - 26)
    g.lineTo(W / 2 + 26, cy + 26)
    g.moveTo(W / 2 + 26, cy - 26)
    g.lineTo(W / 2 - 26, cy + 26)
  }
  g.stroke()

  // Amount.
  g.textAlign = 'center'
  const main = r.payments[0]
  g.fillStyle = '#f4f4f5'
  g.font = `600 110px ${display}`
  g.fillText(main ? `${main.delta.replace('-', '')} ${main.asset}` : r.title, W / 2, 510)
  g.fillStyle = '#a1a1aa'
  g.font = `400 36px ${body}`
  g.fillText(ok ? 'Payment confirmed' : `Payment ${r.status}`, W / 2, 590)

  // Details.
  const rows: [string, string][] = [
    // One payment: its amount is the headline above, so the row names who got it. Several: one row each.
    ...(r.payments.length === 1
      ? [['To', short(r.payments[0].counterparty)] as [string, string]]
      : r.payments.map((p): [string, string] => [`To ${short(p.counterparty)}`, `${p.delta.replace('-', '')} ${p.asset}`])),
    ...(r.arrives && r.arrives.state !== 'returned' ? [[r.arrives.state === 'arrived' ? 'They got' : 'They get', arrivesText(r.arrives)] as [string, string]] : []),
    ...(r.note ? [['Note', r.note.length > 34 ? `${r.note.slice(0, 33)}…` : r.note] as [string, string]] : []),
    ...(r.naira ? [['In naira', r.naira] as [string, string]] : []),
    ['From', short(r.from)] as [string, string],
    ['Date', new Date(r.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })] as [string, string],
    ['Network', `Stellar ${r.network}`] as [string, string],
    ['Fee', `Paid by ${r.feePaidBy}`] as [string, string],
    ['Transaction', `${r.hash.slice(0, 10)}…${r.hash.slice(-10)}`] as [string, string],
  ].slice(0, 8)
  let y = 700
  g.font = `400 34px ${body}`
  for (const [k, v] of rows) {
    g.strokeStyle = '#27272a'
    g.lineWidth = 2
    g.beginPath()
    g.moveTo(120, y - 40)
    g.lineTo(W - 120, y - 40)
    g.stroke()
    g.textAlign = 'left'
    g.fillStyle = '#a1a1aa'
    g.fillText(k, 120, y)
    g.textAlign = 'right'
    g.fillStyle = '#f4f4f5'
    g.font = `500 34px ${k === 'Transaction' ? mono : body}`
    g.fillText(v, W - 120, y)
    g.font = `400 34px ${body}`
    y += 80
  }

  // Footer: where anyone can check it.
  g.textAlign = 'center'
  g.fillStyle = '#71717a'
  g.font = `400 28px ${body}`
  g.fillText('Check this payment at', W / 2, H - 170)
  g.fillStyle = '#d4d4d8'
  g.font = `500 28px ${mono}`
  const shown = url.replace(/^https?:\/\//, '')
  g.fillText(shown.length > 60 ? `${shown.slice(0, 57)}…` : shown, W / 2, H - 125)

  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not draw the receipt.'))), 'image/png'))
}

/** Shares the receipt picture (the phone's share sheet lists WhatsApp), or downloads it where sharing files is not supported. */
export async function shareReceipt(r: ReceiptData, url: string): Promise<'shared' | 'downloaded'> {
  const blob = await receiptPng(r, url)
  const file = new File([blob], `klyro-receipt-${r.hash.slice(0, 8)}.png`, { type: 'image/png' })
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text: `Klyro receipt: ${url}` })
      return 'shared'
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'shared'
    }
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = file.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  return 'downloaded'
}
