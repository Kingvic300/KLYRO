/**
 * Lost the passkey: take the whole Klyro wallet (every network) over to a new sign-in device on this device.
 * The guardians the owner chose approve it from their own Klyro wallets; after the wait the owner
 * set (which the old device can cancel), this device finishes it and signs in.
 */
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, Clock, Fingerprint, Share2, Users } from 'lucide-react'
import { Logo } from '../components/Logo'
import { toast } from '../components/Toast'
import { Button, CopyText, Field, Panel } from '../components/ui'
import { createPasskey, explainPasskeyError, type PasskeyRecord } from '../lib/passkey'
import { connectStellar, isStellarAddress, usernames, walletRecovery, type WalletRecovery } from '../lib/stellar'
import { setState } from '../lib/store'

const KEY = 'klyro.recovering'
interface Saved {
  wallet: string
  rec: PasskeyRecord
}
const saved = (): Saved | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null
  } catch {
    return null
  }
}

export default function RecoverWallet() {
  const [s, setS] = useState<Saved | null>(saved)
  return (
    <div className="min-h-dvh space-y-6 px-5 py-8 sm:px-8 2xl:px-16">
      <div className="flex items-center justify-between">
        <Logo />
        <Link to="/app" className="flex items-center gap-1 text-sm text-dim hover:text-fg">
          <ArrowLeft className="size-4" /> Back
        </Link>
      </div>
      <div>
        <h1 className="font-display text-3xl font-semibold">Recover your wallet</h1>
        <p className="mt-2 text-sm text-dim">Lost the device with your fingerprint or face? Your guardians can move your whole Klyro wallet to a new sign-in device on this device.</p>
      </div>
      {s ? <Progress s={s} onReset={() => (localStorage.removeItem(KEY), setS(null))} /> : <Start onStarted={setS} />}
    </div>
  )
}

function Start({ onStarted }: { onStarted: (s: Saved) => void }) {
  const [who, setWho] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try {
      const t = who.trim()
      const wallet = isStellarAddress(t) ? t : (await usernames.resolve(t)).address
      const rec = await createPasskey('Recovered device')
      await walletRecovery.start(wallet, rec.publicKey, rec.credentialId)
      const s = { wallet, rec }
      localStorage.setItem(KEY, JSON.stringify(s))
      onStarted(s)
    } catch (e) {
      const x = explainPasskeyError(e)
      toast.error('Could not start', e instanceof Error && !x.body ? e.message : (x.body ?? x.title))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel>
      <div className="space-y-4 p-5">
        <Field label="Your wallet" placeholder="@username or wallet address" value={who} onChange={(e) => setWho(e.target.value)} />
        <p className="text-xs text-dim">This device sets up a new sign-in. Nothing changes until your guardians approve and the waiting time you chose passes. Your old device can cancel it at any time.</p>
        <Button variant="primary" className="h-11 w-full" disabled={!who.trim() || busy} onClick={go}>
          <Fingerprint className="size-4" /> {busy ? 'Starting…' : 'Set up this device and start'}
        </Button>
      </div>
    </Panel>
  )
}

function Progress({ s, onReset }: { s: Saved; onReset: () => void }) {
  const nav = useNavigate()
  const [r, setR] = useState<WalletRecovery | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    const load = () => walletRecovery.get(s.wallet).then((x) => live && setR(x), () => {})
    load()
    const t = setInterval(load, 10_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [s.wallet])
  const link = `${location.origin}/app/guardian?ward=${s.wallet}&key=${encodeURIComponent(s.rec.publicKey)}`
  const st = r?.networks.stellar
  const forMe = st?.newKey === s.rec.publicKey
  const approvals = forMe ? st!.approvals.length : 0
  const ready = forMe && !!st?.executableAt && st.executableAt * 1000 <= Date.now()
  const finish = async () => {
    setBusy(true)
    try {
      await walletRecovery.execute(s.wallet)
      setState((x) => ({ ...x, stellarPasskey: s.rec }))
      await connectStellar(s.rec)
      localStorage.removeItem(KEY)
      toast.success('Your wallet is back', 'This device is now the one that signs for it.')
      nav('/app', { replace: true })
    } catch (e) {
      toast.error('Not finished', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const share = () =>
    navigator.share
      ? navigator.share({ title: 'Help me recover my Klyro wallet', text: 'Please approve my wallet recovery in Klyro.', url: link }).catch(() => {})
      : navigator.clipboard.writeText(link).then(() => toast.success('Link copied'))
  return (
    <div className="space-y-4">
      <Panel label="1. Ask your guardians" aside={<Users className="size-3.5 text-dim" />}>
        <div className="space-y-3 p-5">
          <p className="text-sm text-dim">Send this link to your guardians. Each one opens it in their Klyro app and approves with their fingerprint or face.</p>
          <CopyText value={link} display={link.length > 60 ? `${link.slice(0, 56)}…` : link} />
          <Button onClick={share}>
            <Share2 className="size-4" /> Share the link
          </Button>
        </div>
      </Panel>
      <Panel label="2. Wait" aside={<Clock className="size-3.5 text-dim" />}>
        <div className="space-y-2 p-5 text-sm">
          {!st ? (
            <p className="text-dim">Checking…</p>
          ) : !st.threshold ? (
            <p className="text-warn">This wallet has no guardians, so it can't be recovered this way.</p>
          ) : (
            <>
              <p>
                {approvals} of {st.threshold} guardians approved.
              </p>
              <p className="text-dim">{forMe && st.executableAt ? (ready ? 'The wait is over.' : `You can finish after ${new Date(st.executableAt * 1000).toLocaleString()}.`) : 'The wait starts once enough guardians approve.'}</p>
            </>
          )}
        </div>
      </Panel>
      <Button variant="primary" className="h-11 w-full" disabled={!ready || busy} onClick={finish}>
        {busy ? 'Finishing…' : 'Finish and open my wallet'}
      </Button>
      <button onClick={onReset} className="w-full text-center text-xs text-dim underline underline-offset-2">
        Start over with another wallet
      </button>
    </div>
  )
}
