import { useState, type FormEvent } from 'react'
import { market } from '../lib/stellar'
import { fmtNgn, useNgnRate } from '../lib/worth'
import { SellCheckCard } from '../pages/app/Solana'
import { Button, Field, Panel } from './ui'

/** Before buying a Solana token: put this much naira in, and how much could really come out? */
export function BuyCheck() {
  const rate = useNgnRate()
  const [mint, setMint] = useState('')
  const [spend, setSpend] = useState('50000')
  const [asked, setAsked] = useState<{ mint: string; amount: number } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function check(e: FormEvent) {
    e.preventDefault()
    const m = mint.trim()
    setAsked(null)
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m)) return setError('That is not a Solana token address.')
    if (!rate || !(Number(spend) > 0)) return setError(rate ? 'Enter an amount in naira.' : 'The naira rate is still loading.')
    setError('')
    setBusy(true)
    try {
      // The listed value of one token is its price.
      const one = await market.sellCheck(m, 1)
      setAsked({ mint: m, amount: Number(spend) / rate / one.paperUsd })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel label="Before you buy a token" className="xl:col-span-2">
      <form onSubmit={check} className="flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
        <Field className="min-w-0 flex-1" label="Solana token address" value={mint} onChange={(e) => (setMint(e.target.value), setAsked(null))} autoComplete="off" spellCheck={false} />
        <Field label="Naira you would put in" inputMode="numeric" value={spend} onChange={(e) => (setSpend(e.target.value.replace(/[^\d.]/g, '')), setAsked(null))} />
        <Button type="submit" disabled={busy}>{busy ? 'Checking…' : 'What could I get out?'}</Button>
      </form>
      {error && <p role="alert" className="px-5 pb-4 text-sm text-bad">{error}</p>}
      {asked && rate && <SellCheckCard key={asked.mint} token={{ ...asked, symbol: asked.mint.slice(0, 4) }} money={(n) => fmtNgn(n * rate)} what="if you bought and sold it straight back" />}
    </Panel>
  )
}
