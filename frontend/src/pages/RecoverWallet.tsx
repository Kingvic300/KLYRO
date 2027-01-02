/**
 * Lost the passkey: move the Klyro account on Stellar to a new sign-in device, this one. A code sent to the owner's
 * email approves it, or the guardians they chose do, from their own Klyro wallets; after the wait the owner
 * set (which the old device can cancel), this device finishes it and signs in.
 */
import { Busy } from '../components/Spin'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Clock, Fingerprint, KeyRound, LifeBuoy, Mail, Share2, Users } from 'lucide-react'
import { Logo } from '../components/Logo'
import { toast } from '../components/Toast'
import { Button, CopyText, cx, Field, Panel, Segmented, SkeletonPanel } from '../components/ui'
import { createPasskey, explainPasskeyError, type PasskeyRecord } from '../lib/passkey'
import { emailRecovery, recoveryCode } from '../lib/recoveryCode'
import { connectStellar, isStellarAddress, samePasskey, usernames, walletRecovery, type WalletRecovery } from '../lib/stellar'
import { setState } from '../lib/store'

const KEY = 'klyro.recovering'
interface Saved {
  wallet: string
  rec: PasskeyRecord
  /** Started with an email code: the guardians' link is only extra help. */
  email?: boolean
  /** Asked Klyro to approve this phone: the code to read out to them. */
  help?: string
}
const saved = (): Saved | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null
  } catch {
    return null
  }
}

/** What a recovery link from support carries. It comes after the #, so no server sees it. */
interface Sent {
  wallet: string
  email: string
}
function fromLink(): Sent | null {
  const q = new URLSearchParams(location.hash.slice(1))
  const wallet = q.get('w') ?? ''
  const email = q.get('e') ?? ''
  return isStellarAddress(wallet) && email ? { wallet, email } : null
}

/** Solana and the rest come with the recovery code, which Klyro's half opens only once the account is back. */
const STEPS = [
  ['Prove it’s you', 'With your email, or your guardians.'],
  ['Wait', 'Your old phone is told and can cancel. Then your Klyro account opens here.'],
  ['Open your other networks', 'With your half of the recovery code, from Google Drive or as you wrote it down.'],
] as const

export default function RecoverWallet() {
  const [link] = useState(fromLink)
  // A link for another account starts afresh; the same one goes back to where it was.
  const [s, setS] = useState<Saved | null>(() => {
    const was = saved()
    return link && was && was.wallet !== link.wallet ? null : was
  })
  return (
    <div className="min-h-dvh space-y-6 px-5 py-8 sm:px-8 2xl:px-16">
      <div className="flex items-center justify-between">
        <Logo />
        <Link to="/app" className="flex items-center gap-1 text-sm text-dim hover:text-fg">
          <ArrowLeft className="size-4" /> Back
        </Link>
      </div>
      <div>
        <h1 className="font-display text-3xl font-semibold">I lost my phone</h1>
        <p className="mt-2 text-sm text-dim">Get back what you protected, on this one. On Bitcoin, Solana and Gno.land, you move the money to a new address.</p>
        <ol className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
          {STEPS.map(([title, note], i) => (
            <li key={title} aria-current={i === (s ? 1 : 0) ? 'step' : undefined} className={cx('rounded-xl border px-4 py-3', i === (s ? 1 : 0) ? 'border-acid bg-acid/10' : 'border-line')}>
              <span className="block font-medium">{i + 1}. {title}</span>
              <span className="block text-xs text-dim">{note}</span>
            </li>
          ))}
        </ol>
      </div>
      {s ? <Progress s={s} onReset={() => (localStorage.removeItem(KEY), setS(null))} /> : link ? <EmailStart link={link} onStarted={setS} /> : <Ways onStarted={setS} />}
      <Link to="/recover-code" className="flex items-center gap-3 rounded-2xl border border-line px-5 py-4 text-sm transition-colors hover:border-line-strong">
        <KeyRound className="size-5 shrink-0 text-dim" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">I have a recovery code</span>
          <span className="block text-dim">Whole, or your half. Opens your money on other networks.</span>
        </span>
        <ArrowRight className="size-4 shrink-0" aria-hidden />
      </Link>
    </div>
  )
}

function Ways({ onStarted }: { onStarted: (s: Saved) => void }) {
  const [way, setWay] = useState<'email' | 'guardians' | 'klyro'>('email')
  const [mail, setMail] = useState<boolean | null>(null)
  useEffect(() => {
    emailRecovery.on().then((x) => setMail(x.enabled), () => setMail(false))
  }, [])
  if (mail === null) return <SkeletonPanel rows={2} />
  if (!mail) return <Start onStarted={onStarted} />
  return (
    <div className="space-y-4">
      <Segmented value={way} options={[{ value: 'email', label: 'Email', icon: <Mail className="size-4" /> }, { value: 'guardians', label: 'Guardians', icon: <Users className="size-4" /> }, { value: 'klyro', label: 'No email', icon: <LifeBuoy className="size-4" /> }]} onChange={(v) => setWay(v as typeof way)} />
      {way === 'email' ? <EmailStart onStarted={onStarted} /> : <Start key={way} klyro={way === 'klyro'} onStarted={onStarted} />}
    </div>
  )
}

/** The email the wallet was given for recovery, then the code sent to it. The wait starts once the code is right. */
function EmailStart({ onStarted, link }: { onStarted: (s: Saved) => void; link?: Sent }) {
  const [email, setEmail] = useState(link?.email ?? '')
  const [who, setWho] = useState(link?.wallet ?? '')
  const [code, setCode] = useState('')
  const [asked, setAsked] = useState<{ id: string; rec: PasskeyRecord } | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    try {
      await f()
    } catch (e) {
      const x = explainPasskeyError(e)
      toast.error('Not started', e instanceof Error && !x.body ? e.message : (x.body ?? x.title))
    } finally {
      setBusy(false)
    }
  }
  const send = () =>
    run(async () => {
      const t = who.trim()
      const wallet = !t ? undefined : isStellarAddress(t) ? t : (await usernames.resolve(t)).address
      const rec = asked?.rec ?? (await createPasskey('Recovered device'))
      const { id } = await emailRecovery.start({ email: email.trim(), wallet, publicKey: rec.publicKey, credentialId: rec.credentialId })
      setCode('')
      setAsked({ id, rec })
    })
  const verify = () =>
    run(async () => {
      const { wallet } = await emailRecovery.verify(asked!.id, code)
      const s = { wallet, rec: asked!.rec, email: true }
      localStorage.setItem(KEY, JSON.stringify(s))
      onStarted(s)
      toast.success('Recovery started', 'You can finish it here when the wait is over.')
    })
  return (
    <Panel>
      {!asked ? (
        <div className="space-y-4 p-5">
          {link ? (
            <ol className="list-decimal space-y-1.5 pl-5 text-sm">
              <li>Set up your fingerprint or face on this phone.</li>
              <li>Enter the code we send to <span className="font-medium [overflow-wrap:anywhere]">{link.email}</span>.</li>
              <li>Wait for the time your account asks for, then open it here.</li>
            </ol>
          ) : (
          <>
          <Field label="Your email" type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field label="Klyro ID (only if you have several wallets)" placeholder="victor@klyro" value={who} onChange={(e) => setWho(e.target.value)} autoCapitalize="none" />
          <p className="text-xs text-dim">This works if you added Klyro as a guardian, with this email, before you lost your device.</p>
          </>
          )}
          <Button variant="primary" className="h-11 w-full" disabled={busy || !/^\S+@\S+\.\S+$/.test(email.trim())} onClick={send}>
            <Fingerprint className="size-4" /> {busy ? <Busy>Starting…</Busy> : 'Set up this device and send the code'}
          </Button>
        </div>
      ) : (
        <div className="space-y-4 p-5">
          <p className="text-sm">If email recovery is on for {email.trim()}, a 6-digit code is on its way. It works for 10 minutes.</p>
          <Field label="Code from the email" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <Button variant="primary" className="h-11 w-full" disabled={busy || code.length !== 6} onClick={verify}>
            {busy ? <Busy>Checking…</Busy> : 'Start recovery'}
          </Button>
          <div className="flex justify-between text-sm">
            <button type="button" disabled={busy} onClick={() => setAsked(null)} className="text-dim underline underline-offset-4 hover:text-fg">Cancel</button>
            <button type="button" disabled={busy} onClick={send} className="text-dim underline underline-offset-4 hover:text-fg">Send a new code</button>
          </div>
        </div>
      )}
    </Panel>
  )
}

/** `klyro`: Klyro, as a guardian of the account, is asked to approve this phone. */
function Start({ onStarted, klyro }: { onStarted: (s: Saved) => void; klyro?: boolean }) {
  const [who, setWho] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try {
      const t = who.trim()
      const wallet = isStellarAddress(t) ? t : (await usernames.resolve(t)).address
      const rec = await createPasskey('Recovered device')
      const help = klyro ? (await emailRecovery.help(wallet, rec.publicKey, rec.credentialId)).code : undefined
      if (!klyro) await walletRecovery.start(wallet, rec.publicKey, rec.credentialId)
      const s = { wallet, rec, help }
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
        <Field label="Your wallet" placeholder="Klyro ID or wallet address" value={who} onChange={(e) => setWho(e.target.value)} />
        <p className="text-xs text-dim">{klyro ? 'For when you lost your phone and your email. It works only if you added Klyro as a guardian before. You get a code to give Klyro support, who will ask you to prove it is you. Then there is a wait, and your old device can cancel it.' : 'This device sets up a new sign-in. Nothing changes until your guardians approve and the waiting time you chose passes. Your old device can cancel it at any time.'}</p>
        <Button variant="primary" className="h-11 w-full" disabled={!who.trim() || busy} onClick={go}>
          <Fingerprint className="size-4" /> {busy ? <Busy>Starting…</Busy> : 'Set up this device and start'}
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
    const load = () => walletRecovery.get(s.wallet, s.rec.publicKey).then((x) => live && setR(x), () => {})
    load()
    const t = setInterval(load, 10_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [s.wallet, s.rec.publicKey])
  const link = `${location.origin}/app/guardian?ward=${s.wallet}&key=${encodeURIComponent(s.rec.publicKey)}`
  const st = r?.networks.stellar
  const forMe = samePasskey(st?.newKey, s.rec.publicKey)
  const approvals = forMe ? st!.approvals.length : 0
  const ready = forMe && !!st?.executableAt && st.executableAt * 1000 <= Date.now()
  const finish = async () => {
    setBusy(true)
    try {
      await walletRecovery.execute(s.wallet)
      setState((x) => ({ ...x, stellarPasskey: s.rec }))
      await connectStellar(s.rec)
      localStorage.removeItem(KEY)
      const code = await recoveryCode.get(s.wallet).then((x) => x.code, () => null)
      toast.success('Your wallet is back', code ? 'One step left: open your other networks with your half of the recovery code.' : 'This device is now the one that signs for it.')
      nav(code ? '/recover-code' : '/app', { replace: true })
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
      {s.help && !approvals && (
        <Panel label="1. Give Klyro this code" aside={<LifeBuoy className="size-3.5 text-dim" />}>
          <div className="space-y-3 p-5">
            <CopyText value={s.help} display={s.help} />
            <p className="text-sm text-dim">Contact Klyro support and read them this code. It works for 3 days, only for this phone. Klyro never asks for your PIN, your recovery code or your half of it.</p>
          </div>
        </Panel>
      )}
      {!s.help && !(s.email && forMe && st?.executableAt) && <Panel label="1. Ask your guardians" aside={<Users className="size-3.5 text-dim" />}>
        <div className="space-y-3 p-5">
          <p className="text-sm text-dim">Send this link to your guardians. Each one opens it in their Klyro app and approves with their fingerprint or face.</p>
          <CopyText value={link} display={link.length > 60 ? `${link.slice(0, 56)}…` : link} />
          <Button onClick={share}>
            <Share2 className="size-4" /> Share the link
          </Button>
        </div>
      </Panel>}
      <Panel label={forMe && st?.executableAt && (s.email || s.help) ? (s.help ? 'Klyro approved this phone. Now wait' : 'Your email was accepted. Now wait') : '2. Wait'} aside={<Clock className="size-3.5 text-dim" />}>
        <div className="space-y-2 p-5 text-sm">
          {!st ? (
            <p className="text-dim">Checking…</p>
          ) : !st.threshold ? (
            <p className="text-warn">This wallet has no guardians, so it can't be recovered this way.</p>
          ) : (
            <>
              <p>
                {approvals} of {st.threshold} {st.threshold === 1 ? 'approval' : 'approvals'} received.
              </p>
              <p className="text-dim">{forMe && st.executableAt ? (ready ? 'The wait is over.' : `You can finish after ${new Date(st.executableAt * 1000).toLocaleString()}.`) : 'The wait starts once there are enough approvals.'}</p>
              <p className="text-dim">You can close this page and come back on this device.</p>
            </>
          )}
        </div>
      </Panel>
      <Button variant="primary" className="h-11 w-full" disabled={!ready || busy} onClick={finish}>
        {busy ? <Busy>Finishing…</Busy> : 'Finish and open my wallet'}
      </Button>
      <button onClick={onReset} className="w-full text-center text-xs text-dim underline underline-offset-2">
        Start over with another wallet
      </button>
    </div>
  )
}
