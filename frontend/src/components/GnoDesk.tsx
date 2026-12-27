/** Buying GNOT with USDC and selling it back, with Klyro as the other side. */
import { Approx } from './Money'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { FEE, gnoPayOrder, gnotText, toUgnot } from '../lib/gnoChain'
import { GNO } from '../lib/gno'
import { ensureSignedIn, gnoDesk, myAddress, type GnoDeskConfig, type GnoOrder } from '../lib/stellar'
import type { Pending } from '../pages/app/Gno'
import { Spin } from './Spin'
import { reviewStellar } from './StellarReview'
import { toast } from './Toast'
import { TokenLogo } from './TokenLogo'
import { Button, Field, Panel } from './ui'

const STATUS: Record<GnoOrder['status'], string> = {
  awaiting: 'Not paid yet', confirming: 'Confirming on Gno', paid: 'Sending your GNOT', received: 'Sending your USDC', sending: 'Sending GNOT', refunding: 'Sending your USDC back', returning: 'Sending your GNOT back',
  done: 'Done', refunded: 'USDC returned', returned: 'GNOT returned', cancelled: 'Cancelled', expired: 'Price ended', failed: 'Not completed', attention: 'Klyro is checking this',
}
/** Deposits signed here that the server has not been told of yet: [order, hash]. */
const key = (wallet: string) => `klyro.gno.desk.${wallet}`
const untold = (wallet: string): [string, string][] => {
  try {
    return JSON.parse(localStorage.getItem(key(wallet)) ?? '[]') as [string, string][]
  } catch {
    return []
  }
}
const keep = (wallet: string, list: [string, string][]) => {
  try {
    localStorage.setItem(key(wallet), JSON.stringify(list))
  } catch {
    /* storage blocked: the request right after the send still tells the server */
  }
}

export function GnoDesk({ address, balance, canSign, review, changed }: { address: string; balance: number | null; canSign: boolean; review: (p: Pending) => void; changed: () => void }) {
  const wallet = myAddress()
  const [config, setConfig] = useState<GnoDeskConfig | null>(null)
  const [items, setItems] = useState<GnoOrder[]>([])
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const telling = useRef(false)

  const load = useCallback(async () => {
    if (!wallet || telling.current) return
    telling.current = true
    try {
      for (const [id, hash] of untold(wallet)) {
        await gnoDesk.deposited(wallet, id, hash)
        keep(wallet, untold(wallet).filter((x) => x[1] !== hash))
      }
      setItems((await gnoDesk.list(wallet)).items)
    } catch {
      /* tried again on the next pass */
    } finally {
      telling.current = false
    }
  }, [wallet])
  const open = items.some((i) => ['awaiting', 'confirming', 'paid', 'received', 'sending', 'refunding', 'returning'].includes(i.status))
  useEffect(() => {
    const read = () => void (gnoDesk.config().then(setConfig, () => {}), load())
    read()
    const t = setInterval(() => !document.hidden && read(), open ? 5_000 : 30_000)
    return () => clearInterval(t)
  }, [load, open])
  // What just finished moved GNOT.
  useEffect(() => changed(), [open, changed])

  if (!wallet || (!config?.enabled && !items.length)) return null
  const live = config?.enabled && config.price !== null ? config : null
  const max = live ? Number(side === 'buy' ? live.buyMaxUsdc : live.sellMaxUsdc) : 0
  const rate = live ? live.price * (side === 'buy' ? 1 + live.spreadBps / 10_000 : 1 - live.spreadBps / 10_000) : 0
  const n = Number(amount)
  const about = live && n > 0 ? (side === 'buy' ? `About ${(n / rate).toFixed(2)} GNOT` : `About ${(n * rate).toFixed(2)} USDC`) : ''

  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const ugnot = side === 'sell' ? toUgnot(amount) : null
      if (side === 'sell' && !ugnot) throw new Error('Enter an amount, with at most 6 decimals.')
      if (ugnot && balance !== null && ugnot + FEE.send > balance) throw new Error('The amount plus the network fee is more than you have.')
      await ensureSignedIn()
      const o = await gnoDesk.order(wallet, { side, amount: amount.trim(), gnoAddress: address })
      const cancel = () => void gnoDesk.cancel(wallet, o.order.id).then(load, () => {})
      if (o.action) {
        const sent = await reviewStellar(o.action, { requestId: o.requestId })
        if (!sent) return cancel()
        setAmount('')
        toast.success('Paid', `${o.order.gnot} GNOT is on its way to your Gno wallet.`)
      } else if (o.deposit) {
        const { address: to, memo } = o.deposit
        const units = Number(o.deposit.ugnot)
        review({
          title: `Sell ${o.order.gnot} GNOT`,
          lines: [['You get', `${o.order.usdc} USDC in your Klyro account`], ['To Klyro', to], ['Network fee', `${gnotText(FEE.send)} GNOT`], ['Price held until', new Date(o.order.expiresAt).toLocaleTimeString(undefined, { timeStyle: 'short' })], ['Note', 'This cannot be undone once confirmed.']],
          cancel,
          run: async (k) => {
            if (Date.now() > Date.parse(o.order.expiresAt)) throw new Error('The price has ended. Cancel and start again. Nothing was sent.')
            try {
              await gnoPayOrder(GNO, k, to, units, memo, (hash) => keep(wallet, [...untold(wallet), [memo, hash]]))
            } finally {
              // Also after a lost answer: the server finds out on Gno whether it went through.
              void load()
            }
            setAmount('')
            toast.success('GNOT sent', `${o.order.usdc} USDC is on its way to your account.`)
          },
        })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.')
    } finally {
      setBusy(false)
      void load()
    }
  }

  return (
    <Panel label="Buy and sell GNOT">
      <div className="space-y-4 p-5">
        {config?.enabled && (
          <>
            <div role="group" aria-label="Buy or sell" className="grid grid-cols-2 gap-1 rounded-full bg-raise p-1">
              {(['buy', 'sell'] as const).map((s) => (
                <button key={s} type="button" aria-pressed={side === s} onClick={() => { setSide(s); setAmount(''); setError('') }} className={`h-10 rounded-full text-sm font-medium capitalize ${side === s ? 'bg-panel shadow-sm' : 'text-dim'}`}>{s}</button>
              ))}
            </div>
            {!live ? (
              <p role="status" className="text-sm text-dim">{'reason' in config ? config.reason : 'Reading the price…'}</p>
            ) : max < Number(live.minUsdc) ? (
              <p role="status" className="text-sm text-dim">{side === 'buy' ? 'Klyro has no GNOT to sell right now.' : 'Klyro is not buying GNOT right now.'}</p>
            ) : side === 'sell' && !canSign ? (
              <p className="text-sm text-dim">Open Klyro on your phone to sell.</p>
            ) : (
              <>
                <Field label={side === 'buy' ? 'You pay (USDC)' : 'You sell (GNOT)'} placeholder={side === 'buy' ? '10' : '100'} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                <Approx amount={amount} symbol={side === 'buy' ? 'USDC' : 'GNOT'} />
                <p className="flex flex-wrap items-center gap-x-2 text-sm"><TokenLogo symbol={side === 'buy' ? 'GNOT' : 'USDC'} className="size-5" /> <span className="tabular-nums">{about || `1 GNOT = ${rate.toFixed(4)} USDC`}</span></p>
                <p className="text-sm text-dim">Market price {live.price.toFixed(4)} USDC. Klyro's price is {live.spreadBps / 100}% {side === 'buy' ? 'above' : 'below'} it. Up to {max} USDC at a time.</p>
                <Button variant="primary" className="w-full" onClick={start} disabled={busy || !(n > 0)}>{busy ? <><Spin className="size-4" /> One moment…</> : side === 'buy' ? 'Review purchase' : 'Review sale'}</Button>
                <p className="text-sm text-dim">
                  {side === 'buy' ? <>No USDC yet? <Link to="/app/buy" className="underline underline-offset-4">Buy it with naira</Link> first.</> : <>Then <Link to="/app/cash-out" className="underline underline-offset-4">cash out USDC to naira</Link>.</>}
                </p>
              </>
            )}
            {error && <p role="alert" className="text-sm text-bad">{error}</p>}
          </>
        )}
        {items.length > 0 && (
          <ul className="divide-y divide-line">
            {items.slice(0, 6).map((i) => (
              <li key={i.id} className="space-y-1 py-3 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium"><TokenLogo symbol="GNOT" className="size-5" /> {i.side === 'buy' ? 'Buy' : 'Sell'} {i.gnot} GNOT for {i.usdc} USDC <span className={i.status === 'failed' ? 'text-bad' : 'text-dim'}>{STATUS[i.status]}</span></p>
                {i.error && <p className="text-dim">{i.error}</p>}
                {i.status === 'awaiting' && <button type="button" className="underline underline-offset-4" onClick={() => void gnoDesk.cancel(wallet, i.id).then(load, () => {})}>Cancel order</button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
}
