/**
 * GNOT on Gno.land to USDC on Solana, inside Swap. The Gno key signs the bridge send on the phone; the person's Solana
 * wallet signs the swap, on any device. The server reads both chains, so closing the page loses nothing.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDown, ArrowUpRight, Check, X } from 'lucide-react'
import { btcDevice } from '../lib/btc'
import { GNO, gnoKey } from '../lib/gno'
import { BRIDGE_DEPOSIT, bridgeToSolana, FEE, gnoAddressOf, gnoBalance, gnotText, isSolanaWallet, toUgnot } from '../lib/gnoChain'
import { useMyGnoAddress } from '../lib/gnoLite'
import { explainPasskeyError } from '../lib/passkey'
import type { SolWallet } from '../lib/solanaProviders'
import { addMySolana, useMySolana } from '../lib/solanaWallet'
import { gnoSwap, myAddress, short, type GnoSwap as Swap, type GnoSwapQuote } from '../lib/stellar'
import { useStore } from '../lib/store'
import { Side } from '../pages/app/Swap'
import { SolanaWalletPicker } from './SolanaWalletPicker'
import { Spin } from './Spin'
import { toast } from './Toast'
import { TokenLogo } from './TokenLogo'
import { Button, cx, Field, Panel, Segmented, Skeleton } from './ui'

const usd = (units: string) => (Number(units) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const why = (e: unknown) => {
  if (e instanceof Error && ['NotAllowedError', 'AbortError'].includes(e.name)) return explainPasskeyError(e).title
  const m = e instanceof Error ? e.message : ''
  return /reject|denied|declin|user cancel/i.test(m) ? 'You closed the wallet before sending. Nothing was sent.' : m || 'That did not work.'
}
/** Sends signed here that the server has not confirmed it follows yet. */
const unsavedKey = (wallet: string) => `klyro.gno.swaps.${wallet}`
const unsaved = (wallet: string): string[] => {
  try {
    return JSON.parse(localStorage.getItem(unsavedKey(wallet)) ?? '[]') as string[]
  } catch {
    return []
  }
}
const keep = (wallet: string, hashes: string[]) => {
  try {
    localStorage.setItem(unsavedKey(wallet), JSON.stringify(hashes))
  } catch {
    /* storage blocked: the send is still recorded by the request that follows it */
  }
}

export function GnoSwap({ onPick }: { onPick: () => void }) {
  const wallet = myAddress()
  const account = useStore((s) => s.account)!
  const address = useMyGnoAddress()
  const saved = useMySolana()[0] ?? ''
  const [balance, setBalance] = useState<number | null>(null)
  const [amount, setAmount] = useState('100')
  const [slip, setSlip] = useState(100)
  const [to, setTo] = useState(saved)
  const [quote, setQuote] = useState<GnoSwapQuote | null>(null)
  const [error, setError] = useState('')
  const [review, setReview] = useState<GnoSwapQuote | null>(null)
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [items, setItems] = useState<Swap[]>([])
  const saving = useRef(false)
  const device = btcDevice()
  const ugnot = toUgnot(amount)

  const load = useCallback(async () => {
    if (address) gnoBalance(GNO, address).then(setBalance, () => {})
    if (!wallet || saving.current) return
    saving.current = true
    try {
      for (const hash of unsaved(wallet)) {
        await gnoSwap.start(wallet, hash)
        keep(wallet, unsaved(wallet).filter((h) => h !== hash))
      }
      setItems((await gnoSwap.list(wallet)).items)
    } catch {
      /* tried again on the next pass; what was last read stays on screen */
    } finally {
      saving.current = false
    }
  }, [wallet, address])
  useEffect(() => {
    void load()
    const t = setInterval(() => !document.hidden && void load(), 15_000)
    return () => clearInterval(t)
  }, [load])

  // A quote lasts 30 seconds: read again before it runs out.
  useEffect(() => {
    setQuote(null)
    setReview(null)
    setError('')
    if (!ugnot) return
    let live = true
    const read = () => gnoSwap.quote(ugnot, slip).then((q) => live && (setQuote(q), setError('')), (e: Error) => live && (setQuote(null), setError(e.message)))
    const first = setTimeout(read, 400)
    const t = setInterval(() => !document.hidden && void read(), 20_000)
    return () => {
      live = false
      clearTimeout(first)
      clearInterval(t)
    }
  }, [ugnot, slip])

  const extra = quote ? quote.bridge.fee + FEE.bridge + BRIDGE_DEPOSIT : 0
  const max = balance !== null && quote ? Math.max(0, balance - extra) : 0
  const dest = to.trim()
  const stop = !ugnot
    ? 'Enter an amount, with at most 6 decimals.'
    : !quote
      ? error || 'Getting a price…'
      : quote.blocks[0]
        ? quote.blocks[0].message
        : !address
          ? 'Make your Gno wallet first, on Receive.'
          : balance !== null && ugnot + extra > balance
            ? `You need up to ${gnotText(ugnot + extra)} GNOT for this, with the fees.`
            : !isSolanaWallet(dest)
              ? 'Add the Solana wallet that gets the USDC.'
              : !device.ok
                ? 'Open Klyro on your phone to sign: your Gno key is made there.'
                : null

  const send = async () => {
    if (!review?.swap || !ugnot || !wallet) return
    setBusy(true)
    setError('')
    let key: Uint8Array | null = null
    try {
      key = await gnoKey(account.passkey)
      if (gnoAddressOf(key) !== address) throw new Error('This fingerprint or face sign-in does not match this Gno address.')
      // The price may have moved since the review: never send on an older one.
      const now = await gnoSwap.quote(ugnot, slip)
      if (!now.ready || !now.swap) throw new Error(`${now.blocks[0]?.message ?? 'This swap cannot run now.'} Nothing was sent.`)
      if (BigInt(now.swap.out) < BigInt(review.swap.minOut)) {
        setReview(now)
        throw new Error('The price dropped. Nothing was sent. Check the new amounts first.')
      }
      await bridgeToSolana(GNO, key, dest, ugnot, review.bridge, (hash) => keep(wallet, [...unsaved(wallet), hash]))
      setReview(null)
      toast.success('GNOT sent to the bridge', 'When it reaches Solana, come back here to swap it for USDC.')
    } catch (e) {
      setError(why(e))
    } finally {
      key?.fill(0)
      // Also after a lost answer: the server finds out on Gno whether it went through.
      void load()
      setBusy(false)
    }
  }

  const fees: [string, string][] = [
    ['Minimum received', quote?.swap ? `${usd(quote.swap.minOut)} USDC, at this price` : '—'],
    ['Bridge fee', quote ? `${gnotText(quote.bridge.fee)} GNOT` : '—'],
    ['Gno network fee', `${gnotText(FEE.bridge)} GNOT, plus a deposit of at most ${gnotText(BRIDGE_DEPOSIT)} GNOT`],
    ['Solana network fee', 'At most 0.01 SOL, from your Solana wallet'],
    ['Exchange fee', quote?.swap ? `Included in the price${quote.swap.via.length ? `, through ${quote.swap.via.join(', ')}` : ''}` : '—'],
    ['Klyro fee', 'None'],
    ['Price impact', quote?.swap ? `${(quote.swap.priceImpact * 100).toFixed(2)}%` : '—'],
    ['Arrives in', "Usually minutes. After a change of Gno's validators, up to 7 days"],
  ]

  return (
    <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="space-y-5">
        <Panel>
          {review?.swap && ugnot ? (
            <div className="space-y-4 p-5 sm:p-7">
              <h2 className="flex items-center gap-2 font-display text-lg font-semibold"><TokenLogo symbol="GNOT" className="size-7" /> Swap {gnotText(ugnot)} GNOT to USDC</h2>
              <dl className="space-y-3 text-sm">
                {([
                  ['You get, about', `${usd(review.swap.out)} USDC. At least ${usd(review.swap.minOut)} at this price.`],
                  ['To your Solana wallet', dest],
                  ['Fees', `${gnotText(review.bridge.fee)} GNOT to the bridge and ${gnotText(FEE.bridge)} GNOT to Gno, on top of the amount`],
                  ['It takes two steps', 'You sign the GNOT send now. When it reaches Solana, your Solana wallet signs the swap to USDC at the price of that moment.'],
                  ['Before you confirm', 'Use a wallet you control, not an exchange address. The send cannot be undone. If the swap cannot be done later, you hold GNOT on Solana. The bridge is run by Gno, not Klyro, and is still in its testing phase.'],
                ] as const).map(([k, v]) => (
                  <div key={k}><dt className="micro">{k}</dt><dd className="[overflow-wrap:anywhere]">{v}</dd></div>
                ))}
              </dl>
              {error && <p role="alert" className="text-sm text-bad">{error}</p>}
              <Button variant="primary" className="h-13 w-full text-base" disabled={busy} onClick={() => void send()}>{busy ? <><Spin className="size-4" /> Working…</> : 'Confirm with fingerprint or face'}</Button>
              <Button className="w-full" disabled={busy} onClick={() => (setReview(null), setError(''))}>Cancel</Button>
            </div>
          ) : (
            <div className="p-5 sm:p-7">
              <Side
                label="You pay, on Gno.land"
                asset="GNOT"
                onPick={onPick}
                balance={balance === null ? undefined : gnotText(balance)}
                onMax={max > 0 ? () => setAmount(gnotText(max)) : undefined}
                value={<input data-amount value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" aria-label="Amount of GNOT" className="w-full min-w-0 bg-transparent font-display text-5xl font-semibold tracking-tight focus:outline-none" />}
              />
              <div className="relative z-10 -my-4 flex justify-center"><span className="grid size-12 place-items-center rounded-full border-4 border-panel bg-acid text-on-acid"><ArrowDown className="size-5" /></span></div>
              <Side
                dark
                label="You receive, on Solana"
                asset="USDC"
                value={<span className={cx('min-w-0 flex-1 truncate font-display text-5xl font-semibold tracking-tight', !quote?.swap && 'text-faint')}>{quote?.swap ? usd(quote.swap.out) : ugnot && !quote && !error ? <Skeleton className="inline-block h-12 w-40 align-middle" /> : '—'}</span>}
              />
              {quote && quote.blocks.length > 0 && (
                <div role="status" className="mt-4 space-y-2 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
                  <p className="font-medium">This swap cannot be done right now. Nothing has been sent.</p>
                  <ul className="list-disc space-y-1 pl-4">{quote.blocks.map((b) => <li key={b.code}>{b.message}</li>)}</ul>
                  <p><Link to="/app/gno" className="underline underline-offset-4">See if Klyro can buy your GNOT</Link> instead. That pays USDC into this wallet, and you can then swap it to USDC on Solana here.</p>
                </div>
              )}
              {error && <p role="alert" className="mt-4 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{error}</p>}
              <div className="mt-4 space-y-2">
                <Field label="Your Solana wallet" placeholder="Solana address" value={to} onChange={(e) => setTo(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
                <button type="button" className="text-sm underline underline-offset-4" onClick={() => setPicking(true)}>Connect a Solana wallet</button>
              </div>
              <Button variant="primary" className="mt-6 h-13 w-full text-base" why={stop} onClick={() => setReview(quote)}>Review swap</Button>
              <p className="mt-3 text-center text-xs text-dim">You sign on Gno with your fingerprint or face, then on Solana with your own wallet. Klyro never holds the money.</p>
            </div>
          )}
        </Panel>
        {items.map((i) => <Progress key={i.id} item={i} slip={slip} reload={load} />)}
      </div>
      <Panel label="Quote">
        <dl className="divide-y divide-line">
          {fees.map(([k, v]) => <div key={k} className="flex items-center justify-between gap-4 px-5 py-3.5"><dt className="shrink-0 text-dim">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}
        </dl>
        <div className="flex items-center justify-between gap-4 border-t border-line px-5 py-3.5">
          <span className="text-dim">Slippage</span>
          <Segmented value={slip} onChange={setSlip} options={[{ value: 50, label: '0.5%' }, { value: 100, label: '1%' }, { value: 300, label: '3%' }]} />
        </div>
      </Panel>
      {picking && <SolanaWalletPicker onClose={() => setPicking(false)} onPick={(a) => (setPicking(false), setTo(a), addMySolana(a))} />}
    </div>
  )
}

const STEPS = ['Gno.land transaction', 'Bridge processing', 'GNOT received on Solana', 'USDC swap', 'USDC delivered']
/** How many steps are finished in each state. */
const DONE: Record<Swap['state'], number> = { gno_submitted: 0, failed: 0, bridge_processing: 1, solana_received: 3, refund_pending: 3, refunded: 3, solana_swap_pending: 3, completed: 5 }
const TITLE: Record<Swap['state'], string> = {
  gno_submitted: 'Confirming on Gno',
  bridge_processing: 'On its way to Solana',
  solana_received: 'Ready to swap to USDC',
  solana_swap_pending: 'Swapping on Solana',
  completed: 'Done',
  failed: 'Not sent',
  refund_pending: 'Going back to Gno',
  refunded: 'Back in your Gno wallet',
}

/** One swap: where it is, proof on both chains, and what the Solana wallet can do next. */
function Progress({ item, slip, reload }: { item: Swap; slip: number; reload: () => Promise<void> }) {
  const wallet = myAddress()!
  const [pick, setPick] = useState<'swap' | 'back' | null>(null)
  const [ready, setReady] = useState<{ title: string; lines: string[]; tx: string; sol: SolWallet } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const done = DONE[item.state]
  const ended = item.state === 'failed' || item.state === 'refunded'

  const prepare = async (kind: 'swap' | 'back', from: string, sol: SolWallet) => {
    setPick(null)
    setError('')
    if (from !== item.recipient) return setError(`This GNOT is in ${short(item.recipient!)}. Connect that wallet.`)
    setBusy(true)
    try {
      if (kind === 'swap') {
        const p = await gnoSwap.swap(wallet, item.id, slip)
        setReady({ title: `Swap to about ${usd(p.out)} USDC`, lines: [`At least ${usd(p.minOut)} USDC, or nothing happens.`, `Price impact ${(p.priceImpact * 100).toFixed(2)}%. Network fee at most 0.01 SOL.`], tx: p.tx, sol })
      } else {
        const p = await gnoSwap.back(wallet, item.id)
        setReady({ title: `Send back ${gnotText(Number(p.ugnot) - Number(p.fee))} GNOT`, lines: [`To your Gno wallet, ${p.recipient}.`, `The bridge keeps ${gnotText(Number(p.fee))} GNOT. Your Solana wallet pays a small network fee.`], tx: p.tx, sol })
      }
    } catch (e) {
      setError(why(e))
    } finally {
      setBusy(false)
    }
  }
  const sign = async () => {
    if (!ready) return
    setBusy(true)
    setError('')
    try {
      await ready.sol.send!(Uint8Array.from(atob(ready.tx), (c) => c.charCodeAt(0)), item.recipient!)
      toast.success('Sent to Solana', 'This page shows when Solana has confirmed it.')
    } catch (e) {
      setError(why(e))
    } finally {
      // Each transaction is for one signing. Whether it went through is read from Solana.
      setReady(null)
      setBusy(false)
      void reload()
    }
  }

  return (
    <Panel label={`${item.ugnot ? `${gnotText(Number(item.ugnot))} GNOT` : 'GNOT'} to USDC`}>
      <div className="space-y-4 p-5">
        <p role="status" className={cx('font-medium', item.state === 'failed' && 'text-bad')}>{TITLE[item.state]}{item.usdc && <>: {usd(item.usdc)} USDC is in your Solana wallet</>}</p>
        <ol className="space-y-2.5 text-sm">
          {STEPS.map((s, n) => (
            <li key={s} className={cx('flex items-center gap-3', n > done && 'text-faint')}>
              <span className={cx('grid size-6 shrink-0 place-items-center rounded-full', n < done ? 'bg-acid text-on-acid' : 'bg-raise')}>
                {n < done ? <Check className="size-3.5" /> : n === done && ended ? <X className="size-3.5" /> : n === done && item.state !== 'solana_received' && item.state !== 'refund_pending' ? <Spin className="size-3.5" /> : <span className="text-xs">{n + 1}</span>}
              </span>
              {s}
            </li>
          ))}
        </ol>
        {item.error && <p className="text-sm text-dim">{item.error}</p>}
        {item.state === 'solana_swap_pending' && !ready && <p className="text-sm text-dim">If you closed your wallet without signing, you can try again in about a minute.</p>}
        {ready ? (
          <div className="space-y-3 rounded-2xl bg-raise p-4 text-sm">
            <p className="font-medium">{ready.title}</p>
            {ready.lines.map((l) => <p key={l} className="[overflow-wrap:anywhere] text-dim">{l}</p>)}
            <Button variant="primary" className="w-full" disabled={busy} onClick={() => void sign()}>{busy ? <><Spin className="size-4" /> Check your wallet…</> : `Confirm in ${ready.sol.name}`}</Button>
            <Button className="w-full" disabled={busy} onClick={() => (setReady(null), void reload())}>Cancel</Button>
          </div>
        ) : (
          item.state === 'solana_received' && (
            <div className="space-y-2">
              <p className="text-sm text-dim">Your GNOT is in {short(item.recipient!)}. Swap it, keep it there, or send it back to Gno.</p>
              <Button variant="primary" className="w-full" disabled={busy} onClick={() => setPick('swap')}>{busy ? <><Spin className="size-4" /> Working…</> : 'Swap to USDC'}</Button>
              <Button className="w-full" disabled={busy} onClick={() => setPick('back')}>Send back to Gno</Button>
            </div>
          )
        )}
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <Out href={`https://gnoscan.io/transactions/details?txhash=${encodeURIComponent(item.gnoTx)}`}>Gno transaction</Out>
          {item.state === 'bridge_processing' && <Out href="https://bridge.gno.world/status">Bridge status</Out>}
          {item.solanaTx ? <Out href={`https://solscan.io/tx/${item.solanaTx}`}>Solana transaction</Out> : done >= 3 && item.recipient && <Out href={`https://solscan.io/account/${item.recipient}`}>Solana wallet</Out>}
        </div>
      </div>
      {pick && <SolanaWalletPicker signing onClose={() => setPick(null)} onPick={(a, w) => void prepare(pick, a, w)} />}
    </Panel>
  )
}
const Out = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">{children} <ArrowUpRight className="size-3.5" /></a>
)
