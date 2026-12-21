/**
 * "Move all to USDC" on the Tokens page: swaps the wallet's XLM (Stellar, Soroswap) and SUI (Sui, DeepBook)
 * into USDC on the same chain. Each swap is quoted and shown first, then approved with the passkey on its
 * own review, one chain at a time. A little of each coin is kept for fees.
 */
import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { Button, Panel, cx } from './ui'
import { TokenLogo } from './TokenLogo'
import { SuiSend, useSuiHome } from './SuiSend'
import { useWalletBalances } from './StarknetState'
import { reviewStellar } from './StellarReview'
import { toast } from './Toast'
import { maxSpend } from '../lib/max'
import { stellarSwap, sui } from '../lib/stellar'

const SLIPPAGE_BPS = 50
/** Below this much of a coin, a swap costs more than it is worth: left alone. */
const DUST: Record<Coin, number> = { XLM: 1, SUI: 0.1 }

type Coin = 'XLM' | 'SUI'
interface Leg {
  coin: Coin
  network: string
  amount: string
}
interface Quote {
  amountOut: string
  minOut: string
  fee: string
  feeBps: number
  deadline?: number
}

/** A whole number of stroops as a plain decimal string ("12.5", never "1e-7"). */
const plain = (n: number) => (Math.floor(n * 1e7) / 1e7).toFixed(7).replace(/\.?0+$/, '')

/** What can be moved: XLM on Stellar, and SUI on Sui when Klyro swaps there (mainnet) and this device can sign. */
export function useToUsdc() {
  const { byNetwork, reload } = useWalletBalances()
  const { home, reload: reloadSui } = useSuiHome()
  const [suiNet, setSuiNet] = useState('')
  useEffect(() => {
    sui.config().then((c) => setSuiNet(c.enabled ? (c.network ?? '') : ''), () => {})
  }, [])
  const legs: Leg[] = []
  const xlm = Number(maxSpend(String(byNetwork.stellar?.XLM ?? '0'), 'XLM'))
  if (xlm >= DUST.XLM) legs.push({ coin: 'XLM', network: 'Stellar', amount: plain(xlm) })
  if (suiNet === 'mainnet' && home?.canSend) {
    const s = Number(maxSpend(String(home.balances.SUI ?? '0'), 'SUI'))
    if (s >= DUST.SUI) legs.push({ coin: 'SUI', network: 'Sui', amount: plain(s) })
  }
  return { legs, reload: () => (reload(), reloadSui()) }
}

const quoteFor = async (l: Leg): Promise<Quote> =>
  l.coin === 'XLM' ? stellarSwap.quote('XLM', 'USDC', l.amount, SLIPPAGE_BPS) : sui.swapQuote('SUI', l.amount, SLIPPAGE_BPS)

const fmt = (s: string) => Number(s).toLocaleString(undefined, { maximumFractionDigits: 4 })

export function AllToUsdc({ legs, reload, onClose, className }: { legs: Leg[]; reload: () => void; onClose: () => void; className?: string }) {
  // Fixed when the panel opens, so a balance refresh after the first swap doesn't change the second.
  const [plan] = useState(legs)
  const [quotes, setQuotes] = useState<Record<string, Quote | string>>({})
  const [done, setDone] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [suiReview, setSuiReview] = useState<{ amount: string; minOut: string } | null>(null)

  useEffect(() => {
    for (const l of plan)
      quoteFor(l).then(
        (q) => setQuotes((s) => ({ ...s, [l.coin]: q })),
        (e: Error) => setQuotes((s) => ({ ...s, [l.coin]: e.message })),
      )
  }, [plan])

  const next = plan.find((l) => !done[l.coin])

  async function swap(l: Leg) {
    setBusy(true)
    try {
      // A fresh quote right before signing, so the minimum reflects the current price.
      const q = await quoteFor(l)
      setQuotes((s) => ({ ...s, [l.coin]: q }))
      if (l.coin === 'SUI') return setSuiReview({ amount: l.amount, minOut: q.minOut })
      const sent = await reviewStellar({ type: 'swap', from: 'XLM', to: 'USDC', amount: l.amount, minOut: q.minOut, deadline: q.deadline! })
      if (sent) finish(l, q.minOut)
    } catch (e) {
      toast.error('Not swapped', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  function finish(l: Leg, minOut: string) {
    setDone((d) => ({ ...d, [l.coin]: true }))
    toast.success('Swap successful', `You swapped ${fmt(l.amount)} ${l.coin} to at least ${fmt(minOut)} USDC`)
    reload()
  }

  const total = plan.reduce((a, l) => {
    const q = quotes[l.coin]
    return a + (typeof q === 'object' ? Number(q.amountOut) : 0)
  }, 0)

  return (
    <Panel className={className} label="Move all to USDC">
      <div className="p-5">
        {plan.length === 0 ? (
          <p className="text-sm text-dim">Nothing to move: your XLM and SUI are already in USDC, or too little to be worth a swap.</p>
        ) : (
          <>
            <p className="text-sm text-dim">
              Each coin is swapped into USDC on its own network. You approve each swap with your fingerprint or face after seeing its review. A little of each coin stays behind for fees.
            </p>
            <ul className="mt-4 divide-y divide-line rounded-2xl border border-line">
              {plan.map((l) => {
                const q = quotes[l.coin]
                return (
                  <li key={l.coin} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2.5">
                      <TokenLogo symbol={l.coin} className="size-7" />
                      <span className="min-w-0">
                        <span className="block font-medium tabular-nums">
                          {fmt(l.amount)} {l.coin} → USDC
                        </span>
                        <span className={cx('block text-xs', typeof q === 'string' ? 'text-bad' : 'text-dim')}>
                          {typeof q === 'string'
                            ? q
                            : q
                              ? `About ${fmt(q.amountOut)} USDC, at least ${fmt(q.minOut)}. Klyro fee ${fmt(q.fee)} ${l.coin} (${q.feeBps / 100}%). On ${l.network}.`
                              : 'Getting a price…'}
                        </span>
                      </span>
                    </span>
                    {done[l.coin] ? (
                      <span className="flex shrink-0 items-center gap-1 text-xs text-mint">
                        <Check className="size-3.5" /> Swapped
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {total > 0 && <p className="mt-3 text-sm tabular-nums">About {fmt(String(total))} USDC in all, before network fees.</p>}
            {suiReview && (
              <div className="mt-4">
                <SuiSend
                  swap={{ minOut: suiReview.minOut }}
                  to=""
                  asset="SUI"
                  amount={suiReview.amount}
                  onCancel={() => setSuiReview(null)}
                  onSent={() => {
                    setSuiReview(null)
                    finish(plan.find((l) => l.coin === 'SUI')!, suiReview.minOut)
                  }}
                />
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {next && !suiReview && (
                <Button variant="primary" disabled={busy} why={typeof quotes[next.coin] === 'string' ? (quotes[next.coin] as string) : null} onClick={() => swap(next)}>
                  {busy ? 'Working…' : `Review ${next.coin} swap${plan.length > 1 ? ` (${plan.indexOf(next) + 1} of ${plan.length})` : ''}`}
                </Button>
              )}
              <Button onClick={onClose}>{next ? 'Cancel' : 'Done'}</Button>
            </div>
          </>
        )}
        <p className="mt-3 text-xs text-dim">Coins on other chains and watched wallets are not moved. Use Swap for those.</p>
      </div>
    </Panel>
  )
}
