/** Making a claim link on Base, Monad or another EVM network: what this wallet holds there, then the fee and one approval. */
import { useEffect, useState } from 'react'
import { refreshChainBalances } from './ChainBalances'
import { Button } from './ui'
import { Spin } from './Spin'
import { toast } from './Toast'
import { useStore, type ClaimLink } from '../lib/store'
import { evmLinks, evmWallet, myAddress, sendEvm, type EvmNetwork, type EvmPrepared } from '../lib/stellar'

/** The networks this server can send on, and what the wallet holds on each. */
export function useEvmHome() {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [home, setHome] = useState<{ enabled: boolean; canSend: boolean; networks: { net: EvmNetwork; balances: Record<string, string> }[] } | null>(null)
  const load = async () => {
    const wallet = myAddress()
    const cfg = await evmWallet.config().catch(() => null)
    if (!cfg?.enabled || !wallet) return setHome({ enabled: false, canSend: false, networks: [] })
    const h = await evmWallet.home(wallet).catch(() => null)
    // Whoever opens a link has no coin yet to pay a network's fee with, so only where Klyro pays it.
    const networks = (cfg.networks ?? []).filter((net) => !net.userGas).flatMap((net) => {
      const balances = h?.networks.find((x) => x.id === net.id)?.balances
      return balances ? [{ net, balances }] : []
    })
    setHome({ enabled: true, canSend: !!rec && rec.kind !== 'browser', networks })
  }
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec?.publicKey])
  return { home, reload: load }
}

export function EvmLinkReview({ network, link, onSent, onCancel }: { network: EvmNetwork; link: ClaimLink; onSent: () => void; onCancel: () => void }) {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [review, setReview] = useState<EvmPrepared | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const asset = link.asset === 'USDC' ? 'USDC' : 'native'
  useEffect(() => {
    const wallet = myAddress()
    if (!rec || !wallet) return
    evmLinks.prepare(wallet, { publicKey: rec.publicKey, network: network.id, key: link.key, asset, amount: link.amount, note: link.note }).then(setReview, (e: Error) => setError(e.message))
  }, [rec, network.id, link.key, link.amount, link.note, asset])

  const confirm = async () => {
    setBusy(true)
    try {
      const r = await sendEvm(review!, { network, link: link.key, asset, amount: link.amount })
      toast.success(r.pending ? 'Your link is on its way' : 'Your link is ready', r.pending ? `${network.name} is slow right now. It can be claimed in a minute or two.` : undefined)
      refreshChainBalances()
      onSent()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (error)
    return (
      <div className="space-y-3 rounded-xl border border-line p-3 text-sm">
        <p role="alert" className="text-bad">
          {error}
        </p>
        <Button variant="quiet" onClick={onCancel}>
          Back
        </Button>
      </div>
    )
  if (!review)
    return (
      <p className="flex items-center gap-2 rounded-xl border border-line p-3 text-sm text-dim">
        <Spin className="size-4" /> Preparing your link on {network.name}…
      </p>
    )
  return (
    <div className="space-y-2 rounded-xl border border-line p-3 text-sm">
      <p className="font-medium">{review.preview.title}</p>
      <p className="text-dim">{review.preview.summary}</p>
      {review.preview.risks.map((r) => (
        <p key={r.code} className={r.level === 'block' ? 'text-bad' : 'text-warn'}>
          {r.title}: {r.explain}
        </p>
      ))}
      <div className="flex gap-2">
        <Button variant="quiet" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" className="flex-1" disabled={busy || review.blocked} onClick={confirm}>
          {busy && <Spin className="size-4" />}
          {review.blocked ? 'Blocked' : 'Confirm'}
        </Button>
      </div>
    </div>
  )
}
