/** Bringing GNOT from a Solana wallet to Gno over Gno's official bridge. The Solana wallet signs; the server follows it. */
import { Approx } from './Money'
import { useCallback, useEffect, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { gnotText, isGnoAddress, toUgnot } from '../lib/gnoChain'
import { gnoArrivals, gnoBridge, myAddress, short, type GnoArrival } from '../lib/stellar'
import type { SolWallet } from '../lib/solanaProviders'
import { SolanaWalletPicker } from './SolanaWalletPicker'
import { Spin } from './Spin'
import { toast } from './Toast'
import { TokenLogo } from './TokenLogo'
import { Button, CopyText, Field, Panel } from './ui'

const STATUS: Record<GnoArrival['status'], string> = { signing: 'Waiting for your wallet', bridging: 'On its way to Gno', arrived: 'Arrived on Gno', expired: 'Not sent', attention: 'Held by the bridge' }
const said = (e: unknown) => {
  const m = e instanceof Error ? e.message : ''
  return /reject|denied|cancel|declin/i.test(m) ? 'You closed the wallet before sending. Nothing was sent.' : m || 'That did not work.'
}

export function GnoArrive({ gnoAddress, arrived }: { gnoAddress: string; arrived?: () => void }) {
  const wallet = myAddress()
  const [enabled, setEnabled] = useState(false)
  const [items, setItems] = useState<GnoArrival[]>([])
  const [picking, setPicking] = useState(false)
  const [sol, setSol] = useState<{ address: string; wallet: SolWallet } | null>(null)
  const [quote, setQuote] = useState<{ held: string; fee: string; open: boolean } | null>(null)
  const [to, setTo] = useState(gnoAddress)
  const [amount, setAmount] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    if (!wallet) return
    gnoArrivals.list(wallet).then(
      (r) =>
        setItems((old) => {
          if (r.items.some((i) => i.status === 'arrived' && old.some((o) => o.id === i.id && o.status !== 'arrived'))) arrived?.()
          return r.items
        }),
      () => {},
    )
  }, [wallet, arrived])
  useEffect(() => {
    gnoBridge.config().then((c) => setEnabled(c.enabled), () => {})
    load()
    const t = setInterval(() => !document.hidden && load(), 20_000)
    return () => clearInterval(t)
  }, [load])

  if (!wallet || (!enabled && !items.length)) return null

  const pick = async (address: string, w: SolWallet) => {
    setPicking(false)
    setSol({ address, wallet: w })
    setQuote(null)
    setError('')
    try {
      setQuote(await gnoArrivals.quote(address))
    } catch (e) {
      setError(said(e))
    }
  }
  const ugnot = toUgnot(amount)
  const check = () => {
    if (!quote) return
    const fee = Number(quote.fee)
    if (!isGnoAddress(to.trim())) return setError('That is not a valid Gno address.')
    if (!ugnot) return setError('Enter an amount, with at most 6 decimals.')
    if (ugnot <= fee * 2) return setError(`Send more than ${gnotText(fee * 2)} GNOT: the bridge keeps ${gnotText(fee)} of it.`)
    if (ugnot > Number(quote.held)) return setError('That is more than the Solana wallet holds.')
    setError('')
    setReviewing(true)
  }
  const send = async () => {
    if (!sol || !ugnot) return
    setBusy(true)
    setError('')
    try {
      const p = await gnoArrivals.prepare(wallet, { sender: sol.address, recipient: to.trim(), ugnot: String(ugnot) })
      await sol.wallet.send!(Uint8Array.from(atob(p.tx), (c) => c.charCodeAt(0)), sol.address)
      toast.success('GNOT sent to the bridge', 'It usually arrives on Gno within minutes.')
      setAmount('')
      setReviewing(false)
    } catch (e) {
      setError(said(e))
    } finally {
      // Also after a lost answer: the server sees on Solana whether it was sent.
      load()
      setBusy(false)
    }
  }

  return (
    <Panel label="Bring GNOT from Solana">
      <div className="space-y-4 p-5">
        {enabled && (
          <>
            <p className="flex items-center gap-2 text-sm"><TokenLogo symbol="SOL" className="size-6" /> Solana <ArrowRight className="size-4 text-dim" /> <TokenLogo symbol="GNOT" className="size-6" /> Gno</p>
            {!sol ? (
              <>
                <p className="text-sm text-dim">For GNOT already in a Solana wallet such as Phantom. Your wallet signs, and needs a little SOL for fees.</p>
                <Button className="w-full" onClick={() => setPicking(true)}>Connect Solana wallet</Button>
              </>
            ) : reviewing && quote && ugnot ? (
              <>
                <dl className="space-y-3 text-sm">
                  {[
                    ['From, on Solana', sol.address],
                    ['To, on Gno', to.trim()],
                    ['You send', `${gnotText(ugnot)} GNOT`],
                    ['Arrives', `${gnotText(ugnot - Number(quote.fee))} GNOT, after the bridge's fee of ${gnotText(Number(quote.fee))} GNOT`],
                    ['Before you confirm', 'This cannot be undone. The bridge is run by Gno, not Klyro, and is still in its testing phase.'],
                  ].map(([k, v]) => (
                    <div key={k}><dt className="micro">{k}</dt><dd className="break-all">{v}</dd></div>
                  ))}
                </dl>
                <Button variant="primary" className="w-full" disabled={busy} onClick={send}>{busy ? <><Spin className="size-4" /> Check your wallet…</> : `Confirm in ${sol.wallet.name}`}</Button>
                <Button className="w-full" disabled={busy} onClick={() => setReviewing(false)}>Cancel</Button>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>{short(sol.address)} holds {quote ? `${gnotText(Number(quote.held))} GNOT` : '…'}</span>
                  <button type="button" className="underline underline-offset-4" onClick={() => setPicking(true)}>Change wallet</button>
                </div>
                {quote && !quote.open ? (
                  <p role="status" className="text-sm text-warn">The bridge is not paying out on Gno right now. Try again later.</p>
                ) : (
                  <>
                    <Field label="To Gno address" placeholder="g1…" value={to} onChange={(e) => setTo(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
                    <Field label="Amount (GNOT)" placeholder="20" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                    <Approx amount={amount} symbol="GNOT" />
                    <Button className="w-full" onClick={check} disabled={!quote || !amount || !to}>Review</Button>
                  </>
                )}
              </>
            )}
            {error && <p role="alert" className="text-sm text-bad">{error}</p>}
          </>
        )}
        {items.length > 0 && (
          <ul className="divide-y divide-line">
            {items.map((i) => (
              <li key={i.id} className="space-y-1 py-3 text-sm">
                <p className="flex items-center gap-2 font-medium"><TokenLogo symbol="GNOT" className="size-5" /> {gnotText(Number(i.amount))} GNOT <span className="text-dim">{STATUS[i.status]}</span></p>
                {i.error && <p className="text-dim">{i.error}</p>}
                {i.messageId && <CopyText value={i.messageId} display="Copy bridge id" />}
              </li>
            ))}
          </ul>
        )}
      </div>
      {picking && <SolanaWalletPicker signing onClose={() => setPicking(false)} onPick={(a, w) => void pick(a, w)} />}
    </Panel>
  )
}
