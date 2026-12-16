import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Clock, Mail, ScrollText, ShieldCheck } from 'lucide-react'
import { api, setSession } from '../lib/api'
import { Button, cx } from '../components/ui'

/** Sign in: your staff email, then the 6-digit code sent to it. */
export default function Login() {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A note that is not an error (a new code was sent), and seconds until another code may be asked for.
  const [note, setNote] = useState<string | null>(null)
  const [wait, setWait] = useState(0)
  // Bumped after a wrong code so the boxes start fresh and take focus again.
  const [round, setRound] = useState(0)
  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim())

  const send = async () => {
    if (!emailOk) return setError('Enter your work email.')
    setBusy(true)
    setError(null)
    try {
      await api.login(email.trim())
      setNote(sent ? 'A new code is on its way.' : null)
      if (sent) (setCode(''), setRound((n) => n + 1))
      setWait(30)
      setSent(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const verify = async () => {
    if (!/^\d{6}$/.test(code)) return setError('The code is 6 digits.')
    setBusy(true)
    setError(null)
    try {
      const r = await api.verify(email.trim(), code)
      setSession({ token: r.token, email: r.email, until: Date.now() + r.expiresIn * 1000 })
    } catch (e) {
      setError((e as Error).message)
      setCode('')
      setRound((n) => n + 1)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait((n) => n - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])
  // The sixth digit signs in: no extra tap. A wrong code clears the boxes, so this cannot loop.
  useEffect(() => {
    if (sent && code.length === 6 && !busy) void verify()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code])

  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      {/* Brand side: always dark, whatever the theme. Hidden on phones. */}
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-rail p-10 text-rail-fg lg:flex xl:p-14">
        <div className="flex items-center gap-2.5">
          <img src="/favicon.svg" alt="" className="size-8" />
          <span className="font-display text-lg font-semibold">Klyro Admin</span>
        </div>

        <div className="max-w-md">
          <h2 className="font-display text-4xl leading-[1.1] font-semibold tracking-tight xl:text-5xl">
            The console behind every Klyro wallet.
          </h2>
          <p className="mt-4 text-[15px] leading-relaxed text-rail-dim">Users, orders, payouts and system health in one place.</p>
        </div>

        <ul className="grid gap-4 border-t border-white/10 pt-6 text-sm text-rail-dim xl:grid-cols-3">
          <Fact icon={<Mail className="size-4" />} title="No passwords">A one-time code goes to your staff email.</Fact>
          <Fact icon={<Clock className="size-4" />} title="12-hour sessions">You sign in again after that.</Fact>
          <Fact icon={<ScrollText className="size-4" />} title="Audited">Every sign-in and change is logged.</Fact>
        </ul>
      </aside>

      {/* Form side. */}
      <section className="flex flex-col px-5 py-8 sm:px-10">
        <div className="flex items-center gap-2.5 lg:hidden">
          <img src="/favicon.svg" alt="" className="size-8" />
          <span className="font-display text-lg font-semibold">Klyro Admin</span>
        </div>

        <div className="flex flex-1 items-center justify-center py-12">
          <form
            className="w-full max-w-sm"
            onSubmit={(e) => {
              e.preventDefault()
              if (sent) void verify()
              else void send()
            }}
          >
            <Steps step={sent ? 2 : 1} />

            {!sent ? (
              <>
                <h1 className="mt-6 font-display text-3xl font-semibold tracking-tight">Sign in</h1>
                <p className="mt-2 text-sm leading-relaxed text-dim">Enter your staff email and we'll send you a 6-digit code.</p>

                <label className="mt-8 block">
                  <span className="mb-2 block text-sm font-medium">Work email</span>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-faint" />
                    <input
                      type="email"
                      autoComplete="email"
                      autoFocus
                      value={email}
                      onChange={(e) => (setEmail(e.target.value), setError(null))}
                      placeholder="you@klyro.app"
                      aria-invalid={!!error}
                      className="h-12 w-full rounded-xl border border-line-strong bg-panel pr-3 pl-10 text-[15px] text-fg placeholder:text-faint focus:border-acid-ink focus:ring-4 focus:ring-acid/15 focus:outline-none"
                    />
                  </div>
                </label>

                <Button variant="primary" type="submit" className="mt-4 !h-12 w-full text-[15px]" busy={busy}>
                  Send code {!busy && <ArrowRight className="size-4" />}
                </Button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="mt-6 inline-flex items-center gap-1.5 text-sm text-dim hover:text-fg"
                  onClick={() => (setSent(false), setCode(''), setError(null))}
                >
                  <ArrowLeft className="size-4" /> Use another email
                </button>
                <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight">Check your email</h1>
                <p className="mt-2 text-sm leading-relaxed text-dim">
                  If <span className="font-medium break-all text-fg">{email.trim()}</span> is a staff email, a code is on its way. It works for 10 minutes.
                </p>

                <CodeInput key={round} value={code} onChange={(v) => (setCode(v), setError(null), setNote(null))} invalid={!!error} />

                <Button variant="primary" type="submit" className="mt-4 !h-12 w-full text-[15px]" busy={busy} disabled={code.length !== 6}>
                  {!busy && <ShieldCheck className="size-4" />} Sign in
                </Button>
                <p className="mt-4 text-center text-sm text-dim">
                  No email?{' '}
                  <button type="button" className="font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg disabled:cursor-not-allowed disabled:text-dim disabled:no-underline" onClick={send} disabled={busy || wait > 0}>
                    {wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}
                  </button>
                </p>
              </>
            )}

            {note && !error && (
              <p role="status" className="mt-4 rounded-xl border border-mint/25 bg-mint/10 px-3.5 py-2.5 text-sm text-mint">
                {note}
              </p>
            )}
            {error && (
              <p role="alert" className="mt-4 rounded-xl border border-bad/20 bg-bad/10 px-3.5 py-2.5 text-sm text-bad">
                {error}
              </p>
            )}
          </form>
        </div>

        <p className="text-center text-xs text-faint">Only Klyro staff emails can sign in. Every sign-in is recorded.</p>
      </section>
    </main>
  )
}

function Fact({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li>
      <div className="flex items-center gap-2 font-medium text-rail-fg">
        <span className="text-acid">{icon}</span>
        {title}
      </div>
      <p className="mt-1 leading-snug">{children}</p>
    </li>
  )
}

function Steps({ step }: { step: 1 | 2 }) {
  return (
    <div className="flex items-center gap-3 text-xs font-medium text-dim">
      <span>Step {step} of 2</span>
      <div className="flex gap-1.5">
        {[1, 2].map((n) => (
          <span key={n} className={cx('h-1 w-8 rounded-full transition-colors', n <= step ? 'bg-acid' : 'bg-line-strong')} />
        ))}
      </div>
    </div>
  )
}

/** Six boxes drawn over one real input, so paste and one-time-code autofill keep working. */
function CodeInput({ value, onChange, invalid, disabled }: { value: string; onChange: (v: string) => void; invalid: boolean; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(true)
  return (
    <label className="mt-8 block">
      <span className="mb-2 block text-sm font-medium">6-digit code</span>
      <div className="relative" onClick={() => ref.current?.focus()}>
        <input
          ref={ref}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          disabled={disabled}
          value={value}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
          aria-invalid={invalid}
          className="absolute inset-0 z-10 w-full cursor-text opacity-0"
        />
        <div aria-hidden className="grid grid-cols-6 gap-2">
          {Array.from({ length: 6 }, (_, i) => {
            const active = focused && (i === value.length || (i === 5 && value.length === 6))
            return (
              <div
                key={i}
                className={cx(
                  'grid h-14 place-items-center rounded-xl border bg-panel font-mono text-2xl font-medium transition-[border-color,box-shadow]',
                  invalid ? 'border-bad/50' : active ? 'border-acid-ink ring-4 ring-acid/15' : value[i] ? 'border-line-strong' : 'border-line',
                )}
              >
                {value[i] ?? (active ? <span className="h-6 w-px animate-pulse bg-fg" /> : '')}
              </div>
            )
          })}
        </div>
      </div>
    </label>
  )
}
