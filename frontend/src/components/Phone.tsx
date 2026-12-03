import { useEffect, useState } from 'react'
import { Loader2, Phone } from 'lucide-react'
import { ensureSignedIn, phones, prettyPhone, StellarError } from '../lib/stellar'
import { useStore } from '../lib/store'
import { toast } from './Toast'
import { Button, Field } from './ui'

/** Link a phone number (by SMS code) so people can pay this wallet by number. */
export function PhoneEditor() {
  const address = useStore((s) => s.stellar?.address)
  const [mine, setMine] = useState<{ phone: string | null; enabled: boolean } | null | 'signin'>(null)
  const [step, setStep] = useState<'idle' | 'number' | 'code'>('idle')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [busy, setBusy] = useState(false)

  const load = () => {
    if (!address) return
    phones.mine(address).then(setMine, (e) => setMine(e instanceof StellarError && e.status === 401 ? 'signin' : null))
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [address])
  if (!address) return null
  if (mine && mine !== 'signin' && !mine.enabled && !mine.phone) return null

  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    try {
      await ensureSignedIn()
      await f()
    } catch (e) {
      toast.error('Phone number', e instanceof StellarError ? e.message : (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const send = () =>
    run(async () => {
      const r = await phones.start(address, phone)
      setSentTo(r.sentTo)
      setCode('')
      setStep('code')
    })
  const verify = () =>
    run(async () => {
      const r = await phones.verify(address, phone, code)
      setMine({ phone: r.phone, enabled: true })
      setStep('idle')
      toast.success('Number linked', 'People who have your number can now pay you in Klyro.')
    })
  const remove = () =>
    run(async () => {
      await phones.remove(address)
      setMine({ phone: null, enabled: true })
    })

  const linked = mine && mine !== 'signin' ? mine.phone : null
  return (
    <div className="px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-raise text-dim">
          <Phone className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">Phone number</span>
          <span className="block text-sm text-dim">{mine === null ? 'Loading…' : linked ? `${prettyPhone(linked)} · people can pay you by this number` : 'Let people pay you with just your phone number'}</span>
        </span>
        {step === 'idle' && mine !== null && (
          <span className="flex gap-2">
            {linked && (
              <Button variant="quiet" disabled={busy} onClick={remove}>
                Remove
              </Button>
            )}
            <Button variant={linked ? 'quiet' : 'primary'} onClick={() => (mine === 'signin' ? run(async () => load()) : setStep('number'))}>
              {mine === 'signin' ? 'Confirm it’s you' : linked ? 'Change' : 'Add number'}
            </Button>
          </span>
        )}
      </div>
      {step === 'number' && (
        <form
          className="mt-3 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <Field className="flex-1" label="Your Nigerian mobile number" type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" autoFocus value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Button type="submit" variant="primary" disabled={busy || phone.replace(/\D/g, '').length < 10}>
            {busy && <Loader2 className="size-4 animate-spin" />} Text me a code
          </Button>
          <Button type="button" variant="quiet" onClick={() => setStep('idle')}>
            Cancel
          </Button>
        </form>
      )}
      {step === 'code' && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            verify()
          }}
        >
          <p className="text-sm text-dim">We texted a 6-digit code to {sentTo}. It expires in 10 minutes.</p>
          <div className="flex items-end gap-2">
            <Field className="flex-1" label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            <Button type="submit" variant="primary" disabled={busy || code.length !== 6}>
              {busy && <Loader2 className="size-4 animate-spin" />} Link number
            </Button>
          </div>
          <button type="button" disabled={busy} onClick={send} className="text-xs text-dim underline underline-offset-2">
            Send a new code
          </button>
        </form>
      )}
    </div>
  )
}
