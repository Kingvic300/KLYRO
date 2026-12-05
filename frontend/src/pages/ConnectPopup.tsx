/**
 * The Klyro Connect popup. Another app opens it (through @klyro/sdk/connect); it says hello to
 * the opener, receives one request, checks the opener's origin against the app's registered
 * origins, and answers only that origin once the user has confirmed with their passkey.
 */
import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, KeyRound, Loader2, ShieldCheck } from 'lucide-react'
import { Mark } from '../components/Logo'
import { StellarReviewHost, reviewStellar } from '../components/StellarReview'
import { Button } from '../components/ui'
import { API_URL } from '../lib/api'
import { enc, sha256, toB64url } from '../lib/bytes'
import { createPasskey, explainPasskeyError, signChallenge } from '../lib/passkey'
import { setState, useStore } from '../lib/store'
import { connectStellar, ensureSignedIn, myPasskey, short, stellar, stellarConfig, type PayRequest } from '../lib/stellar'
import { ErrorToast } from '../components/Toast'

type Req =
  | { action: 'connect' }
  | { action: 'pay'; requestId: string }
  | { action: 'sign'; message: string }
  | { action: 'session'; sessionKey: string; asset: 'XLM' | 'USDC'; limit: string; hours: number; recipient?: string; label?: string }

const api = (API_URL ?? '').replace(/\/$/, '')

export default function ConnectPopup() {
  const appId = new URLSearchParams(location.search).get('app') ?? ''
  const [app, setApp] = useState<{ id: string; name: string; origins: string[] } | null>(null)
  const [req, setReq] = useState<Req | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [payReq, setPayReq] = useState<PayRequest | null>(null)
  const origin = useRef<string>('')
  const address = useStore((s) => s.stellar?.address)
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)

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
          if (r.action === 'pay') stellar.request(r.requestId).then(setPayReq, (x: Error) => setError(x.message))
        }
        window.addEventListener('message', onMessage)
        window.opener.postMessage({ type: 'klyro:ready' }, '*') // carries no data; the reply goes only to a registered origin
      })
      .catch((e: Error) => setError(e.message))
  }, [appId])

  const reply = (result?: unknown, err?: { message: string; code: string }) => {
    if (!origin.current) return
    window.opener?.postMessage({ type: 'klyro:result', result, error: err }, origin.current)
    setDone(true)
    setTimeout(() => window.close(), 900)
  }
  const meter = (kind: string) => fetch(`${api}/v1/connect/apps/${appId}/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind }) }).catch(() => {})

  async function createWallet() {
    setBusy(true)
    try {
      const p = await createPasskey(`Klyro (${app?.name ?? 'Connect'})`)
      setState((s) => ({ ...s, stellarPasskey: p }))
      await connectStellar(p)
    } catch (e) {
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
      const me = address ?? (await connectStellar(myPasskey()!))
      if (req.action === 'connect') {
        await ensureSignedIn() // proves this device holds a passkey on the account
        await meter('connect')
        reply({ address: me, network: (await stellarConfig()).network })
      } else if (req.action === 'pay') {
        if (!payReq) return
        const sent = await reviewStellar({ type: 'transfer', asset: payReq.asset, to: payReq.to, amount: payReq.amount ?? '0', memo: payReq.memo ?? undefined }, { requestId: payReq.id })
        if (sent) reply({ hash: sent.hash, address: me, requestId: payReq.id })
      } else if (req.action === 'sign') {
        const challenge = sha256(enc.encode(`KLYRO_MESSAGE_V1\napp:${app.id}\n${req.message}`))
        const p = myPasskey()!
        const a = await signChallenge(p, challenge)
        await meter('sign')
        reply({ address: me, message: req.message, publicKey: p.publicKey, assertion: { credentialId: a.credentialId, authenticatorData: toB64url(a.authenticatorData), clientDataJSON: toB64url(a.clientDataJSON), signature: toB64url(a.signatureDer) } })
      } else if (req.action === 'session') {
        const expiresAt = Math.floor(Date.now() / 1000) + Math.min(720, req.hours) * 3600
        const sent = await reviewStellar({ type: 'create_session', sessionKey: req.sessionKey, asset: req.asset, limit: req.limit, expiresAt, recipient: req.recipient ?? null, label: app.name })
        if (sent) {
          await meter('session')
          reply({ address: me, expiresAt })
        }
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const what =
    !req || !app
      ? null
      : req.action === 'connect'
        ? `${app.name} wants to know your Klyro address. It can't move funds or see your keys.`
        : req.action === 'pay'
          ? payReq
            ? `${app.name} asks you to pay ${payReq.amount ?? 'any amount of'} ${payReq.asset} to ${short(payReq.to)}${payReq.memo ? ` for “${payReq.memo}”` : ''}.`
            : 'Loading the payment…'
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
            <Loader2 className="size-4 animate-spin" /> Waiting for the app…
          </p>
        ) : !rec ? (
          <div className="space-y-4">
            <p className="text-sm">{app.name} uses Klyro for payments. Create a wallet with a passkey: no seed phrase, no fees to pay.</p>
            <Button variant="primary" className="w-full" disabled={busy} onClick={createWallet}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />} Create wallet with passkey
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="micro">{origin.current}</p>
            <p className="text-sm leading-relaxed">{what}</p>
            {req.action === 'sign' && <pre className="max-h-40 overflow-auto rounded-xl bg-raise p-3 text-xs whitespace-pre-wrap">{req.message}</pre>}
            {address && <p className="text-xs text-dim">Signed in with your Klyro wallet</p>}
            <div className="flex gap-2">
              <Button variant="quiet" onClick={() => reply(undefined, { message: 'The user declined.', code: 'declined' })}>
                Decline
              </Button>
              <Button variant="primary" className="flex-1" disabled={busy || (req.action === 'pay' && !payReq)} onClick={approve}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />} Approve with passkey
              </Button>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
