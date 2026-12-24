/** The developer's prepaid balance: topping it up from the Klyro account or another wallet, past top-ups, and what it pays for. */
import { useState } from 'react'
import { reviewStellar } from '../../components/StellarReview'
import { toast } from '../../components/Toast'
import { NetworkLogo, TokenLogo } from '../../components/TokenLogo'
import { Button, CopyText, Field, Segmented, cx } from '../../components/ui'
import type { DevBilling } from '../../lib/stellar'
import { PageTitle, Setting, plural, usd } from './parts'

export function Balance({ d, onSent }: { d: DevBilling; onSent: () => void }) {
  const cost = d.pricing.usdPerTransaction
  const month = d.apps.reduce((s, a) => s + a.transactionsThisMonth, 0)
  const low = d.balanceUsd < 0
  return (
    <>
      <PageTitle title="Balance">It pays for what your apps do.</PageTitle>
      <div className="grid gap-6 xl:grid-cols-2">
        <section aria-label="Balance now" className="theme-dark flex flex-col rounded-hero bg-panel p-6 text-fg sm:p-10">
          <p className={cx('font-display text-[clamp(3.25rem,6vw,6.5rem)] leading-none font-semibold tracking-tight tabular-nums', low && 'text-bad')}>{usd(d.balanceUsd)}</p>
          <p className="mt-4 max-w-[46ch] text-lg text-dim">{low ? 'New payments are paused until you top up. Lookups still work.' : d.balanceUsd >= cost ? `Enough for about ${plural(Math.floor(d.balanceUsd / cost), 'transaction')}.` : 'If it goes below zero, new payments pause until you top up.'}</p>
          <p className="mt-auto border-t border-line pt-5 max-xl:mt-8">{plural(month, 'transaction')} this month</p>
        </section>
        <section aria-label="Top up" className="rounded-hero bg-panel p-6 shadow-[var(--k-shadow)] sm:p-10">
          <h2 className="mb-5 font-display text-2xl font-semibold tracking-tight">Top up</h2>
          <TopUp d={d} onSent={onSent} />
        </section>
      </div>
      <div className="mt-12">
        <Setting title="What it pays for">
          <dl className="divide-y divide-line border-y border-line">
            {[
              ['API calls', 'Free', ''],
              ['Each transaction', `$${cost}`, 'A payment, naira order or payout made through your app.'],
              ['Payment requests', `${d.pricing.paymentFeeBps / 100}%`, "Taken from the payment, or added for the payer. It comes from this balance only when the payer's account can't carry it."],
              ['Naira orders and payouts', 'In the payment', "Klyro's fee is taken inside each one, not from here."],
            ].map(([k, v, note]) => (
              <div key={k} className="flex items-baseline justify-between gap-6 py-4">
                <dt><span className="font-medium">{k}</span>{note && <span className="mt-0.5 block text-sm text-dim">{note}</span>}</dt>
                <dd className="shrink-0 font-display text-lg font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        </Setting>
        <Setting title="Top-ups">
          {d.topups.length ? (
            <ul className="divide-y divide-line border-y border-line">
              {d.topups.map((t) => (
                <li key={t.tx} className="flex min-h-14 items-center gap-3">
                  <TokenLogo symbol="USDC" network="Stellar" className="size-8" />
                  <span className="flex-1">{new Date(t.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                  <span className="font-semibold text-mint tabular-nums">+{usd(t.usd)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-dim">None yet.</p>
          )}
        </Setting>
      </div>
    </>
  )
}

function TopUp({ d, onSent }: { d: DevBilling; onSent: () => void }) {
  const [how, setHow] = useState<'klyro' | 'other'>('klyro')
  const [amount, setAmount] = useState('10')
  const [busy, setBusy] = useState(false)
  if (!d.topUp) return <p className="text-dim">Top-ups are not on yet.</p>
  const { muxed, address, memo } = d.topUp
  const ok = /^\d+(\.\d{1,7})?$/.test(amount) && Number(amount) >= 1
  const send = async () => {
    setBusy(true)
    try {
      const sent = await reviewStellar({ type: 'transfer', asset: 'USDC', to: muxed, amount })
      if (sent) {
        toast.success('Top-up sent', 'Your balance updates within a minute.')
        setTimeout(onSent, 20_000)
        setTimeout(onSent, 60_000)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-5">
      <Segmented value={how} onChange={setHow} options={[{ value: 'klyro', label: 'From Klyro' }, { value: 'other', label: 'From another wallet' }]} />
      {how === 'klyro' ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (ok && !busy) send()
          }}
        >
          <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix={<span className="flex items-center gap-2 text-fg"><TokenLogo symbol="USDC" network="Stellar" className="size-6" /> USDC</span>} className="[&_input]:h-16 [&_input]:font-display [&_input]:text-3xl [&_input]:font-semibold" />
          <div className="grid grid-cols-3 gap-2">
            {['10', '25', '50'].map((v) => (
              <button key={v} type="button" aria-pressed={amount === v} onClick={() => setAmount(v)} className={cx('h-11 rounded-full font-medium transition-colors', amount === v ? 'bg-fg text-ink' : 'bg-raise hover:bg-line-strong')}>{v}</button>
            ))}
          </div>
          <Button type="submit" variant="primary" className="h-14 w-full text-base!" disabled={busy || !ok}>{ok ? `Top up ${amount} USDC` : 'The least is 1 USDC'}</Button>
        </form>
      ) : (
        <div>
          <p className="flex items-center gap-2"><TokenLogo symbol="USDC" className="size-6" /> USDC on <NetworkLogo network="Stellar" className="size-6" /> Stellar only</p>
          <dl className="mt-4 divide-y divide-line border-y border-line">
            <div className="py-4">
              <dt className="text-sm text-dim">Send to</dt>
              <dd className="mt-1 font-mono text-sm leading-relaxed break-all">{address}</dd>
              <dd className="mt-1"><CopyText value={address} display="Copy address" className="font-sans" /></dd>
            </div>
            <div className="py-4">
              <dt className="text-sm text-dim">Memo (ID)</dt>
              <dd className="mt-1"><CopyText value={memo} className="text-xl font-semibold" /></dd>
            </div>
          </dl>
          <p className="mt-4 rounded-2xl bg-warn/12 px-4 py-3">Add the memo. Without it, Klyro can't tell that the money is yours.</p>
        </div>
      )}
    </div>
  )
}
