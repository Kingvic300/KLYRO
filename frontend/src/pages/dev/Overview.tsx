/** The console's first page: what is left to set up, 30 days of activity across every app, the balance, and the apps. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Check, Plus } from 'lucide-react'
import { Snippet } from '../../components/Snippet'
import { Segmented, Skeleton, cx } from '../../components/ui'
import type { DevApp, DevBilling, devApps } from '../../lib/stellar'
import { UsageChart, type Metric } from './UsageChart'
import { API_BASE, AppTile, PageTitle, plural, usd } from './parts'

export type Usage = Record<string, Awaited<ReturnType<typeof devApps.usage>>>

export const FIRST_CALL = [
  { label: 'cURL', code: `curl ${API_BASE}/naira/rate \\\n  -H "x-klyro-key: $KLYRO_API_KEY"` },
  { label: 'TypeScript', code: `const r = await fetch('${API_BASE}/naira/rate', {\n  headers: { 'x-klyro-key': process.env.KLYRO_API_KEY! },\n})\nconsole.log(await r.json())` },
  { label: 'Python', code: `import os, requests\n\nr = requests.get(\n    '${API_BASE}/naira/rate',\n    headers={'x-klyro-key': os.environ['KLYRO_API_KEY']},\n    timeout=30,\n)\nprint(r.json())` },
]

export function Overview({ apps, billing, usage }: { apps: DevApp[]; billing: DevBilling; usage: Usage | null }) {
  const [metric, setMetric] = useState<Metric>('transactions')
  const month = (id: string) => billing.apps.find((a) => a.id === id)
  const paused = billing.balanceUsd < 0
  const called = billing.apps.some((a) => a.callsThisMonth > 0) || Object.values(usage ?? {}).some((u) => u.days.some((d) => d.metric === 'call'))
  const first = apps[0]!
  const todo = [
    { done: true, title: 'Make an app', to: `/console/apps/${first.id}` },
    { done: called, title: 'Make your first call', to: '#first-call' },
    { done: apps.some((a) => a.webhookUrl), title: 'Add a webhook', to: `/console/apps/${first.id}/webhooks` },
    { done: billing.topups.length > 0 || billing.balanceUsd > 0, title: 'Top up your balance', to: '/console/balance' },
  ]
  const left = todo.filter((t) => !t.done).length
  return (
    <>
      <PageTitle title="Overview" action={<Link to="/console/apps/new" className="inline-flex h-11 items-center gap-2 rounded-full bg-acid px-6 font-semibold text-on-acid hover:bg-acid-hi"><Plus className="size-[18px]" /> New app</Link>} />

      {paused && (
        <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-hero bg-bad/10 px-6 py-5">
          <p className="max-w-[70ch]"><b className="font-semibold text-bad">New payments are paused.</b> Your balance is below zero, so the API answers 402 to anything new. Lookups still work.</p>
          <Link to="/console/balance" className="inline-flex h-11 items-center rounded-full bg-fg px-6 font-semibold text-ink">Top up</Link>
        </div>
      )}

      {/* Wait for the usage before saying that no call was made. */}
      {usage && left > 0 && (
        <section aria-label="Set up" className="mb-6 rounded-hero border border-line p-6 sm:p-8">
          <h2 className="font-display text-xl font-semibold tracking-tight">{left === 1 ? 'One step left' : `${left} steps left`}</h2>
          <ol className="mt-4 grid gap-x-8 sm:grid-cols-2 2xl:grid-cols-4">
            {todo.map((t) => {
              const body = (
                <>
                  <span className={cx('grid size-6 shrink-0 place-items-center rounded-full', t.done ? 'bg-mint/15 text-mint' : 'border-2 border-line-strong')}>{t.done && <Check aria-label="Done:" className="size-3.5" strokeWidth={3} />}</span>
                  <span className="flex-1">{t.title}</span>
                </>
              )
              const row = 'flex min-h-12 items-center gap-3'
              return (
                <li key={t.title}>
                  {t.done ? <p className={cx(row, 'text-dim')}>{body}</p> : t.to[0] === '#' ? <a href={t.to} className={cx(row, 'font-medium hover:underline hover:underline-offset-4')}>{body}<ArrowRight className="size-4" /></a> : <Link to={t.to} className={cx(row, 'font-medium hover:underline hover:underline-offset-4')}>{body}<ArrowRight className="size-4" /></Link>}
                </li>
              )
            })}
          </ol>
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-label="Activity" className="min-w-0 rounded-hero bg-panel p-6 shadow-[var(--k-shadow)] sm:p-8">
          {usage ? (
            <UsageChart usage={Object.values(usage)} metric={metric} what={apps.length > 1 ? 'all your apps' : first.name}>
              <Segmented value={metric} onChange={setMetric} options={[{ value: 'transactions', label: 'Transactions' }, { value: 'volume', label: 'Volume' }, { value: 'calls', label: 'API calls' }]} />
            </UsageChart>
          ) : (
            <div role="status" aria-label="Loading"><Skeleton className="h-10 w-40" /><Skeleton className="mt-8 h-[220px] w-full" /></div>
          )}
        </section>
        <section aria-label="Balance" className="theme-dark flex flex-col rounded-hero bg-panel p-6 text-fg sm:p-8">
          <h2 className="text-dim">Balance</h2>
          <p className={cx('mt-1 font-display text-5xl font-semibold tracking-tight tabular-nums', paused && 'text-bad')}>{usd(billing.balanceUsd)}</p>
          <p className="mt-3 text-dim">
            {billing.balanceUsd >= billing.pricing.usdPerTransaction ? `Enough for about ${plural(Math.floor(billing.balanceUsd / billing.pricing.usdPerTransaction), 'transaction')}.` : 'It pays for the transactions your apps make.'} API calls are free.
          </p>
          <Link to="/console/balance" className="mt-auto inline-flex h-12 items-center justify-center rounded-full bg-acid font-semibold text-on-acid hover:bg-acid-hi max-xl:mt-6">Top up</Link>
        </section>
      </div>

      <section aria-label="Your apps" className="mt-12">
        <h2 className="font-display text-2xl font-semibold tracking-tight">Apps</h2>
        <ul className="mt-4 divide-y divide-line border-y border-line">
          {apps.map((a) => {
            const m = month(a.id)
            return (
              <li key={a.id}>
                <Link to={`/console/apps/${a.id}`} className="group -mx-3 flex items-center gap-4 rounded-2xl px-3 py-4 transition-colors hover:bg-raise">
                  <AppTile name={a.name} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-lg font-semibold">{a.name}</span>
                    <span className="block truncate font-mono text-[13px] text-dim">{a.keyPrefix}…</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block font-semibold tabular-nums">{plural(m?.transactionsThisMonth ?? 0, 'transaction')}</span>
                    <span className="block text-sm text-dim">{plural(m?.callsThisMonth ?? 0, 'call')} this month</span>
                  </span>
                  <ArrowRight className="size-5 shrink-0 text-dim transition-transform group-hover:translate-x-1 group-hover:text-fg max-sm:hidden" />
                </Link>
              </li>
            )
          })}
        </ul>
      </section>

      <section id="first-call" className="mt-12 grid scroll-mt-28 items-start gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div>
          <h2 className="font-display text-2xl font-semibold tracking-tight">Check your key</h2>
          <p className="mt-2 text-dim">This reads today's naira rate. It moves no money. Run it on your server, where the key is.</p>
          <a href="/docs" target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-2 font-semibold underline decoration-line-strong underline-offset-4 hover:decoration-fg">Read the docs <ArrowRight className="size-4" /></a>
        </div>
        <Snippet tabs={FIRST_CALL} />
      </section>
    </>
  )
}
