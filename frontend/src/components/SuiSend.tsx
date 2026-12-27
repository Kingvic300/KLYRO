/**
 * Sending from the wallet's Sui account, shared by Pay and the Sui panel: the server prepares the
 * transfer, this device checks it and its passkey signs, or (on a computer) the phone does through
 * the approvals inbox. Only the device whose passkey controls the account's Sui address can send.
 */
import { Approx } from './Money'
import { useEffect, useState } from 'react'
import { refreshChainBalances } from './ChainBalances'
import { Smartphone } from 'lucide-react'
import { Button } from './ui'
import { QrCode } from './QrCode'
import { toast } from './Toast'
import { isPhone } from '../lib/passkey'
import { fromB64 } from '../lib/bytes'
import { useStore } from '../lib/store'
import { approvals, myAddress, signSuiTransfer, sui, type SuiHome as SuiHomeData } from '../lib/stellar'
import { Spin } from './Spin'

export type SuiAsset = 'SUI' | 'USDC'

/**
 * The wallet's shared Sui account (a multisig of its passkeys), its balances, anything left at the old
 * address, and whether this device's passkey is one of the account's keys (so it can send).
 */
export function useSuiHome() {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [home, setHome] = useState<{ enabled: boolean; address?: string; balances: Record<string, string>; canSend: boolean; earlier: SuiHomeData['earlier']; myKey: string | null } | null>(null)
  const load = async () => {
    const cfg = await sui.config().catch(() => null)
    const wallet = myAddress()
    if (!cfg?.enabled || !wallet) return setHome({ enabled: false, balances: {}, canSend: false, earlier: [], myKey: null })
    const h = await sui.home(wallet).catch(() => null)
    if (!h) return setHome({ enabled: true, balances: {}, canSend: false, earlier: [], myKey: null })
    // This device's passkey as the account lists its keys (base64, compressed).
    let myKey: string | null = null
    if (rec && rec.kind !== 'browser') {
      const { suiMultisig } = await import('@klyro/sdk/verify/sui')
      try {
        myKey = toB64(suiMultisig([fromB64(rec.publicKey)]).devices[0])
      } catch {
        myKey = null
      }
    }
    setHome({ enabled: true, address: h.address, balances: h.balances, canSend: !!myKey && h.plan.devices.includes(myKey), earlier: h.earlier, myKey })
  }
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec?.publicKey])
  return { home, reload: load }
}

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))

/** Review, then confirm here or approve on the phone. `onSent` gets the Sui transaction digest. */
export function SuiSend({ to, asset, amount, from = 'shared', fromAddress, onSent, onCancel, swap, link }: { /** Put the money in a claim link instead (`to` is not used). */ link?: { key: string; note?: string }; swap?: { minOut: string }; to: string; asset: SuiAsset; amount: string; from?: 'shared' | 'legacy'; fromAddress?: string; onSent: (r: { digest: string; explorer?: string }) => void; onCancel: () => void }) {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [review, setReview] = useState<Awaited<ReturnType<typeof sui.prepare>> | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [approval, setApproval] = useState<string | null>(null)
  const [phone] = useState(isPhone)
  useEffect(() => {
    const wallet = myAddress()
    if (!rec || !wallet) return
    const prepared = link ? sui.linkPrepare(wallet, { publicKey: rec.publicKey, key: link.key, asset, amount, note: link.note }) : swap ? sui.swapPrepare({ publicKey: rec.publicKey, wallet, from: asset, amount, minOut: swap.minOut }) : sui.prepare({ publicKey: rec.publicKey, to, asset, amount, wallet, from, fromAddress })
    prepared.then(setReview, (e: Error) => setError(e.message))
  }, [rec, to, asset, amount, from, fromAddress, swap?.minOut, link?.key, link?.note])
  const did = link ? 'Your link is ready' : swap ? 'Swapped on Sui' : 'Sent on Sui'
  // On a computer: follow the phone's answer.
  useEffect(() => {
    const wallet = myAddress()
    if (!approval || !wallet) return
    const t = setInterval(async () => {
      const r = await approvals.get(wallet, approval).catch(() => null)
      if (!r || r.status === 'pending') return
      clearInterval(t)
      setApproval(null)
      if (r.status === 'approved') {
        const res = (r.result ?? {}) as unknown as { digest?: string; explorer?: string }
        toast.success(did, 'Approved on your phone.')
        refreshChainBalances()
        onSent({ digest: res.digest ?? '', explorer: res.explorer })
      } else setError(r.status === 'declined' ? 'You declined this on your phone.' : r.status === 'expired' ? 'The request expired. Review it again.' : (r.error ?? 'Your phone could not complete this.'))
    }, 2000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approval])
  const here = async () => {
    if (!review?.id) return
    setBusy(true)
    try {
      const s = await signSuiTransfer(review)
      const r = await sui.submit(review.id, s.publicKey, s.assertion)
      toast.success(did, r.digest)
      refreshChainBalances()
      onSent(r)
    } catch (e) {
      toast.error(link ? 'Link not made' : swap ? 'Not swapped' : 'Not sent', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const onPhone = async () => {
    const wallet = myAddress()
    if (!review?.id || !wallet) return
    try {
      setApproval((await sui.approve(wallet, review.id)).id)
    } catch (e) {
      toast.error('Cannot send', (e as Error).message)
    }
  }
  const cancel = () => {
    const wallet = myAddress()
    if (approval && wallet) approvals.decline(wallet, approval).catch(() => {}) // withdraw it from the phone
    onCancel()
  }
  if (error)
    return (
      <div className="space-y-3 rounded-xl border border-line p-3 text-sm">
        <p className="text-bad">{error}</p>
        <Button variant="quiet" onClick={cancel}>
          Back
        </Button>
      </div>
    )
  if (!review)
    return (
      <p className="flex items-center gap-2 rounded-xl border border-line p-3 text-sm text-dim">
        <Spin className="size-4" /> {link ? 'Preparing your link on Sui…' : swap ? 'Checking the swap on Sui…' : 'Checking the transfer on Sui…'}
      </p>
    )
  return (
    <div className="space-y-2 rounded-xl border border-line p-3 text-sm">
      <p className="font-medium">{review.preview.title} <Approx amount={amount} symbol={asset} /></p>
      <p className="text-dim">{review.preview.summary}</p>
      {review.preview.effects.map((e) => (
        <p key={e.asset} className={e.delta.startsWith('-') ? 'font-mono text-bad' : 'font-mono text-mint'}>
          {e.delta} {e.asset} <span className="text-xs text-dim">(simulated on Sui)</span>
        </p>
      ))}
      {review.preview.risks.map((r) => (
        <p key={r.code} className={r.level === 'block' ? 'text-bad' : 'text-warn'}>
          {r.title}: {r.explain}
        </p>
      ))}
      {approval && (
        <div className="flex flex-col items-center gap-3 rounded-xl bg-raise p-4 text-center">
          <QrCode url={`${location.origin}/app?approve=${approval}`} />
          <p className="font-medium">Approve on your phone</p>
          <p className="text-xs text-dim">Open Klyro on your phone, or scan this code. Your phone checks the transfer, then you confirm with Face ID, your fingerprint or your phone's PIN.</p>
          <p className="flex items-center gap-2 text-xs text-dim">
            <Spin className="size-3.5" /> Waiting for your phone…
          </p>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="quiet" onClick={cancel}>
          Cancel
        </Button>
        {!phone && !approval && !review.blocked && (
          <Button className="flex-1" onClick={onPhone}>
            <Smartphone className="size-4" /> Approve on your phone
          </Button>
        )}
        {!approval && (
          <Button variant="primary" className="flex-1" disabled={review.blocked || busy} onClick={here}>
            {busy ? <Spin className="size-4" /> : null}
            {review.blocked ? 'Blocked' : 'Confirm'}
          </Button>
        )}
      </div>
    </div>
  )
}
