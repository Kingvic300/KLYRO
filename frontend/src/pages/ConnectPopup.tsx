/**
 * The Klyro Connect popup. Another app opens it (through @klyro/sdk/connect); it says hello to
 * the opener, receives one request, checks the opener's origin against the app's registered
 * origins, and answers only that origin once the user has confirmed with their passkey.
 */
import { createAccountPasskey } from '../lib/autoAsk'
import { AmountField } from '../components/Money'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, KeyRound, LogIn, ShieldCheck, Wallet } from 'lucide-react'
import { Mark } from '../components/Logo'
import { StellarReviewHost, reviewStellar } from '../components/StellarReview'
import { Button } from '../components/ui'
import { ConnectTopUp, balanceOf } from '../components/ConnectTopUp'
import { CashOutFlow } from './app/CashOut'
import { API_URL } from '../lib/api'
import { enc, sha256, toB64url } from '../lib/bytes'
import { explainPasskeyError, signChallenge } from '../lib/passkey'
import { setState, useStore } from '../lib/store'
import { adoptStellarSession, connectStellar, ensureSignedIn, myPasskey, newStellarSessionKey, short, signInWithAnyPasskey, stellar, stellarConfig, StellarError, type AppSchedule, type PayRequest } from '../lib/stellar'
import { ErrorToast } from '../components/Toast'
import { problemOf, type ConnectProblem } from '../lib/connectResult'
import { Spin } from '../components/Spin'
import { TokenLogo } from '../components/TokenLogo'

type Req =
  | { action: 'connect' }
  | { action: 'pay'; requestId: string }
  | { action: 'sign'; message: string }
  | { action: 'session'; sessionKey: string; asset: 'XLM' | 'USDC'; limit: string; hours: number; recipient?: string; label?: string }
  | { action: 'cashout'; amount?: string; asset?: 'USDC' | 'XLM' }
  | { action: 'schedule'; scheduleId: string }
  | { action: 'share'; networks?: boolean }

const api = (API_URL ?? '').replace(/\/$/, '')

/** Klyro's fee the payer adds on top, when the app chose feePaidBy 'payer' (rounded down to 7 decimals, as the server does). */
const payerFee = (p: PayRequest, amount: string) => (p.appFee?.paidBy === 'payer' ? Math.floor((Math.round(Number(amount) * 1e7) * p.appFee.bps) / 10_000) / 1e7 : 0)

/** "every day", "every 2 weeks", "every 6 hours". */
function every(secs: number) {
  const [n, unit] = secs % 604_800 === 0 ? [secs / 604_800, 'week'] : secs % 86_400 === 0 ? [secs / 86_400, 'day'] : secs % 3600 === 0 ? [secs / 3600, 'hour'] : [Math.round(secs / 60), 'minute']
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`
}

export default function ConnectPopup() {
  const appId = new URLSearchParams(location.search).get('app') ?? ''
  const [app, setApp] = useState<{ id: string; name: string; origins: string[] } | null>(null)
  const [req, setReq] = useState<Req | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [payReq, setPayReq] = useState<PayRequest | null>(null)
  const [plan, setPlan] = useState<AppSchedule | null>(null)
  // Paying: the amount (typed in when the request leaves it open), and the top-up step when short.
  const [amount, setAmount] = useState('')
  const [topUp, setTopUp] = useState<number | null>(null)
  const [balance, setBalance] = useState<number | null>(null)
  // cashOut(): the user's own cash-out screen, once they're signed in.
  const [cashing, setCashing] = useState(false)
  const origin = useRef<string>('')
  const address = useStore((s) => s.stellar?.address)
  // A real passkey only: an older PIN (browser key) account can't sign for a Klyro wallet, so it gets
  // the "Do you have a Klyro wallet?" choice (sign in with a passkey, or the phone by QR) instead.
  const rec = useStore((s) => (s.account?.passkey && s.account.passkey.kind !== 'browser' ? s.account.passkey : s.stellarPasskey))

  useEffect(() => {
    if (!window.opener) return setError('Open Klyro Connect from an app.')
    fetch(`${api}/v1/connect/apps/${encodeURIComponent(appId)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Unknown app.'))))
      .then((a) => {
        setApp(a)
        const onMessage = (e: MessageEvent) => {
          if (e.source !== window.opener || e.data?.type !== 'klyro:request') return
          if (!a.origins.includes(e.origin)) return setError(`${a.name} has not registered ${e.origin}, so Klyro will not answer it.`)
          origin.current = e.origin
          const { type: _t, ...r } = e.data
          setReq(r as Req)
          if (r.action === 'schedule')
            stellar.appSchedule(appId, String(r.scheduleId)).then(
              ({ schedule }) => {
                if (schedule.status !== 'awaiting_approval') {
                  const message = schedule.status === 'active' ? 'You already approved this schedule.' : `This schedule is ${schedule.status}.`
                  post(undefined, { code: 'schedule_closed', message })
                  return setError(message)
                }
                setPlan(schedule)
              },
              (x: Error) => {
                post(undefined, problemOf(x, 'schedule_not_found'))
                setError(x.message)
              },
            )
          if (r.action === 'pay')
            stellar.request(r.requestId).then(
              (p) => {
                if (p.status !== 'open') {
                  const message = p.status === 'paid' ? 'This payment was already made.' : `This payment request is ${p.status}.`
                  post(undefined, { code: `request_${p.status}`, message })
                  return setError(message)
                }
                setPayReq(p)
                if (p.amount) setAmount(p.amount)
              },
              (x: Error) => {
                post(undefined, problemOf(x, 'request_not_found'))
                setError(x.message)
              },
            )
        }
        window.addEventListener('message', onMessage)
        window.opener.postMessage({ type: 'klyro:ready' }, '*') // carries no data; the reply goes only to a registered origin
      })
      .catch((e: Error) => setError(e.message))
  }, [appId])

  /**
   * Answers the app: exactly once per request, only to its registered origin (origin.current is set
   * only after that check), and always before the window closes.
   */
  const posted = useRef(false)
  const post = (result?: unknown, err?: { message: string; code: string }) => {
    if (posted.current || !origin.current) return false
    posted.current = true
    window.opener?.postMessage({ type: 'klyro:result', result, error: err }, origin.current)
    return true
  }
  const reply = (result?: unknown, err?: { message: string; code: string }) => {
    if (!origin.current) return
    post(result, err) // no-op if already answered (a cash-out answers before its Done)
    setDone(true)
    setTimeout(() => window.close(), 900)
  }
  /** Why the request ends if the person leaves now: the last failed attempt, else "cancelled". */
  const lastProblem = useRef<ConnectProblem | null>(null)
  const backedOut = () => lastProblem.current ?? { code: 'cancelled', message: 'The user closed Klyro Connect without finishing.' }
  // Closing the window (or navigating away) before answering still answers, before it goes.
  useEffect(() => {
    const leaving = () => post(undefined, backedOut())
    window.addEventListener('pagehide', leaving)
    window.addEventListener('beforeunload', leaving)
    return () => {
      window.removeEventListener('pagehide', leaving)
      window.removeEventListener('beforeunload', leaving)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const meter = (kind: string) => fetch(`${api}/v1/connect/apps/${appId}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind }) }).catch(() => {})

  // The balance of the requested asset, shown before paying.
  useEffect(() => {
    if (!address || !payReq) return
    balanceOf(address, payReq.asset).then(setBalance, () => {})
  }, [address, payReq, topUp])

  /** "I have a Klyro wallet": sign in with a passkey made on another device or browser and synced here. */
  async function signIn() {
    setBusy(true)
    try {
      const st = await signInWithAnyPasskey()
      adoptStellarSession(st)
    } catch (e) {
      const none = e instanceof StellarError && e.status === 401
      // Sign-in is retried from this same screen only by reopening: the request ends here.
      post(undefined, none ? { code: 'no_wallet', message: 'No Klyro wallet uses that fingerprint or face sign-in.' } : problemOf(e, 'sign_in_failed'))
      setError(none ? 'No Klyro wallet uses that fingerprint or face sign-in. Create one instead.' : explainPasskeyError(e).title)
    } finally {
      setBusy(false)
    }
  }

  async function createWallet() {
    setBusy(true)
    try {
      const p = await createAccountPasskey(`Klyro (${app?.name ?? 'Connect'})`)
      setState((s) => ({ ...s, stellarPasskey: p }))
      await connectStellar(p, appId)
    } catch (e) {
      post(undefined, problemOf(e, 'wallet_creation_failed'))
      setError(explainPasskeyError(e).title)
    } finally {
      setBusy(false)
    }
  }

  async function approve() {
    if (!req || !app) return
    setBusy(true)
    setError('')
    try {
      const me = address ?? (await connectStellar(myPasskey()!, appId))
      if (req.action === 'connect') {
        await ensureSignedIn() // proves this device holds a fingerprint or face sign-in on the account
        await meter('connect')
        reply({ address: me, network: (await stellarConfig()).network })
      } else if (req.action === 'pay') {
        if (!payReq || !(Number(amount) > 0)) return
        // Not enough in the wallet: add the difference here first, then this runs again.
        // USDC payments keep a cent spare for a network fee past the free transactions.
        const required = Number(amount) + payerFee(payReq, amount) + (payReq.asset === 'USDC' ? 0.01 : 0)
        const have = await balanceOf(me, payReq.asset).catch(() => null)
        if (have !== null && have < required) return setTopUp(required)
        // Answer the moment it is confirmed (the success screen), not when Done is tapped.
        const sent = await reviewStellar(
          { type: 'transfer', asset: payReq.asset, to: payReq.to, amount, memo: payReq.memo ?? undefined },
          { requestId: payReq.id, onSent: (r) => post({ hash: r.hash, address: me, requestId: payReq.id }), onSignError: (e) => (lastProblem.current = problemOf(e)) },
        )
        if (sent) reply({ hash: sent.hash, address: me, requestId: payReq.id })
      } else if (req.action === 'cashout') {
        await ensureSignedIn()
        setCashing(true)
      } else if (req.action === 'share') {
        await ensureSignedIn()
        await stellar.shareWith(me, app.id, req.networks === true)
        await meter('share')
        reply({ address: me })
      } else if (req.action === 'schedule') {
        if (!plan) return
        // Signed in first: once the key is on the account, nothing else may stand in the way of storing the schedule.
        await ensureSignedIn()
        const k = newStellarSessionKey()
        const now = Math.floor(Date.now() / 1000)
        // Up to a day longer than needed, for a payment that has to be tried again. The total still can't be passed.
        const expiresAt = now + 60 + (plan.payments - 1) * plan.everySecs + 82_800
        const sent = await reviewStellar(
          { type: 'create_session', sessionKey: k.publicKey, asset: plan.asset, limit: plan.total, expiresAt, recipient: plan.to, label: `${app.name}: ${plan.label}`.slice(0, 40) },
          { onSignError: (e) => (lastProblem.current = problemOf(e)) },
        )
        if (!sent) return
        await stellar.schedule(me, { to: plan.to, asset: plan.asset, amount: plan.amount, everySecs: plan.everySecs, firstAt: now + 60, label: `${app.name}: ${plan.label}`.slice(0, 60), sessionSecret: k.secret, scheduleId: plan.id })
        await meter('schedule')
        reply({ address: me, scheduleId: plan.id })
      } else if (req.action === 'sign') {
        const challenge = sha256(enc.encode(`KLYRO_MESSAGE_V1\napp:${app.id}\n${req.message}`))
        const p = myPasskey()!
        const a = await signChallenge(p, challenge)
        await meter('sign')
        reply({ address: me, message: req.message, publicKey: p.publicKey, assertion: { credentialId: a.credentialId, authenticatorData: toB64url(a.authenticatorData), clientDataJSON: toB64url(a.clientDataJSON), signature: toB64url(a.signatureDer) } })
      } else if (req.action === 'session') {
        const expiresAt = Math.floor(Date.now() / 1000) + Math.min(720, req.hours) * 3600
        const sent = await reviewStellar(
          { type: 'create_session', sessionKey: req.sessionKey, asset: req.asset, limit: req.limit, expiresAt, recipient: req.recipient ?? null, label: app.name },
          {
            onSent: () => {
              meter('session')
              post({ address: me, expiresAt })
            },
            onSignError: (e) => (lastProblem.current = problemOf(e)),
          },
        )
        if (sent) reply({ address: me, expiresAt })
      }
    } catch (e) {
      // connect, sign, or setting up a cash-out failed (a declined passkey prompt included): that ends the request.
      post(undefined, problemOf(e))
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // Money arrived during the top-up: go straight on to the payment.
  const funded = useCallback(() => {
    setTopUp(null)
    setTimeout(() => document.getElementById('klyro-approve')?.click(), 400)
  }, [])

  const what =
    !req || !app
      ? null
      : req.action === 'connect'
        ? `${app.name} wants to know your Klyro address. It can't move funds or see your keys.`
        : req.action === 'pay'
          ? payReq
            ? `${app.name} asks you to pay ${payReq.amount ? `${payReq.amount} ${payReq.asset}` : `in ${payReq.asset}`} to ${short(payReq.to)}${payReq.memo ? ` for “${payReq.memo}”` : ''}.`
            : 'Loading the payment…'
          : req.action === 'cashout'
            ? `${app.name} wants to help you cash out${req.amount ? ` about ${req.amount} USDC` : ''} from your Klyro wallet to your bank. You choose the bank and the amount, then confirm with your fingerprint or face. ${app.name} only learns that a cash-out started.`
          : req.action === 'share'
            ? req.networks === true
              ? `${app.name} wants to see your address and balance on every network in Klyro, such as Bitcoin, Solana and Base, and your Stellar payments. It will know all these addresses are yours. It can't see names, notes or bank details, and it can't move money. You can stop this at any time in Security.`
              : `${app.name} wants to see your balance and your payments: amounts, dates and addresses. It can't see names, notes or bank details, and it can't move money. You can stop this at any time in Security.`
          : req.action === 'schedule'
            ? plan
              ? `${app.name} asks to take ${plan.amount} ${plan.asset} ${every(plan.everySecs)}, ${plan.payments} time${plan.payments === 1 ? '' : 's'}, for “${plan.label}”. The first payment goes out in about a minute.`
              : 'Loading the schedule…'
          : req.action === 'sign'
            ? `${app.name} asks you to sign this message. Signing moves no funds.`
            : `${app.name} asks to spend up to ${req.limit} ${req.asset} for ${Math.min(720, req.hours)} hours${req.recipient ? `, only to ${short(req.recipient)}` : ''}, without asking you each time. You can revoke it in Security.`

  return (
    <main className="grid min-h-dvh place-items-center bg-ink p-5">
      <StellarReviewHost />
      <div className="card w-full max-w-sm p-6">
        <div className="mb-5 flex items-center gap-2">
          <Mark className="size-7" blink={false} />
          <span className="font-display font-semibold">Klyro Connect</span>
        </div>
        {done ? (
          <p className="flex items-center gap-2 text-mint">
            <CheckCircle2 className="size-5" /> Done. Returning to {app?.name}…
          </p>
        ) : error ? (
          <>
            <ErrorToast message={error} title="Could not connect" />
            <p className="text-sm text-dim">Nothing more to do here. You can close this window.</p>
          </>
        ) : !app || !req ? (
          <p className="flex items-center gap-2 text-sm text-dim">
            <Spin className="size-4" /> Waiting for the app…
          </p>
        ) : !rec || !address ? (
          // Not signed in to a Klyro wallet in this browser (even if it holds a passkey or an old PIN
          // login): ask first, so connect() always starts with "Do you have a Klyro wallet?".
          <div className="space-y-4">
            <p className="text-sm">{app.name} uses Klyro{req.action === 'pay' ? ' for this payment' : ''}. Do you have a Klyro wallet?</p>
            <div className="grid gap-2">
              <Button variant="primary" className="w-full" disabled={busy} onClick={signIn}>
                {busy ? <Spin className="size-4" /> : <LogIn className="size-4" />} Yes, sign in with my fingerprint or face
              </Button>
              <Button className="w-full" disabled={busy} onClick={createWallet}>
                <KeyRound className="size-4" /> No, create one
              </Button>
            </div>
            <p className="text-xs text-dim">You sign in with Face ID, your fingerprint or a security key.{req.action === 'pay' ? ' You can add money to it with naira or USDC in the next step.' : ''}</p>
          </div>
        ) : cashing && address && req.action === 'cashout' ? (
          <div className="space-y-4">
            <CashOutFlow
              embedded={{
                usdc: req.asset === 'XLM' ? undefined : req.amount,
                appId: app.id,
                // Posted while the success screen shows; Done then only closes the window.
                onSubmitted: (r) => post(r),
                onFailed: (p) => post(undefined, p),
                onProblem: (p) => (lastProblem.current = p),
                onDone: () => window.close(),
              }}
            />
            <Button variant="quiet" className="w-full" onClick={() => reply(undefined, lastProblem.current ?? { message: 'The user cancelled the cash-out.', code: 'cancelled' })}>
              Cancel
            </Button>
          </div>
        ) : topUp !== null && address && payReq ? (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed">{what}</p>
            <ConnectTopUp address={address} asset={payReq.asset} required={topUp} appName={app.name} onFunded={funded} />
            <div className="flex gap-2">
              <Button variant="quiet" onClick={() => setTopUp(null)}>
                Back
              </Button>
              <Button variant="quiet" className="ml-auto" onClick={() => reply(undefined, lastProblem.current ?? { message: 'The user cancelled the payment.', code: 'cancelled' })}>
                Cancel payment
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="micro">{origin.current}</p>
            <p className="text-sm leading-relaxed">{what}</p>
            {req.action === 'pay' && payReq && !payReq.amount && (
              <AmountField label="Amount" asset={payReq.asset} value={amount} onChange={setAmount} autoFocus />
            )}
            {req.action === 'pay' && payReq && payerFee(payReq, amount) > 0 && (
              <p className="text-xs text-dim">
                Plus Klyro's {payReq.appFee!.bps / 100}% fee ({+payerFee(payReq, amount).toFixed(7)} {payReq.asset}): you pay {+(Number(amount) + payerFee(payReq, amount)).toFixed(7)} {payReq.asset} in total.
              </p>
            )}
            {req.action === 'pay' && payReq && address && balance !== null && (
              <p className="flex items-center gap-2 text-xs text-dim">
                <Wallet className="size-3.5" /> Your balance: {+balance.toFixed(7)} {payReq.asset}
                {Number(amount) > balance && <span className="text-warn">, you can add money in the next step</span>}
              </p>
            )}
            {req.action === 'schedule' && plan && (
              <div className="space-y-1.5 rounded-xl bg-raise p-3 text-xs text-dim">
                <p className="flex items-center gap-2 text-sm text-text">
                  <TokenLogo symbol={plan.asset} className="size-5" /> {plan.total} {plan.asset} at most in total
                </p>
                <p>Only to {short(plan.to)}. It can never pay anyone else or take more.</p>
                {Number(plan.runFeeUsdc) > 0 && <p>Klyro's fee is {plan.runFeeUsdc} USDC for each payment, added to your next payment.</p>}
                <p>Cancel it at any time in Automations.</p>
              </div>
            )}
            {req.action === 'sign' && <pre className="max-h-40 overflow-y-auto rounded-xl bg-raise p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{req.message}</pre>}
            {address && <p className="text-xs text-dim">Signed in with your Klyro wallet</p>}
            <div className="flex gap-2">
              <Button variant="quiet" onClick={() => reply(undefined, { message: 'The user declined.', code: 'declined' })}>
                Decline
              </Button>
              <Button id="klyro-approve" variant="primary" className="flex-1" disabled={busy || (req.action === 'schedule' && !plan) || (req.action === 'pay' && (!payReq || !(Number(amount) > 0)))} onClick={approve}>
                {busy ? <Spin className="size-4" /> : <ShieldCheck className="size-4" />} {req.action === 'pay' && payReq && balance !== null && Number(amount) + payerFee(payReq, amount) + (payReq.asset === 'USDC' ? 0.01 : 0) > balance ? 'Add money and pay' : req.action === 'cashout' ? 'Continue' : 'Approve'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
