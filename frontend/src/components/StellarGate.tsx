/** Shows its children once this wallet has a Klyro account on Stellar; offers to create one otherwise. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Smartphone, Sparkles } from 'lucide-react'
import { explainPasskeyError } from '../lib/passkey'
import { useStore } from '../lib/store'
import { connectStellar, ensureSignedIn, stellar, stellarConfig, StellarError, type AccountState, type StellarConfig } from '../lib/stellar'
import { Button, Panel, SkeletonPanel } from './ui'
import { PhoneHandoff } from './PhoneHandoff'
import { toast } from './Toast'

export function useStellarConfig() {
  const [c, setC] = useState<StellarConfig | null>(null)
  useEffect(() => {
    stellarConfig().then(setC)
  }, [])
  return c
}

/** Live account state from the contract; `reload` after an action. */
export function useStellarState() {
  const address = useStore((s) => s.stellar?.address)
  const [state, setState] = useState<AccountState | null>(null)
  const [error, setError] = useState('')
  const reload = useCallback(() => {
    if (!address) return
    stellar.state(address).then(
      (s) => (setState(s), setError('')),
      (e: Error) => setError(e.message),
    )
  }, [address])
  useEffect(reload, [reload])
  return { address, state, error, reload }
}

/** Data from a private route: signs in with the passkey once per tab, on demand. */
export function usePrivate<T>(load: (address: string) => Promise<T>, deps: unknown[] = []) {
  const address = useStore((s) => s.stellar?.address)
  const [data, setData] = useState<T | null>(null)
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const [error, setError] = useState('')
  const run = useCallback(async () => {
    if (!address) return
    try {
      setData(await load(address))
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
  const signIn = async () => {
    try {
      await ensureSignedIn()
      await run()
    } catch (e) {
      toast.error('Sign-in failed', e instanceof StellarError ? e.message : explainPasskeyError(e).title)
    }
  }
  return { data, needsSignIn, signIn, error, reload: run }
}

export function SignInPrompt({ onSignIn, what }: { onSignIn: () => void; what: string }) {
  return (
    <div className="flex flex-col items-start gap-3 p-5">
      <p className="text-sm text-dim">Confirm it's you to see {what}. One passkey check, valid for 12 hours in this tab.</p>
      <Button variant="primary" onClick={onSignIn}>
        Confirm with passkey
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
        <Sparkles className="size-4 text-acid-ink" /> Setting up your Klyro wallet. Klyro pays the fees.
      </p>
    </div>
  )
}

function ContinueOnPhone() {
  return (
    <Panel label="Continue on your phone" aside={<Smartphone className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <p className="font-medium">Your Klyro wallet needs a passkey: Face ID, fingerprint or a security key.</p>
        <PhoneHandoff intro="This browser signed you in with a PIN, which can't hold money safely. Sign in on your phone instead: the passkey stays on your phone, nobody can copy it, and this browser signs in by itself." />
      </div>
    </Panel>
  )
}
