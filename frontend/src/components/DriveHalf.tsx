/** The person's half of the recovery code in their Google Drive: saving it while a code is made, adding or removing it later, and getting it back. */
import { useEffect, useRef, useState } from 'react'
import { HardDrive } from 'lucide-react'
import { findInDrive, googleClient, googleSignIn, inDrive, keepOnly, rememberDrive, saveToDrive } from '../lib/drive'
import { MIN_PASSWORD, packHalf, unpackHalf, type SavedHalf } from '../lib/driveHalf'
import { explainPasskeyError } from '../lib/passkey'
import { halfOf, secretFrom, type SavedCode } from '../lib/recoveryCode'
import { evmOwnerOf } from '../lib/recoveryKey'
import { Busy } from './Spin'
import { toast } from './Toast'
import { Button, Field } from './ui'

const why = (e: unknown) => {
  const x = explainPasskeyError(e)
  return e instanceof Error && !x.body ? e.message : (x.body ?? x.title)
}

/** Google's id for Klyro, once known. Null where saving to Drive is not switched on. */
export function useGoogle() {
  const [client, setClient] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void googleClient().then((c) => live && setClient(c))
    return () => {
      live = false
    }
  }, [])
  return client
}

/** Signing in to Google and doing one thing there. `cancel` stops waiting for the Google window. */
function useDrive(client: string) {
  const [busy, setBusy] = useState(false)
  const stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [])
  const run = async (f: (token: string) => Promise<void>, failed: string) => {
    const mine = (stop.current = new AbortController())
    // First, while the tap still counts: a window opened later is blocked.
    const signIn = googleSignIn(client, mine.signal)
    setBusy(true)
    try {
      await f(await signIn)
    } catch (e) {
      if (!mine.signal.aborted) toast.error(failed, why(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, run, cancel: () => stop.current?.abort() }
}

/** Saves `half` to Drive, with a password if the person wants one. `onSaved` gets what removes older copies once the code itself is saved. */
export function SaveToDrive({ client, wallet, half, onSaved }: { client: string; wallet: string; half: string; onSaved: (tidy: () => Promise<void>) => void }) {
  const { busy, run, cancel } = useDrive(client)
  const [lock, setLock] = useState(false)
  const [password, setPassword] = useState('')
  const short = lock && password.length < MIN_PASSWORD
  return (
    <div className="space-y-3 rounded-xl border border-line p-4">
      <label className="flex items-start gap-3">
        <input type="checkbox" className="mt-1 size-4 accent-acid" checked={lock} disabled={busy} onChange={(e) => (setLock(e.target.checked), setPassword(''))} />
        <span>
          <span className="block font-medium">Add a password</span>
          <span className="block text-xs text-dim">Protects your half if someone gets into your Google account. If you forget it, this backup cannot be opened.</span>
        </span>
      </label>
      {lock && <Field label="Backup password" type="password" autoComplete="new-password" value={password} disabled={busy} onChange={(e) => setPassword(e.target.value)} hint={`At least ${MIN_PASSWORD} characters. Write it down somewhere safe.`} />}
      <Button variant="primary" className="w-full" disabled={busy || short} onClick={() => run(async (token) => {
        const id = await saveToDrive(token, await packHalf(wallet, half, lock ? password : undefined))
        onSaved(() => keepOnly(token, wallet, id))
      }, 'Not saved to Google Drive')}>
        <HardDrive className="size-4" /> {busy ? <Busy>Waiting for Google…</Busy> : 'Save my half to Google Drive'}
      </Button>
      {busy && <Button variant="quiet" className="w-full" onClick={cancel}>Stop waiting</Button>}
      <p className="text-xs text-dim">It goes straight from this device to a hidden folder in your Drive. Klyro never sees it, and Google cannot open your money with it.</p>
    </div>
  )
}

/** In Security: whether this device put the half in Drive, with a way to add or remove it. */
export function DriveRow({ client, wallet, code }: { client: string; wallet: string; code: SavedCode | null }) {
  const { busy, run, cancel } = useDrive(client)
  const [saved, setSaved] = useState(() => inDrive(wallet))
  const [step, setStep] = useState<'' | 'type' | 'save' | 'remove'>('')
  const [typed, setTyped] = useState('')
  const [checking, setChecking] = useState(false)
  const current = !!code && saved === code.evmOwner
  if (!saved && !code?.halves) return null
  const close = () => (setStep(''), setTyped(''))
  const check = async () => {
    setChecking(true)
    try {
      halfOf(typed)
      const secret = await secretFrom(typed)
      const owner = evmOwnerOf(secret)
      secret.fill(0)
      if (owner !== code!.evmOwner) throw new Error('This half is from an older code. Type the half of your current one.')
      setStep('save')
    } catch (e) {
      toast.error('Not your current half', why(e))
    } finally {
      setChecking(false)
    }
  }
  return (
    <div className="space-y-3 rounded-xl border border-line p-4 text-sm">
      <p className="flex items-center gap-2 font-medium"><HardDrive className="size-4 shrink-0 text-dim" aria-hidden /> Google Drive</p>
      {step === 'type' ? (
        <>
          <Field label="Your half" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} hint="From where you wrote it down. Lost it? Make a new code instead." />
          <Button variant="primary" className="w-full" disabled={!typed.trim() || checking} onClick={check}>{checking ? <Busy>Checking…</Busy> : 'Check it'}</Button>
          <Button className="w-full" disabled={checking} onClick={close}>Cancel</Button>
        </>
      ) : step === 'save' ? (
        <>
          <SaveToDrive client={client} wallet={wallet} half={typed} onSaved={(tidy) => {
            rememberDrive(wallet, code!.evmOwner)
            setSaved(code!.evmOwner)
            close()
            toast.success('Your half is in your Google Drive')
            void tidy().catch(() => {})
          }} />
          <Button className="w-full" onClick={close}>Cancel</Button>
        </>
      ) : step === 'remove' ? (
        <>
          <p>Remove your half from Google Drive? You will then need the copy you wrote down if you lose your phone.</p>
          <Button variant="danger" className="w-full" disabled={busy} onClick={() => run(async (token) => {
            await keepOnly(token, wallet, null)
            rememberDrive(wallet, null)
            setSaved(null)
            close()
            toast.success('Removed from that Google Drive')
          }, 'Not removed')}>{busy ? <Busy>Waiting for Google…</Busy> : 'Remove it'}</Button>
          <Button className="w-full" onClick={() => (cancel(), close())}>Keep it</Button>
        </>
      ) : (
        <>
          <p className="text-dim">{current ? 'This device saved your half there. On a new phone, sign in to the same Google account to get it back.' : saved ? 'The half saved there is from an older code.' : 'Keep your half in your own Google Drive, so losing your phone does not lose it too.'}</p>
          <div className="flex gap-2">
            {!current && code?.halves && <Button className="flex-1" onClick={() => setStep('type')}>Save my half there</Button>}
            {saved && <Button variant="danger" className="flex-1" onClick={() => setStep('remove')}>Remove</Button>}
          </div>
        </>
      )}
    </div>
  )
}

/** On a new phone, with the Klyro account already back: gets the half from Drive, then opens it. */
export function HalfFromDrive({ client, wallet, onHalves }: { client: string; wallet: string; onHalves: (halves: string[]) => Promise<void> }) {
  const { busy, run, cancel } = useDrive(client)
  const [found, setFound] = useState<SavedHalf[] | null>(null)
  const [password, setPassword] = useState('')
  const [opening, setOpening] = useState(false)
  const locked = !!found?.some((f) => f.locked)
  const open = async () => {
    setOpening(true)
    try {
      // Usually one. A second is from a code that was being replaced, perhaps with another password.
      const tried = await Promise.allSettled(found!.map((f) => unpackHalf(f, password)))
      const halves = tried.flatMap((t) => (t.status === 'fulfilled' ? [t.value] : []))
      if (!halves.length) throw (tried[0] as PromiseRejectedResult).reason
      await onHalves(halves)
    } catch (e) {
      toast.error('Could not open it', why(e))
    } finally {
      setOpening(false)
    }
  }
  if (found)
    return (
      <div className="space-y-4">
        <p className="text-sm">Found your half, saved on {new Date(found[0]!.createdAt).toLocaleDateString()}.</p>
        {locked && <Field label="Backup password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} hint="The one you chose when you saved it to Google Drive." />}
        <Button variant="primary" className="h-11 w-full" disabled={opening || (locked && !password)} onClick={open}>{opening ? <Busy>Opening…</Busy> : 'Open my money'}</Button>
        <Button className="w-full" disabled={opening} onClick={() => (setFound(null), setPassword(''))}>Use another Google account</Button>
      </div>
    )
  return (
    <div className="space-y-3">
      <Button variant="primary" className="h-11 w-full" disabled={busy} onClick={() => run(async (token) => {
        const files = await findInDrive(token, wallet)
        if (!files.length) throw new Error('No half for this Klyro account in that Google Drive. Try another Google account, or type your half.')
        setFound(files)
      }, 'Nothing found')}>
        <HardDrive className="size-4" /> {busy ? <Busy>Waiting for Google…</Busy> : 'Get my half from Google Drive'}
      </Button>
      {busy && <Button variant="quiet" className="w-full" onClick={cancel}>Stop waiting</Button>}
    </div>
  )
}
