import { useEffect, useState } from 'react'
import { refreshPush } from '../lib/push'
import { useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, Fingerprint, Monitor } from 'lucide-react'
import { Button, cx } from './ui'
import { toast } from './Toast'
import { explainPasskeyError, isPhone } from '../lib/passkey'
import { useStore } from '../lib/store'
import { approvals, approveSuiPart, ensureSignedIn, myAddress, myPasskey, signAndSubmit, signJoint, signPrepared, signedInHere, short, type ApprovalRequest, type Preview, type StellarAction } from '../lib/stellar'

interface Pending {
  id: string
  device: string
  preview: Preview
  prepId: string
  payload: string
  kind: 'stellar' | 'starknet' | 'joint' | 'sui'
  /** Sui: what the computer asked for and the bytes the server built, checked here before signing. */
  suiPart?: unknown
  jointId: string | null
  entry: string | null
  validUntil?: number
  action: StellarAction | null
  parts: NonNullable<ApprovalRequest['parts']>
  hashes: string[] | null
}

/**
 * On the phone: payments a signed-in computer asks this phone to approve. Opened from the
 * computer's QR code (/app?approve=…), or found by checking while Klyro is open here. The preview
 * is the server's own simulation of the exact transaction; the passkey signs that payload.
 */
export function ApprovalInbox() {
  const { search, pathname } = useLocation()
  const nav = useNavigate()
  // True once this device has a wallet to approve with.
  const linked = useStore((s) => !!s.stellar?.address && !!(s.account?.passkey ?? s.stellarPasskey))
  // Requests are approved on a phone only: a computer never pops up its own (or another computer's)
  // request. A QR code opened here (?approve=) still works on any device that scanned it.
  const [phone] = useState(isPhone)
  const [req, setReq] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const fromQr = new URLSearchParams(search).get('approve')

  const open = async (id: string) => {
    const address = myAddress()
    if (!address) return
    const r = await approvals.get(address, id)
    if (r.status === 'pending' && r.preview && r.prepId && r.payload) setReq({ id, device: r.device ?? 'your computer', preview: r.preview, prepId: r.prepId, payload: r.payload, kind: r.kind ?? 'stellar', jointId: r.jointId ?? null, entry: r.entry ?? null, validUntil: r.validUntil, action: r.action ?? null, parts: r.parts ?? [], hashes: r.hashes ?? null, suiPart: (r as { parts?: unknown[] }).parts?.[0] })
    else if (fromQr === id) toast.info('Nothing to approve', r.status === 'expired' ? 'That request expired.' : 'That request was already answered.')
  }
  const dropParam = () => {
    if (!fromQr) return
    const p = new URLSearchParams(search)
    p.delete('approve')
    nav({ pathname, search: p.toString() ? `?${p}` : '' }, { replace: true })
  }

  // From the QR code: sign in here if needed (one passkey prompt), then show it.
  useEffect(() => {
    if (!fromQr || !linked) return
    ensureSignedIn()
      .then(() => open(fromQr))
      .catch((e: Error) => toast.error('Could not open the request', e.message))
      .finally(dropParam)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromQr, linked])
  // Notifications: keep this browser's push address current, and open a tapped request here.
  useEffect(() => {
    if (!linked || !phone) return
    refreshPush()
    if (!('serviceWorker' in navigator)) return
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type !== 'klyro:open' || typeof e.data.url !== 'string') return
      const u = new URL(e.data.url, location.origin)
      if (u.origin === location.origin) nav(u.pathname + u.search)
    }
    navigator.serviceWorker.addEventListener('message', onMsg)
    return () => navigator.serviceWorker.removeEventListener('message', onMsg)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked])
  // While Klyro is open and signed in on a phone, look for requests every few seconds (never prompts).
  useEffect(() => {
    if (!linked || !phone) return
    const t = setInterval(async () => {
      const address = myAddress()
      if (req || !address || !signedInHere() || document.hidden) return
      const r = await approvals.list(address).catch(() => null)
      if (r?.items[0]) open(r.items[0].id).catch(() => {})
    }, 5000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked, phone, req])

  const approve = async () => {
    const rec = myPasskey()
    if (!req || !rec) return
    setBusy(true)
    try {
      const address = myAddress()!
      // The phone checks the payload against the action the computer asked for before signing (T-1).
      const prepared = { id: req.prepId, payload: req.payload, preview: req.preview, blocked: false, entry: req.entry, validUntil: req.validUntil, ...(req.action ? { request: { account: address, action: req.action } } : {}) }
      // Each part as the computer asked for it, with what the server built, checked here before signing.
      const parts = req.parts.map((x) => ({ id: x.id, payload: x.payload, preview: req.preview, blocked: false, entry: x.entry, validUntil: x.validUntil, account: x.account, calls: x.calls, nonce: x.nonce, expiresAt: x.expiresAt, request: { account: address, action: x.action } }))
      if (req.kind === 'joint' && req.jointId) await (await signJoint({ id: req.jointId, payload: req.payload, parts: req.parts.map((x) => ({ network: x.network, id: x.id })), hashes: req.hashes ?? undefined }, rec, parts))()
      else if (req.kind === 'starknet') await (await signPrepared(parts[0] ?? prepared, rec, 'starknet'))()
      else if (req.kind === 'sui') await approveSuiPart(req.suiPart)
      else await signAndSubmit(prepared, rec)
      toast.success(`${req.preview.title}: confirmed`, `Approved for ${req.device}.`)
      setReq(null)
    } catch (e) {
      const x = explainPasskeyError(e)
      toast.error('Not sent', e instanceof Error && !x.body ? e.message : (x.body ?? x.title))
    } finally {
      setBusy(false)
    }
  }
  const decline = async () => {
    const address = myAddress()
    if (req && address) await approvals.decline(address, req.id).catch(() => {})
    setReq(null)
  }

  const warns = req?.preview.risks.filter((r) => r.level !== 'info') ?? []
  return (
    <AnimatePresence>
      {req && (
        <>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[60] bg-ink/60 backdrop-blur-sm" />
          <motion.div
            role="dialog"
            aria-label="Approve a payment from your computer"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', stiffness: 320, damping: 34 }}
            className="glass glass-thick fixed! inset-x-0 bottom-0 z-[60] mx-auto max-h-[88dvh] max-w-md overflow-y-auto rounded-b-none rounded-t-[28px] p-6 pb-10 sm:bottom-6 sm:rounded-[28px]"
          >
            <p className="flex items-center gap-2 text-sm text-dim">
              <Monitor className="size-4" /> From {req.device}
            </p>
            <h2 className="mt-2 font-display text-2xl font-semibold tracking-tight">{req.preview.title}</h2>
            <p className="mt-1 text-sm text-dim">{req.preview.summary}</p>
            {req.preview.effects.length > 0 && (
              <ul className="mt-4 divide-y divide-line rounded-2xl border border-line">
                {req.preview.effects.map((e, i) => (
                  <li key={i} className="flex justify-between gap-3 px-4 py-2.5 text-sm">
                    <span className="truncate font-mono text-dim">{e.counterparty ? short(e.counterparty) : ''}</span>
                    <span className={cx('font-medium tabular-nums', e.delta.startsWith('-') ? 'text-fg' : 'text-mint')}>
                      {e.delta} {e.asset}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {warns.map((r) => (
              <p key={r.code} className={cx('mt-3 flex gap-2 rounded-xl px-3 py-2 text-sm', r.level === 'block' ? 'bg-bad/10 text-bad' : 'bg-warn/10 text-warn')}>
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {r.title}
              </p>
            ))}
            <p className="mt-4 text-xs text-dim">Only approve if you just asked for this on your own computer.</p>
            <div className="mt-4 grid gap-2">
              <Button variant="primary" className="h-12 w-full" disabled={busy || warns.some((r) => r.level === 'block')} onClick={approve}>
                <Fingerprint className="size-5" /> {busy ? 'Confirm on your phone…' : 'Approve with Face ID, fingerprint or PIN'}
              </Button>
              <Button className="h-12 w-full" disabled={busy} onClick={decline}>
                Decline
              </Button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}

