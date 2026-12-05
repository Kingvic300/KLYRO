import { useState } from 'react'
import { Mail } from 'lucide-react'
import { api, setSession } from '../lib/api'
import { Button, Input } from '../components/ui'

/** Sign in: your staff email, then the 6-digit code sent to it. */
export default function Login() {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim())

  const send = async () => {
    if (!emailOk) return setError('Enter your work email.')
    setBusy(true)
    setError(null)
    try {
      await api.login(email.trim())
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
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center px-5 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="size-8" />
          <span className="font-display text-xl font-semibold">Klyro Admin</span>
        </div>
        <form
          className="card space-y-4 p-6"
          onSubmit={(e) => {
            e.preventDefault()
            if (sent) void verify()
            else void send()
          }}
        >
          {!sent ? (
            <>
              <div>
                <h1 className="font-display text-2xl font-semibold">Sign in</h1>
                <p className="mt-1 text-sm text-dim">We'll email you a code. Only Klyro staff emails get one.</p>
              </div>
              <Input label="Work email" type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@klyro.app" />
              <Button variant="primary" type="submit" className="w-full" busy={busy}>
                <Mail className="size-4" /> Email me a code
              </Button>
            </>
          ) : (
            <>
              <div>
                <h1 className="font-display text-2xl font-semibold">Check your email</h1>
                <p className="mt-1 text-sm text-dim">
                  If <span className="font-medium text-fg">{email.trim()}</span> is a staff email, a 6-digit code is on its way. It works for 10 minutes.
                </p>
              </div>
              <Input label="Code" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="123456" className="[&_input]:text-center [&_input]:font-mono [&_input]:text-lg [&_input]:tracking-[0.4em]" />
              <Button variant="primary" type="submit" className="w-full" busy={busy}>
                Sign in
              </Button>
              <div className="flex justify-between text-sm">
                <button type="button" className="text-dim hover:text-fg" onClick={() => (setSent(false), setCode(''), setError(null))}>
                  Use another email
                </button>
                <button type="button" className="text-dim hover:text-fg" onClick={send} disabled={busy}>
                  Send a new code
                </button>
              </div>
            </>
          )}
          {error && <p className="rounded-xl bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p>}
        </form>
      </div>
    </main>
  )
}
