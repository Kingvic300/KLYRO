/**
 * The developer's prepaid balance: what's left, how to top up (USDC to Klyro's deposit account with
 * this developer's memo, or straight from their Klyro wallet), and this month's calls per app.
 */
import { useState } from 'react'
import { AlertTriangle, ArrowDownToLine, Wallet } from 'lucide-react'
import { usePrivate } from '../../components/StellarGate'
import { reviewStellar } from '../../components/StellarReview'
import { Button, CopyText, Field, Panel, SkeletonPanel, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { developer } from '../../lib/stellar'

const usd = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`

export function Billing() {
  const b = usePrivate((a) => developer.billing(a))
  const [amount, setAmount] = useState('10')
  const [busy, setBusy] = useState(false)
  if (!b.data) return <SkeletonPanel rows={3} />
  const d = b.data
  const over = d.apps.filter((a) => a.callsThisMonth >= d.pricing.freeCallsPerMonth)
  const empty = d.balanceUsd < d.pricing.usdPerCall

  const topUp = async () => {
    if (!d.topUp) return
    setBusy(true)
    try {
      const sent = await reviewStellar({ type: 'transfer', asset: 'USDC', to: d.topUp.muxed, amount })
      if (sent) toast.success('Top-up sent', 'Your balance updates within a minute.')
      setTimeout(b.reload, 20_000)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <Panel label="Balance" aside={<Wallet className="size-3.5 text-dim" />}>
        <div className="space-y-4 p-6">
          <p className={cx('font-display text-5xl font-semibold tabular-nums', d.balanceUsd < 0 && 'text-bad')}>{usd(d.balanceUsd)}</p>
          <p className="text-sm text-dim">
            Each app gets {d.pricing.freeCallsPerMonth} free API calls a month. After that, ${d.pricing.usdPer1kCalls} per 1,000 calls, and {d.pricing.paymentFeeBps / 100}% of payments Klyro users make to your apps, taken from this balance.
          </p>
          {empty && over.length > 0 && (
            <p className="flex gap-2 rounded-xl bg-bad/10 px-3 py-2.5 text-sm text-bad">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {over.map((a) => a.name).join(', ')} {over.length === 1 ? 'has' : 'have'} used the free calls and the API is paused. Top up to continue.
            </p>
          )}
          <ul className="divide-y divide-line rounded-xl border border-line text-sm">
            {d.apps.length === 0 && <li className="px-4 py-3 text-dim">No apps yet.</li>}
            {d.apps.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="truncate">{a.name}</span>
                <span className="font-mono text-xs text-dim">
                  {a.callsThisMonth.toLocaleString()} / {d.pricing.freeCallsPerMonth} free
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Panel>
      <Panel label="Top up" aside={<ArrowDownToLine className="size-3.5 text-dim" />}>
        {!d.topUp ? (
          <p className="p-6 text-sm text-dim">Top-ups are not set up on this server yet.</p>
        ) : (
          <div className="grid gap-6 p-6 lg:grid-cols-2">
            <div className="space-y-3">
              <p className="text-sm font-medium">From your Klyro wallet</p>
              <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="USDC" />
              <Button variant="primary" className="w-full" disabled={busy || !(Number(amount) >= 1)} onClick={topUp}>
                Top up {amount || 0} USDC
              </Button>
            </div>
            <div className="space-y-2 text-sm">
              <p className="font-medium">From an exchange or any Stellar wallet</p>
              <p className="text-dim">Send USDC on Stellar to this address with this memo. Without the memo it can't be credited.</p>
              <div className="space-y-1.5 rounded-xl bg-raise p-3">
                <p className="text-xs text-dim">Address</p>
                <CopyText value={d.topUp.address} className="break-all font-mono text-xs" />
                <p className="pt-1 text-xs text-dim">Memo (ID)</p>
                <CopyText value={d.topUp.memo} className="font-mono text-sm" />
              </div>
              <p className="text-xs text-dim">USDC only. Other assets are not credited.</p>
            </div>
            {d.topups.length > 0 && (
              <div className="lg:col-span-2">
                <p className="micro mb-2">Recent top-ups</p>
                <ul className="space-y-1 text-sm">
                  {d.topups.slice(0, 5).map((t) => (
                    <li key={t.tx} className="flex justify-between gap-3">
                      <span className="font-mono">+{usd(t.usd)}</span>
                      <span className="text-xs text-dim">{new Date(t.at).toLocaleString()}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Panel>
    </div>
  )
}
