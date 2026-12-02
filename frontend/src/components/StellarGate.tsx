/** Shows its children once this wallet has a Klyro account on Stellar; offers to create one otherwise. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Loader2, Smartphone, Sparkles } from 'lucide-react'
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
  const [busy, setBusy] = useState(false)

  if (!cfg) return <SkeletonPanel rows={2} />
  if (!cfg.enabled)
    return (
      <Panel label="Stellar is not available">
        <p className="p-5 text-sm text-dim">This deployment's Klyro server has Stellar turned off, or the app has no server configured.</p>
      </Panel>
    )
  if (linked) return <>{children}</>
  // A PIN browser key can't control a Stellar account: send them to a phone, where the passkey is.
  if (rec?.kind === 'browser') return <ContinueOnPhone />
  return (
    <Panel label="Your Stellar account">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="max-w-xl">
          <p className="flex items-center gap-2 font-medium">
            <Sparkles className="size-4 text-acid-ink" /> One tap, no seed phrase, no XLM needed
          </p>
          <p className="mt-1 text-sm text-dim">
            Klyro deploys a smart account on Stellar {cfg.network} controlled by the passkey you already use, and pays the fees. It enforces your limits, allowlist and emergency lock on-chain.
          </p>
        </div>
        <Button
          variant="primary"
          disabled={busy || !rec}
          onClick={async () => {
            if (!rec) return
            setBusy(true)
            try {
              await connectStellar(rec)
              toast.success('Stellar account ready')
            } catch (e) {
              toast.error('Could not set up Stellar', (e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : null} Create Stellar account
        </Button>
      </div>
    </Panel>
  )
}

function ContinueOnPhone() {
  return (
    <Panel label="Continue on your phone" aside={<Smartphone className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <p className="font-medium">Your Stellar account needs a passkey: Face ID, fingerprint or a security key.</p>
        <PhoneHandoff intro="This browser signed you in with a PIN, which can't control a Stellar account. Open Klyro on your phone instead: the passkey stays on your phone, and nobody can copy it." />
      </div>
    </Panel>
  )
}
