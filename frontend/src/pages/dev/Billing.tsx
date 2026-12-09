/**
 * The developer's prepaid balance and what it pays for: an overview strip (balance, calls this
 * month, apps), topping up (from the Klyro wallet, or USDC to Klyro's address with this developer's
 * memo), pricing, and how to call the API.
 */
import { useState } from 'react'
import { AlertTriangle, ArrowDownToLine, BookOpen, Bot, FileText, Landmark, Wallet } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { Button, CopyText, Field, Panel, Segmented, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import type { DevBilling } from '../../lib/stellar'

export const API_BASE = 'https://api.klyro.usestakesync.xyz/v1/connect'
const usd = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`

/** Balance, calls this month and apps, side by side; the warning when the API is paused. */
export function Overview({ d, onTopUp }: { d: DevBilling; onTopUp: () => void }) {
  const free = d.pricing.freeCallsPerMonth
  const calls = d.apps.reduce((s, a) => s + a.callsThisMonth, 0)
  const over = d.apps.filter((a) => a.callsThisMonth >= free)
  const paused = d.balanceUsd < d.pricing.usdPerCall && over.length > 0
  const busiest = d.apps.reduce((m, a) => Math.max(m, a.callsThisMonth), 0)
  return (
    <div className="space-y-3">
      {paused && (
        <p className="flex gap-2 rounded-2xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>
            {over.map((a) => a.name).join(', ')} {over.length === 1 ? 'has' : 'have'} used this month's free calls and the balance is empty, so the API answers <code>402</code>. Top up to continue.
          </span>
        </p>
      )}
      <div className="card grid divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <div className="flex flex-col gap-3 p-5">
          <p className="micro">Balance</p>
          <p className={cx('font-display text-4xl font-semibold tracking-tight tabular-nums', d.balanceUsd < 0 && 'text-bad')}>{usd(d.balanceUsd)}</p>
          <div className="mt-auto flex items-center justify-between gap-3">
            <p className="text-xs text-dim">Pays for calls past the free {d.pricing.freeCallsPerMonth.toLocaleString()} a month</p>
            <Button variant="quiet" className="h-8 shrink-0 px-3 text-xs" onClick={onTopUp}>
              <ArrowDownToLine className="size-3.5" /> Top up
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-3 p-5">
          <p className="micro">API calls this month</p>
          <p className="font-display text-4xl font-semibold tracking-tight tabular-nums">{calls.toLocaleString()}</p>
          <div className="mt-auto space-y-1.5">
            <div className="h-1.5 overflow-hidden rounded-full bg-raise" aria-hidden>
              <div className={cx('h-full rounded-full', busiest >= free ? 'bg-warn' : 'bg-acid')} style={{ width: `${Math.min(100, (busiest / free) * 100)}%` }} />
            </div>
            <p className="text-xs text-dim">{d.apps.length ? `Busiest app: ${busiest.toLocaleString()} of ${free.toLocaleString()} free` : `${free.toLocaleString()} free a month for each app`}</p>
          </div>
        </div>
        <div className="flex flex-col gap-3 p-5">
          <p className="micro">Apps</p>
          <p className="font-display text-4xl font-semibold tracking-tight tabular-nums">{d.apps.length}</p>
          <p className="mt-auto text-xs text-dim">{d.apps.length ? `${over.length} past the free calls` : 'Create one below to get an API key'}</p>
        </div>
      </div>
    </div>
  )
}

/** Adds USDC to the balance: from the Klyro wallet in one step, or from any Stellar wallet with the memo. */
export function TopUp({ d, onSent }: { d: DevBilling; onSent: () => void }) {
  const [how, setHow] = useState<'wallet' | 'address'>('wallet')
  const [amount, setAmount] = useState('10')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    if (!d.topUp) return
    setBusy(true)
    try {
      const sent = await reviewStellar({ type: 'transfer', asset: 'USDC', to: d.topUp.muxed, amount })
      if (sent) {
        toast.success('Top-up sent', 'Your balance updates within a minute.')
        setTimeout(onSent, 20_000)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label="Top up" aside={<Wallet className="size-3.5 text-dim" />}>
      {!d.topUp ? (
        <p className="p-5 text-sm text-dim">Top-ups are not set up on this server yet.</p>
      ) : (
        <div className="space-y-4 p-5">
          <Segmented
            value={how}
            onChange={setHow}
            options={[
              { value: 'wallet', label: 'Klyro wallet' },
              { value: 'address', label: 'Other wallet' },
            ]}
          />
          {how === 'wallet' ? (
            <div className="space-y-3">
              <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="USDC" />
              <div className="flex gap-2">
                {['10', '25', '50'].map((v) => (
                  <button key={v} type="button" onClick={() => setAmount(v)} className={cx('h-8 flex-1 rounded-full text-xs font-medium transition-colors', amount === v ? 'bg-fg text-ink' : 'bg-raise text-dim hover:text-fg')}>
                    ${v}
                  </button>
                ))}
              </div>
              <Button variant="primary" className="w-full" disabled={busy || !(Number(amount) >= 1)} onClick={send}>
                Top up {Number(amount) || 0} USDC
              </Button>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <p className="text-dim">Send USDC on Stellar from an exchange or any wallet. Include the memo, or it can't be credited.</p>
              <dl className="divide-y divide-line rounded-xl border border-line">
                <div className="space-y-1 px-3.5 py-3">
                  <dt className="micro">Address</dt>
                  <dd className="flex items-start gap-2">
                    <span className="min-w-0 flex-1 font-mono text-xs leading-relaxed break-all">{d.topUp.address}</span>
                    <CopyText value={d.topUp.address} display="" className="mt-0.5" />
                  </dd>
                </div>
                <div className="space-y-1 px-3.5 py-3">
                  <dt className="micro">Memo (ID)</dt>
                  <dd className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 font-mono text-sm">{d.topUp.memo}</span>
                    <CopyText value={d.topUp.memo} display="" />
                  </dd>
                </div>
              </dl>
              <p className="text-xs text-dim">USDC only. Other assets are not credited.</p>
            </div>
          )}
          {d.topups.length > 0 && (
            <div className="border-t border-line pt-4">
              <p className="micro mb-2">Recent top-ups</p>
              <ul className="space-y-1.5 text-sm">
                {d.topups.slice(0, 5).map((t) => (
                  <li key={t.tx} className="flex justify-between gap-3">
                    <span className="font-mono text-mint">+{usd(t.usd)}</span>
                    <span className="text-xs text-dim">{new Date(t.at).toLocaleDateString()}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Panel>
  )
}

/** What the balance pays for, in one place. */
export function Pricing({ d }: { d: DevBilling }) {
  const rows: [string, string][] = [
    ['API calls', `${d.pricing.freeCallsPerMonth.toLocaleString()} free a month per app, then $${d.pricing.usdPer1kCalls} per 1,000`],
    ['Klyro users paying your app', `${d.pricing.paymentFeeBps / 100}% of each payment. You choose who pays it (feePaidBy): taken from the payment, or added on top for the payer. Your balance pays it only when a payer's wallet can't carry it (allowlist on, or a wallet PIN).`],
    ['Naira collections and payouts', "Klyro's fee is taken inside each payment"],
    ['Testnet', 'Never billed'],
  ]
  return (
    <Panel label="Pricing">
      <dl className="divide-y divide-line">
        {rows.map(([k, v]) => (
          <div key={k} className="px-5 py-3">
            <dt className="text-sm font-medium">{k}</dt>
            <dd className="mt-0.5 text-sm text-dim">{v}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

/** How to call the API, with the links a developer (or their AI assistant) needs. */
export function QuickStart() {
  const links = [
    { href: '/developers', label: 'Developer docs', icon: BookOpen },
    { href: 'https://github.com/Kingvic300/KLYRO/blob/main/docs/CONNECT_NAIRA.md', label: 'Naira guide', icon: FileText },
    // Linq pays out Klyro's naira cash-outs; its API reference explains payout statuses and timings.
    { href: 'https://switch.uselinq.xyz/llms-full.txt', label: 'Linq payout docs', icon: Landmark },
    { href: '/llms.txt', label: 'llms.txt for AI assistants', icon: Bot },
  ]
  return (
    <Panel label="Call the API">
      <div className="space-y-4 p-5 text-sm">
        <div className="space-y-1">
          <p className="micro">Base URL</p>
          <CopyText value={API_BASE} className="max-w-full text-xs" />
        </div>
        <div className="space-y-1">
          <p className="micro">Header</p>
          <p className="font-mono text-xs">x-klyro-key: &lt;your API key&gt;</p>
        </div>
        <ul className="space-y-1 border-t border-line pt-3">
          {links.map((l) => (
            <li key={l.href}>
              <a href={l.href} target={l.href.startsWith('http') ? '_blank' : undefined} rel="noreferrer" className="flex items-center gap-2 rounded-lg py-1.5 text-dim hover:text-fg">
                <l.icon className="size-4" /> {l.label}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  )
}
