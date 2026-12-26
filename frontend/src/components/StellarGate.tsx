/** Shows its children once this wallet has a Klyro account on Stellar; offers to create one otherwise. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { KeyRound, Smartphone, Lightbulb } from 'lucide-react'
import { explainPasskeyError, isPhone } from '../lib/passkey'
import { LIVE_POLL, liveOn, onLive } from '../lib/live'
import { useStore } from '../lib/store'
import { adoptStellarSession, connectStellar, ensureSignedIn, onSignedIn, signInWithAnyPasskey, signedInHere, stellar, stellarConfig, StellarError, type AccountState, type StellarConfig } from '../lib/stellar'
import { Button, Panel, SkeletonPanel } from './ui'
import { PhoneHandoff } from './PhoneHandoff'
import { toast } from './Toast'
import { Spin } from './Spin'

export function useStellarConfig() {
  const [c, setC] = useState<StellarConfig | null>(null)
  useEffect(() => {
    stellarConfig().then(setC)
  }, [])
  return c
}

/**
 * One shared copy of the account state for every screen that shows it, so the balance on Home, the
 * sidebar and Pay never disagree. Read again when the server says it changed (lib/live.ts) and as soon as the
 * tab comes back. Polled too while visible: every POLL ms without that connection, every LIVE_POLL with it.
 */
const POLL = 10_000
const live: { address: string | null; state: AccountState | null; json: string; error: string; inflight: Promise<void> | null; loaded: boolean } = { address: null, state: null, json: '', error: '', inflight: null, loaded: false }
const subs = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
let unlive: (() => void) | null = null
let readAt = 0
const emit = () => subs.forEach((f) => f())

/** The last state seen on this device, shown at once on the next visit while a fresh one loads. */
const SAVED = (a: string) => `klyro.state.${a}`
function saved(address: string): { state: AccountState | null; json: string } {
  try {
    const json = localStorage.getItem(SAVED(address)) ?? ''
    return json ? { state: JSON.parse(json) as AccountState, json } : { state: null, json: '' }
  } catch {
    return { state: null, json: '' }
  }
}

/** Switches to `address`, starting from its saved copy. Safe to call during render. */
function adopt(address: string) {
  if (live.address !== address) Object.assign(live, { address, ...saved(address), error: '', inflight: null, loaded: false })
}

function fetchState(address: string): Promise<void> {
  adopt(address)
  if (live.inflight) return live.inflight
  readAt = Date.now()
  const p = stellar.state(address).then(
    (s) => {
      if (live.address !== address) return
      const json = JSON.stringify(s)
      // Same data: keep the old object so nothing re-renders.
      if (json !== live.json) {
        Object.assign(live, { state: s, json })
        try {
          localStorage.setItem(SAVED(address), json)
        } catch {
          /* storage full or blocked: fine, just no instant start */
        }
      }
      live.error = ''
      live.loaded = true
    },
    (e: Error) => {
      if (live.address === address) live.error = e.message
    },
  )
  live.inflight = p.finally(() => {
    if (live.inflight === q) live.inflight = null
    emit()
  })
  const q = live.inflight
  return q
}

function poll() {
  if (!document.hidden && live.address) fetchState(live.address)
}
const onTimer = () => (!liveOn() || Date.now() - readAt >= LIVE_POLL) && poll()
const onVisible = () => !document.hidden && poll()
/** A read already under way may be older than the change: read once more after it. */
const onChange = (chain: string | null) => {
  if (chain !== null && chain !== 'stellar') return
  if (live.inflight) void live.inflight.then(poll)
  else poll()
}

function subscribe(f: () => void) {
  subs.add(f)
  if (subs.size === 1) {
    timer = setInterval(onTimer, POLL)
    unlive = onLive(onChange)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
  }
  return () => {
    subs.delete(f)
    if (subs.size === 0) {
      if (timer) clearInterval(timer)
      timer = null
      unlive?.()
      unlive = null
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }
}

/** Live account state from the contract; `reload` after an action (every screen gets the result). */
export function useStellarState() {
  const address = useStore((s) => s.stellar?.address)
  const [, rerender] = useState(0)
  if (address) adopt(address)
  useEffect(() => subscribe(() => rerender((n) => n + 1)), [])
  const reload = useCallback(() => {
    if (!address) return
    // A fetch already under way may predate the action that asked for this: queue a fresh one.
    const pending = live.address === address ? live.inflight : null
    if (pending) pending.then(() => fetchState(address))
    else fetchState(address)
  }, [address])
  useEffect(() => {
    // Once per session; the saved copy (adopted above) shows until then. The poll keeps it fresh.
    if (address && !live.loaded && !live.inflight) fetchState(address)
  }, [address])
  const mine = !!address && live.address === address
  return { address, state: mine ? live.state : null, error: mine ? live.error : '', reload }
}

/**
 * What each private read last returned, for this tab only (never stored): a screen opened again shows it at once
 * and refreshes behind it (stale-while-revalidate). Keyed by wallet, the read itself and its inputs.
 */
const lastRead = new Map<string, unknown>()
const MAX_READS = 200

/** Data from a private route: signs in with the passkey once per tab, on demand. */
export function usePrivate<T>(load: (address: string) => Promise<T>, deps: unknown[] = []) {
  const address = useStore((s) => s.stellar?.address)
  let key = ''
  try {
    key = `${address}|${load.toString()}|${JSON.stringify(deps)}`
  } catch {
    /* inputs that can't be written down: no cache */
  }
  const [data, setData] = useState<T | null>(() => (key && lastRead.has(key) ? (lastRead.get(key) as T) : null))
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const [error, setError] = useState('')
  const run = useCallback(async () => {
    if (!address) return
    try {
      const got = await load(address)
      if (key) {
        lastRead.delete(key)
        lastRead.set(key, got)
        if (lastRead.size > MAX_READS) lastRead.delete(lastRead.keys().next().value!)
      }
      setData(got)
      setNeedsSignIn(false)
    } catch (e) {
      if (e instanceof StellarError && e.status === 401) setNeedsSignIn(true)
      else setError((e as Error).message)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, ...deps])
  useEffect(() => {
    run()
  }, [run])
  // Confirming on one card signs in the whole device: every card waiting on it loads too.
  useEffect(() => onSignedIn(() => void run()), [run])
  const signIn = async () => {
    try {
      const was = signedInHere()
      await ensureSignedIn()
      if (was) await run() // already signed in (another card got there first): nothing announced it
    } catch (e) {
      toast.error('Sign-in failed', e instanceof StellarError ? e.message : explainPasskeyError(e).title)
    }
  }
  return { data, needsSignIn, signIn, error, reload: run }
}

export function SignInPrompt({ onSignIn, what }: { onSignIn: () => void; what: string }) {
  return (
    <div className="flex flex-col items-start gap-3 p-5">
      <p className="text-sm text-dim">Confirm it's you to see {what}. One fingerprint or face check: after that, unlocking the app is enough.</p>
      <Button variant="primary" onClick={onSignIn}>
        Confirm with fingerprint or face
      </Button>
    </div>
  )
}

export function StellarGate({ children }: { children: ReactNode }) {
  const cfg = useStellarConfig()
  const rec = useStore((s) => s.account?.passkey)
  const linked = useStore((s) => s.stellar?.address)
  const [failed, setFailed] = useState<string | null>(null)
  const [round, setRound] = useState(0)

  // Signed in to Klyro with a passkey: the wallet is set up by itself (found, or created with
  // Klyro paying the fees). There is no separate step for the person to take.
  useEffect(() => {
    if (!cfg?.enabled || linked || !rec || rec.kind === 'browser') return
    let live = true
    setFailed(null)
    connectStellar(rec).catch((e: Error) => live && setFailed(e.message))
    return () => {
      live = false
    }
  }, [cfg?.enabled, linked, rec, round])

  if (!cfg) return <SkeletonPanel rows={2} />
  if (!cfg.enabled)
    return (
      <Panel label="Your wallet is not available">
        <p className="p-5 text-sm text-dim">Klyro can't reach its server right now. Try again in a moment.</p>
      </Panel>
    )
  if (linked) return <>{children}</>
  // A PIN browser key can't control the wallet: send them to a phone, where the passkey is.
  if (rec?.kind === 'browser') return <ContinueOnPhone />
  if (failed)
    return (
      <Panel label="Your Klyro wallet">
        <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-xl text-sm text-dim">We couldn't finish setting up your wallet: {failed}</p>
          <Button variant="primary" onClick={() => setRound((x) => x + 1)}>
            Try again
          </Button>
        </div>
      </Panel>
    )
  return (
    <div role="status" aria-label="Setting up your wallet" className="space-y-3">
      <SkeletonPanel rows={3} />
      <p className="flex items-center gap-2 text-sm text-dim">
        <Lightbulb className="size-4 text-acid-ink" /> Setting up your Klyro wallet. Klyro covers the setup cost.
      </p>
    </div>
  )
}

function ContinueOnPhone() {
  const [busy, setBusy] = useState(false)
  // Computers hand off to the phone; the passkey prompt is opt-in.
  const [computer, setComputer] = useState(false)
  // Macs with Touch ID, Windows Hello and the like: the wallet's passkey may be synced here (iCloud
  // Keychain, Google Password Manager), and the browser's prompt can also use the phone by QR code.
  const usePasskey = async () => {
    setBusy(true)
    try {
      adoptStellarSession(await signInWithAnyPasskey())
      toast.success('Signed in with your fingerprint or face')
    } catch (e) {
      if (e instanceof StellarError && e.status === 401) toast.info('No Klyro wallet uses that fingerprint or face sign-in', 'Use the fingerprint or face you made your wallet with, or sign in on your phone below.')
      else toast.error('Not signed in', explainPasskeyError(e).title)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label="Sign in with your fingerprint or face" aside={<Smartphone className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <p className="font-medium">Your Klyro wallet needs fingerprint or face sign-in (Face ID, Touch ID or a fingerprint), or a security key.</p>
        {(isPhone() || computer) && (
          <Button variant="primary" className="w-full" disabled={busy} onClick={usePasskey}>
            {busy ? <Spin className="size-4" /> : <KeyRound className="size-4" />} Use my fingerprint or face
          </Button>
        )}
        {!isPhone() && !computer && (
          <button type="button" onClick={() => setComputer(true)} className="text-sm font-medium text-dim underline underline-offset-4 hover:text-fg">
            Use this computer's fingerprint or face instead
          </button>
        )}
        <PhoneHandoff intro="This browser signed you in with a PIN, which can't hold money safely. Sign in on your phone instead: the fingerprint or face sign-in stays on your phone, nobody can copy it, and this browser signs in by itself." />
      </div>
    </Panel>
  )
}
