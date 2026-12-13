import { useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw } from 'lucide-react'
import { api } from '../lib/api'
import { num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Bars } from '../components/Chart'
import { Button, Card, ErrorBox, Select, SkCard, SkCharts, Sk, Stat, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'

const ACCOUNT: Record<string, { name: string; what: string }> = {
  paymaster: { name: 'Paymaster', what: 'Pays network fees and holds the USDC for naira orders.' },
  deposit: { name: 'Deposit account', what: 'Where exchanges and other wallets send money, routed by memo.' },
}

export default function Overview() {
  const { network } = useAdmin()
  const [days, setDays] = useState(30)
  const ov = useLoad(() => api.overview(), [])
  const st = useLoad(() => api.stats(days), [days])
  const naira = (n: number) => `₦${Math.round(n).toLocaleString()}`
  const waiting = ov.data ? Object.values(ov.data.attention).reduce((a, b) => a + b, 0) : 0

  return (
    <>
      <PageHead title="Overview" sub="The money Klyro holds and how Klyro is used.">
        <Button variant="ghost" onClick={() => (ov.reload(), st.reload())}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHead>

      {ov.error ? (
        <ErrorBox error={ov.error} onRetry={ov.reload} />
      ) : !ov.data ? (
        <div className="space-y-4">
          <Sk className="h-14 w-full rounded-xl" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Sk key={i} className="h-24 rounded-xl" />
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <SkCard />
            <SkCard />
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <Link
            to="/inbox"
            className={cx(
              'flex items-center gap-3 rounded-xl border px-4 py-3.5 text-[13px] transition-colors',
              waiting ? 'border-acid/35 bg-acid/[0.06] hover:bg-acid/10' : 'border-line bg-panel hover:border-line-strong',
            )}
          >
            {waiting ? <AlertTriangle className="size-4 shrink-0 text-acid-ink" /> : <CheckCircle2 className="size-4 shrink-0 text-mint" />}
            <span className="flex-1">
              {waiting ? (
                <>
                  <span className="font-semibold num">{waiting}</span> {waiting === 1 ? 'thing is' : 'things are'} waiting for a person.
                </>
              ) : (
                'Nothing is waiting for a person.'
              )}
            </span>
            <span className="flex items-center gap-1 font-semibold">
              Inbox <ArrowRight className="size-3.5" />
            </span>
          </Link>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Wallets" value={ov.data.counts.wallets.toLocaleString()} to="/r/users" />
            <Stat label="New this week" value={ov.data.counts.wallets7d.toLocaleString()} to="/r/users" />
            <Stat label="Developers" value={ov.data.counts.developers.toLocaleString()} to="/r/dev_accounts" />
            <Stat label="Live apps" value={ov.data.counts.apps.toLocaleString()} to="/r/apps" />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {Object.entries(ov.data.accounts).map(([key, a]) => {
              const meta = ACCOUNT[key] ?? { name: key, what: '' }
              const low = key === 'paymaster' && a && a.xlm !== null && Number(a.xlm) < ov.data!.thresholds.paymasterMinXlm
              return (
                <Card key={key} title={meta.name} aside={a && <Value k="address" v={a.address} network={network} />}>
                  <div className="p-4">
                    <p className="text-[13px] text-dim">{meta.what}</p>
                    {!a ? (
                      <p className="mt-3 text-sm text-dim">Not set up on this server.</p>
                    ) : a.exists === false ? (
                      <p className="mt-3 text-sm font-medium text-bad">This account does not exist on the network yet. Fund it.</p>
                    ) : (
                      <div className="mt-4 grid grid-cols-2 gap-4">
                        <div>
                          <p className="micro">XLM</p>
                          <p className={cx('mt-1 font-display text-xl font-semibold num', low && 'text-bad')}>{num(a.xlm, 2)}</p>
                        </div>
                        <div>
                          <p className="micro">USDC</p>
                          <p className="mt-1 font-display text-xl font-semibold num">{num(a.usdc, 2)}</p>
                        </div>
                      </div>
                    )}
                    {low && <p className="mt-3 rounded-lg bg-bad/8 px-3 py-2 text-[13px] text-bad">Below {ov.data!.thresholds.paymasterMinXlm} XLM. Top it up so fees keep being paid.</p>}
                  </div>
                </Card>
              )
            })}
          </div>
        </div>
      )}

      <div className="mt-10 mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-base font-semibold">Usage</h2>
        <Select
          className="w-36"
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
