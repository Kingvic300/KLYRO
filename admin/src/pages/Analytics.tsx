/** Analytics page: who comes back, how far new wallets get, and what moves. */
import { api } from '../lib/api'
import { num } from '../lib/format'
import { Coin } from '../components/TokenLogo'
import { Trend } from '../components/Chart'
import { Card, ErrorBox, Sk, cx, useLoad } from '../components/ui'
import { PageHead } from './Shell'

const share = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0)

export default function Analytics() {
  const a = useLoad(() => api.analytics(), [])
  return (
    <>
      <PageHead title="Analytics" sub="Who comes back, how far new wallets get, and what moves." />
      {a.error ? (
        <ErrorBox error={a.error} onRetry={a.reload} />
      ) : !a.data ? (
        <div className="space-y-4">
          <Sk className="h-72 w-full rounded-xl" />
          <Sk className="h-48 w-full rounded-xl" />
        </div>
      ) : (
        <div className="space-y-5">
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <Card title="Wallets that sent money, by week">
              <div className="p-5">
                <Trend series={a.data.active} />
              </div>
            </Card>
            <Card title="How far wallets get">
              <ol className="space-y-5 p-5">
                {[
                  ['Created a wallet', a.data.funnel.wallets],
                  ['Received money', a.data.funnel.received],
                  ['Sent money', a.data.funnel.sent],
                ].map(([label, n]) => (
                  <li key={label}>
                    <div className="mb-2 flex items-baseline justify-between text-sm">
                      <span className="text-dim">{label}</span>
                      <span className="num">
                        <b className="text-xl font-semibold">{Number(n).toLocaleString()}</b> <span className="ml-1 rounded-full bg-raise px-2 py-0.5 text-xs font-semibold text-dim">{share(Number(n), a.data!.funnel.wallets)}%</span>
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-raise">
                      <div className="h-full rounded-full bg-acid" style={{ width: `${share(Number(n), a.data!.funnel.wallets)}%` }} />
                    </div>
                  </li>
                ))}
              </ol>
            </Card>
          </div>

          <Card title="Retention">
            <p className="border-b border-line px-5 py-3 text-sm text-dim">Of the wallets created each week, the share that sent money in that week and in the weeks after.</p>
            {!a.data.cohorts.length ? (
              <p className="p-6 text-center text-sm text-dim">No wallets created in the last 8 weeks.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-xs text-dim">
                      <th className="px-5 py-2.5 font-semibold">Week of</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Wallets</th>
                      {Array.from({ length: 8 }, (_, k) => (
                        <th key={k} className="px-2 py-2.5 text-center font-semibold whitespace-nowrap">
                          {k ? `+${k}w` : 'Same week'}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {a.data.cohorts.map((c) => {
                      const age = Math.floor((Date.now() - new Date(c.week).getTime()) / 604_800_000)
                      return (
                        <tr key={c.week} className="border-b border-line last:border-0">
                          <td className="px-5 py-1.5 whitespace-nowrap text-dim">{new Date(`${c.week}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</td>
                          <td className="px-3 py-1.5 text-right font-semibold num">{c.size}</td>
                          {Array.from({ length: 8 }, (_, k) => {
                            const p = share(c.kept[k] ?? 0, c.size)
                            return (
                              <td key={k} className="p-0.5 text-center">
                                {k <= age && (
                                  <span className={cx('block rounded-md py-1.5 num', p ? 'font-medium' : 'text-faint')} style={{ background: `color-mix(in srgb, var(--k-accent) ${Math.round(p * 0.55)}%, transparent)` }}>
                                    {p}%
                                  </span>
                                )}
                              </td>
                            )
                          })}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="grid gap-5 md:grid-cols-2">
            <Card title="Money received, last 30 days">
              <Rows empty="Nothing received in the last 30 days." coins rows={a.data.assets.map((x) => [x.asset, `${num(x.total, 2)} in ${x.n} payments`])} />
            </Card>
            <Card title="Bills, last 30 days">
              <Rows empty="No bills in the last 30 days." rows={a.data.bills.map((x) => [x.status.replace(/_/g, ' '), x.n.toLocaleString()])} />
            </Card>
          </div>
        </div>
      )}
    </>
  )
}

function Rows({ rows, empty, coins }: { rows: [string, string][]; empty: string; coins?: boolean }) {
  if (!rows.length) return <p className="px-5 py-6 text-sm text-dim">{empty}</p>
  return (
    <dl className="divide-y divide-line">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
          <dt className="font-medium first-letter:uppercase">{coins ? <Coin symbol={k} /> : k}</dt>
          <dd className="text-dim num">{v}</dd>
        </div>
      ))}
    </dl>
  )
}
