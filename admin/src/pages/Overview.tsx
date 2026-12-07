import { useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, ChevronRight, RefreshCw } from 'lucide-react'
import { api } from '../lib/api'
import { num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Bars } from '../components/Chart'
import { Button, Card, ErrorBox, Select, SkCard, SkCharts, SkList, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'

const ATTENTION: { key: string; label: string; to: string }[] = [
  { key: 'devPending', label: 'developer access requests to review', to: '/r/dev_requests?f.status=pending' },
  { key: 'merchantsPending', label: 'merchants to review', to: '/r/merchants?f.status=pending' },
  { key: 'depUnmatched', label: 'deposits with no wallet', to: '/r/deposits?f.status=unmatched' },
  { key: 'depFailed', label: 'deposit forwards that failed', to: '/r/deposits?f.status=failed' },
  { key: 'cashoutRefundDue', label: 'cash-outs waiting for a refund', to: '/r/cashout?f.status=refund_due' },
  { key: 'cashoutStuck', label: 'cash-outs stuck or with an error', to: '/r/cashout' },
  { key: 'onrampStuck', label: 'naira purchases stuck or with an error', to: '/r/onramp' },
]

export default function Overview() {
  const { network } = useAdmin()
  const [days, setDays] = useState(30)
  const ov = useLoad(() => api.overview(), [])
  const st = useLoad(() => api.stats(days), [days])
  const naira = (n: number) => `₦${Math.round(n).toLocaleString()}`

  return (
    <>
      <PageHead title="Overview" sub="What needs a person, the money Klyro holds, and how Klyro is used.">
        <Button variant="quiet" onClick={() => (ov.reload(), st.reload())}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error ? (
        <ErrorBox error={ov.error} onRetry={ov.reload} />
      ) : !ov.data ? (
        <div className="space-y-6">
          <SkCard>
            <SkList rows={3} avatar={false} />
          </SkCard>
          <div className="grid gap-6 lg:grid-cols-2">
            <SkCard />
            <SkCard />
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <Card title="Needs attention">
            {ATTENTION.every((a) => !ov.data!.attention[a.key]) ? (
              <p className="flex items-center gap-2 p-5 text-sm text-mint">
                <CheckCircle2 className="size-4" /> Nothing is waiting for a person.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {ATTENTION.filter((a) => ov.data!.attention[a.key]).map((a) => (
                  <li key={a.key}>
                    <Link to={a.to} className="flex items-center gap-3 px-5 py-3 text-sm hover:bg-raise">
                      <AlertTriangle className="size-4 shrink-0 text-warn" />
                      <span className="min-w-0 flex-1">
                        <span className="font-semibold tabular-nums">{ov.data!.attention[a.key]}</span> {a.label}
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-faint" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              ['Wallets', ov.data.counts.wallets, '/r/users'],
              ['New this week', ov.data.counts.wallets7d, '/r/users'],
              ['Developers', ov.data.counts.developers, '/r/dev_accounts'],
              ['Live apps', ov.data.counts.apps, '/r/apps'],
            ].map(([k, v, to]) => (
              <Link key={k} to={String(to)} className="card p-4 hover:border-line-strong">
                <p className="micro">{k}</p>
                <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{Number(v).toLocaleString()}</p>
              </Link>
            ))}
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {Object.entries(ov.data.accounts).map(([name, a]) => {
              const low = name === 'paymaster' && a && a.xlm !== null && Number(a.xlm) < ov.data!.thresholds.paymasterMinXlm
              return (
                <Card key={name} title={name === 'paymaster' ? 'Paymaster (pays fees, holds naira USDC)' : 'Deposit account (exchanges send here)'}>
                  {!a ? (
                    <p className="p-5 text-sm text-dim">Not set up on this server.</p>
                  ) : (
                    <div className="space-y-3 p-5">
                      <Value k="address" v={a.address} network={network} />
                      {a.exists === false ? (
                        <p className="text-sm text-bad">This account does not exist on the network yet: fund it.</p>
                      ) : (
                        <div className="flex flex-wrap gap-6">
                          <div>
                            <p className="micro">XLM</p>
                            <p className={cx('font-display text-xl font-semibold tabular-nums', low && 'text-bad')}>{num(a.xlm, 2)}</p>
                          </div>
                          <div>
                            <p className="micro">USDC</p>
                            <p className="font-display text-xl font-semibold tabular-nums">{num(a.usdc, 2)}</p>
                          </div>
                        </div>
                      )}
                      {low && <p className="text-sm text-bad">Below {ov.data!.thresholds.paymasterMinXlm} XLM: top it up so fees keep being paid.</p>}
                    </div>
                  )}
                </Card>
              )
            })}
          </div>
        </div>
      )}

      <div className="mt-8 mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-lg font-semibold">Usage</h2>
        <Select
          className="w-40"
          value={String(days)}
          onChange={(v) => setDays(Number(v))}
          options={[
            { value: '7', label: 'Last 7 days' },
            { value: '30', label: 'Last 30 days' },
            { value: '90', label: 'Last 90 days' },
            { value: '180', label: 'Last 180 days' },
          ]}
        />
      </div>
      {st.error ? (
        <ErrorBox error={st.error} onRetry={st.reload} />
      ) : !st.data ? (
        <SkCharts />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Bars title="New wallets" series={st.data.wallets} />
          <Bars title="Transfers" series={st.data.transfers} />
          <Bars title="Payment requests" series={st.data.payments} />
          <Bars title="Naira bought (delivered)" series={st.data.onramp} value={(d) => Number(d.v ?? 0)} format={naira} />
          <Bars title="Naira cashed out (paid)" series={st.data.cashout} value={(d) => Number(d.v ?? 0)} format={naira} />
          <Bars title="Naira orders" series={st.data.onramp.map((d, i) => ({ ...d, n: d.n + (st.data!.cashout[i]?.n ?? 0) }))} />
        </div>
      )}
    </>
  )
}
