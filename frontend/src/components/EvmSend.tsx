import { NetworkLogo, TokenLogo } from './TokenLogo'
/**
 * Sending from the wallet's smart wallet on Ethereum, Base and Monad: the server prepares and pays the
 * gas, this device checks the transaction and its passkey signs. One address on all three.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Button, CopyText, Field, Panel, Segmented, SkeletonPanel } from './ui'
import { SignInPrompt, usePrivate } from './StellarGate'
import { SuccessScreen } from './SuccessScreen'
import { toast } from './Toast'
import { useStore } from '../lib/store'
import { evmWallet, sendEvm, short, type EvmAsset, type EvmNetwork, type EvmPrepared } from '../lib/stellar'

/** `fallback`: shown where this server has EVM sending switched off. */
export function EvmAccount({ fallback }: { fallback: ReactNode }) {
  const [networks, setNetworks] = useState<EvmNetwork[] | null>(null)
  useEffect(() => {
    evmWallet.config().then((c) => setNetworks(c.enabled ? (c.networks ?? []) : []), () => setNetworks([]))
  }, [])
  if (!networks) return <SkeletonPanel rows={2} />
  if (!networks.length) return fallback
  return <Send networks={networks} />
}

function Send({ networks }: { networks: EvmNetwork[] }) {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const wallet = useStore((s) => s.stellar!.address)
  const home = usePrivate((a) => evmWallet.home(a))
  const [netId, setNetId] = useState(networks[0]!.id)
  const [asset, setAsset] = useState<EvmAsset>('USDC')
  // Until the person picks a network themselves, start on the one that holds the money.
  const [picked, setPicked] = useState(false)
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [review, setReview] = useState<EvmPrepared | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<{ amount: string; symbol: string; to: string; network: string; explorer: string } | null>(null)
  const net = networks.find((n) => n.id === netId)!
  const symbol = asset === 'native' ? net.native : 'USDC'
  const balance = home.data?.networks.find((n) => n.id === netId)?.balances?.[symbol]
  const valid = /^0x[0-9a-fA-F]{40}$/.test(to.trim())
  const held = (id: string, sym: string) => Number(home.data?.networks.find((n) => n.id === id)?.balances?.[sym] ?? 0)
  useEffect(() => {
    if (picked || !home.data) return
    const sym = asset === 'native' ? null : 'USDC'
    if (!sym) return
    const best = [...networks].sort((a, b) => held(b.id, sym) - held(a.id, sym))[0]
    if (best && held(best.id, sym) > held(netId, sym)) setNetId(best.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home.data, picked, asset])
  const have = Number(balance ?? 0)
  const want = Number(amount) || 0
  const lacking = balance !== undefined && want > have
  // Where else the same coin is, so a shortfall says what to do instead of just failing.
  const elsewhere = networks.filter((n) => n.id !== netId && held(n.id, symbol) > 0).map((n) => `${held(n.id, symbol)} ${symbol} on ${n.name}`)
  // Anything edited makes the review stale.
  const edit = <T,>(set: (v: T) => void) => (v: T) => (set(v), setReview(null))

  async function prepare() {
    if (!rec) return
    setBusy(true)
    try {
      setReview(await evmWallet.prepare({ wallet, publicKey: rec.publicKey, network: netId, to: to.trim(), asset, amount }))
    } catch (e) {
      toast.error('Cannot send', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function confirm() {
    setBusy(true)
    try {
      const r = await sendEvm(review!, { network: net, to: to.trim(), asset, amount })
      setSent({ amount, symbol, to: to.trim(), network: net.name, explorer: r.explorer })
      setReview(null)
      setTo('')
      setAmount('')
      home.reload()
    } catch (e) {
      toast.error('Not sent', (e as Error).message)
      setReview(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel className="lg:col-span-3" label="Ethereum, Base and Monad">
      {sent && <SuccessScreen verb="Sent" big={`${sent.amount} ${sent.symbol}`} sub={`on ${sent.network}`} chip={{ label: 'To', name: short(sent.to), seed: sent.to }} footer="Confirmed on chain" onDone={() => setSent(null)} />}
      {home.needsSignIn ? (
        <SignInPrompt onSignIn={home.signIn} what="your Ethereum, Base and Monad wallet" />
      ) : (
        <div className="space-y-4 p-5 text-sm">
          {home.data && <CopyText value={home.data.address} />}
          {home.error && <p className="text-bad">{home.error}</p>}
          <Segmented value={netId} options={networks.map((n) => ({ value: n.id, label: n.name, icon: <NetworkLogo network={n.name} className="size-4" /> }))} onChange={(v) => (setPicked(true), edit(setNetId)(v))} />
          <Segmented value={asset} options={[{ value: 'USDC', label: 'USDC', icon: <TokenLogo symbol="USDC" className="size-4" /> }, { value: 'native', label: net.native, icon: <TokenLogo symbol={net.native} className="size-4" /> }]} onChange={edit(setAsset)} />
          <p className="text-xs text-dim">
            Balance on {net.name}: {balance ?? '…'} {symbol}
            {balance !== undefined && have > 0 && (
              <button type="button" className="ml-2 font-medium text-acid-ink" onClick={() => edit(setAmount)(String(have))}>
                Max
              </button>
            )}
          </p>
          {lacking && (
            <p role="alert" className="text-xs text-bad">
              You have {have} {symbol} on {net.name}, not {amount}.
              {elsewhere.length > 0 ? ` You also have ${elsewhere.join(' and ')}. Klyro cannot move it between networks yet: send on that network, or lower the amount.` : ''}
            </p>
          )}
          <Field label="To" placeholder="0x…" value={to} onChange={(e) => edit(setTo)(e.target.value.trim())} />
          <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => edit(setAmount)(e.target.value.replace(/[^\d.]/g, ''))} suffix={symbol} />
          {review ? (
            <div className="space-y-2 rounded-xl border border-line p-3">
              <p className="font-medium">{review.preview.title}</p>
              <p className="text-dim">{review.preview.summary}</p>
              <p className="font-mono text-xs break-all">{to}</p>
              {review.preview.risks.map((r) => (
                <p key={r.code} className={r.level === 'block' ? 'text-bad' : 'text-warn'}>
                  {r.title}: {r.explain}
                </p>
              ))}
              <p className="text-xs text-warn">Your Klyro spending limits and lock do not apply on {net.name}.</p>
              <div className="flex gap-2">
                <Button variant="quiet" disabled={busy} onClick={() => setReview(null)}>
                  Cancel
                </Button>
                <Button variant="primary" className="flex-1" disabled={busy || review.blocked} onClick={confirm}>
                  {busy && <Loader2 className="size-4 animate-spin" />}
                  {review.blocked ? 'Blocked' : 'Confirm with passkey'}
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="primary" className="w-full" disabled={busy || !rec || rec.kind === 'browser' || !valid || !(Number(amount) > 0) || lacking} onClick={prepare}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              Review send
            </Button>
          )}
          {rec?.kind === 'browser' && <p className="text-xs text-dim">Sending here needs a passkey. This device uses a browser key.</p>}
        </div>
      )}
    </Panel>
  )
}
