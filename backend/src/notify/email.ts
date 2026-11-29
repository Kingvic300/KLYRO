/**
 * Email delivery. ResendProvider calls the Resend REST API (POST https://api.resend.com/emails,
 * Bearer key, JSON {from, to, subject, text}). Without EMAIL_API_KEY it is never constructed, and
 * live delivery is unverified. ConsoleProvider prints mail to stdout and is refused in production.
 * MemoryProvider is for tests.
 */
export interface Email {
  to: string
  subject: string
  text: string
}
export interface EmailProvider {
  readonly name: 'resend' | 'console' | 'memory'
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
        body: JSON.stringify({ from: this.from, to: [m.to], subject: m.subject, text: m.text }),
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
