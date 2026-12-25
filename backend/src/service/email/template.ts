/**
 * One look for every Klyro email. Each message is described as data (title, paragraphs, an optional
 * code, button, detail rows and callout) and rendered twice: an HTML version built from tables and
 * inline styles, which is what email clients reliably show, and a plain-text version from the
 * same content.
 *
 * The header mark is an animated GIF (frontend/public/email/eye.gif, made by
 * scripts/email-eye.py): the keyhole's eye looks left, right and blinks. Email clients drop SVG
 * and CSS animation, so a GIF is the only motion that plays in Gmail and Outlook. Clients that
 * show only the first frame get the open eye.
 */

export type Tone = 'info' | 'warn' | 'bad' | 'ok'

export interface MailContent {
  subject: string
  /** Shown after the subject in the inbox list. */
  preheader: string
  /** Small label above the title, e.g. "Security alert". */
  tag?: { text: string; tone: Tone }
  title: string
  /** Paragraphs. `**bold**` is supported; everything else is escaped. */
  body: string[]
  code?: { value: string; note: string }
  button?: { label: string; url: string }
  rows?: [label: string, value: string][]
  callout?: { tone: Tone; text: string }
  /** Why this person got the email. */
  reason?: string
}

export interface RenderedMail {
  subject: string
  text: string
  html: string
}

const C = {
  page: '#f4f2ee',
  card: '#ffffff',
  line: '#e6e1d9',
  fg: '#17130f',
  dim: '#5f584f',
  faint: '#9a9287',
  accent: '#ff5b2e',
  onAccent: '#1a0b05',
  raise: '#f1ede7',
}
const TONE: Record<Tone, { fg: string; bg: string; border: string }> = {
  info: { fg: '#c2390f', bg: '#fff1ec', border: '#ffd2c2' },
  warn: { fg: '#b45309', bg: '#fff4e6', border: '#fbd9b0' },
  bad: { fg: '#c42424', bg: '#fdeeee', border: '#f6c9c9' },
  ok: { fg: '#0b7a56', bg: '#e9f8f1', border: '#bde8d6' },
}
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace"

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const rich = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, `<strong style="color:${C.fg};font-weight:600">$1</strong>`)
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1')

export function renderMail(m: MailContent, appUrl: string): RenderedMail {
  const base = appUrl.replace(/\/$/, '')
  return { subject: m.subject, text: toText(m, base), html: toHtml(m, base) }
}

function toText(m: MailContent, base: string) {
  const out: string[] = [m.title, '']
  if (m.code) out.push(`Your code: ${m.code.value}`, m.code.note, '')
  for (const p of m.body) out.push(plain(p), '')
  if (m.rows?.length) out.push(...m.rows.map(([k, v]) => `${k}: ${v}`), '')
  if (m.callout) out.push(plain(m.callout.text), '')
  if (m.button) out.push(`${m.button.label}: ${m.button.url}`, '')
  out.push('Klyro', base)
  if (m.reason) out.push('', m.reason)
  return out.join('\n')
}

function toHtml(m: MailContent, base: string) {
  const host = base.replace(/^https?:\/\//, '')
  const tag = m.tag
    ? `<tr><td style="padding:0 32px 12px"><span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${TONE[m.tag.tone].bg};color:${TONE[m.tag.tone].fg};font:600 11px/1.4 ${SANS};letter-spacing:.06em;text-transform:uppercase">${esc(m.tag.text)}</span></td></tr>`
    : ''
  // An invite code (KLY-XXXX-XXXX) is twice as long as a six-digit one: smaller, so it stays on one line on a phone.
  const code = m.code
    ? `<tr><td style="padding:8px 32px 24px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;background:${C.raise};border:1px solid ${C.line};border-radius:16px">
          <tr><td align="center" style="padding:22px 16px 6px;font:600 ${m.code.value.length > 8 ? '22px/1.4' : '34px/1.2'} ${MONO};letter-spacing:${m.code.value.length > 8 ? 1 : 10}px;white-space:nowrap;color:${C.fg}">${esc(m.code.value)}</td></tr>
          <tr><td align="center" style="padding:0 16px 18px;font:400 13px/1.5 ${SANS};color:${C.dim}">${esc(m.code.note)}</td></tr>
        </table>
      </td></tr>`
    : ''
  const body = m.body.map((p) => `<tr><td style="padding:0 32px 14px;font:400 15px/1.65 ${SANS};color:${C.dim}">${rich(p)}</td></tr>`).join('')
  const rows = m.rows?.length
    ? `<tr><td style="padding:6px 32px 20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border-top:1px solid ${C.line}">
          ${m.rows
            .map(
              ([k, v]) =>
                `<tr><td style="padding:11px 0;border-bottom:1px solid ${C.line};font:400 13px/1.5 ${SANS};color:${C.faint};white-space:nowrap;vertical-align:top">${esc(k)}</td><td align="right" style="padding:11px 0 11px 16px;border-bottom:1px solid ${C.line};font:500 13px/1.5 ${SANS};color:${C.fg};word-break:break-all">${esc(v)}</td></tr>`,
            )
            .join('')}
        </table>
      </td></tr>`
    : ''
  const callout = m.callout
    ? `<tr><td style="padding:4px 32px 20px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;background:${TONE[m.callout.tone].bg};border:1px solid ${TONE[m.callout.tone].border};border-radius:12px"><tr><td style="padding:14px 16px;font:400 14px/1.6 ${SANS};color:${TONE[m.callout.tone].fg}">${rich(m.callout.text).replace(new RegExp(`color:${C.fg}`, 'g'), `color:${TONE[m.callout.tone].fg}`)}</td></tr></table></td></tr>`
    : ''
  const button = m.button
    ? `<tr><td style="padding:8px 32px 28px">
        <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate"><tr>
          <td align="center" bgcolor="${C.accent}" style="border-radius:999px">
            <a href="${esc(m.button.url)}" target="_blank" style="display:inline-block;padding:14px 28px;border-radius:999px;font:600 15px/1 ${SANS};color:${C.onAccent};text-decoration:none">${esc(m.button.label)} &rarr;</a>
          </td>
        </tr></table>
        <p style="margin:12px 0 0;font:400 12px/1.5 ${SANS};color:${C.faint}">Or open <a href="${esc(m.button.url)}" style="color:${C.dim};word-break:break-all">${esc(m.button.url)}</a></p>
      </td></tr>`
    : ''

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(m.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${C.page};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(m.preheader)}${'&#8204;&nbsp;'.repeat(60)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page}">
  <tr><td align="center" style="padding:32px 12px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
      <tr><td style="padding:0 8px 20px">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="vertical-align:middle"><a href="${esc(base)}" target="_blank"><img src="${esc(base)}/email/eye.gif" width="44" height="44" alt="Klyro" style="display:block;border:0;border-radius:11px"></a></td>
          <td style="vertical-align:middle;padding-left:10px;font:700 22px/1 ${SANS};letter-spacing:-.04em;color:${C.fg}">klyro</td>
        </tr></table>
      </td></tr>
      <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:20px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="height:32px;font-size:0;line-height:0">&nbsp;</td></tr>
          ${tag}
          <tr><td style="padding:0 32px 14px;font:700 24px/1.25 ${SANS};letter-spacing:-.02em;color:${C.fg}">${esc(m.title)}</td></tr>
          ${code}${body}${rows}${callout}${button}
          <tr><td style="height:12px;font-size:0;line-height:0">&nbsp;</td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:24px 8px 0;font:400 12px/1.6 ${SANS};color:${C.faint}">
        ${m.reason ? `${esc(m.reason)}<br>` : ''}Klyro never asks for your PIN, passkey or recovery file by email.<br>
        <a href="${esc(base)}" target="_blank" style="color:${C.dim};text-decoration:none">${esc(host)}</a>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`
}
