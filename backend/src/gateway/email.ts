/**
 * Email delivery. ResendProvider calls the Resend REST API (POST https://api.resend.com/emails,
 * Bearer key, JSON {from, to, subject, text, html}). Without EMAIL_API_KEY it is never constructed, and
 * live delivery is unverified. ConsoleProvider prints mail to stdout and is refused in production.
 * BrevoProvider calls Brevo's transactional API (POST https://api.brevo.com/v3/smtp/email, api-key
 * header). MemoryProvider is for tests.
 */
export interface Email {
  to: string
  subject: string
  text: string
  /** Optional HTML version; clients that cannot show it fall back to `text`. */
  html?: string
}
export interface EmailProvider {
  readonly name: 'resend' | 'brevo' | 'console' | 'memory'
  send(m: Email): Promise<{ id: string }>
}

export class EmailError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
  }
}

export class ResendProvider implements EmailProvider {
  readonly name = 'resend' as const
  constructor(
    private apiKey: string,
    private from: string,
    private f: typeof fetch = fetch,
  ) {}
  async send(m: Email) {
    let res: Response
    try {
      res = await this.f('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: this.from, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) }),
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new EmailError('Email provider unreachable', true)
    }
    if (!res.ok) throw new EmailError(`Email provider returned ${res.status}`, res.status === 429 || res.status >= 500)
    const body = (await res.json().catch(() => ({}))) as { id?: string }
    return { id: body.id ?? 'unknown' }
  }
}

/** Splits `Name <address>` (or a bare address) into Brevo's sender object. */
export function parseFrom(from: string): { name?: string; email: string } {
  const m = from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/)
  return m ? { ...(m[1] ? { name: m[1].replace(/^"|"$/g, '') } : {}), email: m[2].trim() } : { email: from.trim() }
}

export class BrevoProvider implements EmailProvider {
  readonly name = 'brevo' as const
  constructor(
    private apiKey: string,
    private from: string,
    private f: typeof fetch = fetch,
  ) {}
  async send(m: Email) {
    let res: Response
    try {
      res = await this.f('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': this.apiKey, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: parseFrom(this.from), to: [{ email: m.to }], subject: m.subject, textContent: m.text, ...(m.html ? { htmlContent: m.html } : {}) }),
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new EmailError('Email provider unreachable', true)
    }
    if (!res.ok) throw new EmailError(`Email provider returned ${res.status}`, res.status === 429 || res.status >= 500)
    const body = (await res.json().catch(() => ({}))) as { messageId?: string }
    return { id: body.messageId ?? 'unknown' }
  }
}

export class ConsoleProvider implements EmailProvider {
  readonly name = 'console' as const
  async send(m: Email) {
    process.stdout.write(`\n[dev email] to=${m.to} subject=${m.subject}\n${m.text}\n\n`)
    return { id: `console-${Date.now()}` }
  }
}

export class MemoryProvider implements EmailProvider {
  readonly name = 'memory' as const
  sent: Email[] = []
  fail = 0
  async send(m: Email) {
    if (this.fail > 0) {
      this.fail--
      throw new EmailError('simulated provider outage', true)
    }
    this.sent.push(m)
    return { id: `mem-${this.sent.length}` }
  }
  last(to?: string) {
    return [...this.sent].reverse().find((m) => !to || m.to === to)
  }
}
