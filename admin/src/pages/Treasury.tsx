/** Treasury page: what Klyro holds on each wallet and chain, what it still owes people, and money in and out on chain. */
import { Coin, NetworkLogo, TokenLogo } from '../components/TokenLogo'
import { api } from '../lib/api'
import { ago, chainName, explorer, num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CheckCircle2 } from 'lucide-react'
import { Card, ErrorBox, Sk, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'
import { Earnings } from '../components/Earnings'
import { EvmGas } from '../components/EvmGas'
import { StellarUpkeep } from '../components/StellarUpkeep'

/** What Klyro holds against what it still has to pay out. */
export default function Treasury() {
  const { network } = useAdmin()
  const ov = useLoad(() => api.overview(), [])
  const owed = useLoad(() => api.owed(), [])
  const moves = useLoad(() => api.treasuryActivity(), [])
  const all = useLoad(() => api.holdings(), [])
  // The same asset added up across every wallet and chain.
  const totals = new Map<string, number>()
  for (const w of all.data?.items ?? []) for (const a of w.assets) totals.set(a.asset, (totals.get(a.asset) ?? 0) + Number(a.amount))
  const deposit = all.data?.items.find((w) => w.wallet === 'Deposit account')
  const low = ov.data && ov.data.accounts.paymaster?.xlm != null && Number(ov.data.accounts.paymaster.xlm) < ov.data.thresholds.paymasterMinXlm
  const owes = owed.data
    ? [
        { label: 'Naira purchases to deliver', value: num(owed.data.purchases.total, 2), n: `${owed.data.purchases.n} orders`, to: '/transactions/deposits?type=purchase' },
        { label: 'Cash-out refunds', value: num(owed.data.refunds.total, 2), n: `${owed.data.refunds.n} orders`, to: '/transactions/deposits?type=cashout' },
        { label: 'Deposits held', value: num(owed.data.deposits.total, 2), n: `${owed.data.deposits.n} waiting`, to: '/inbox?q=depUnmatched' },
        { label: 'Fees people owe Klyro', value: num(owed.data.fees.total, 4), n: `${owed.data.fees.n} wallets`, to: '/r/users?show=fees' },
      ]
    : []
  const H2 = 'mt-10 mb-4 font-display text-xl font-semibold tracking-[-0.02em]'

  return (
    <>
      <PageHead title="Treasury" sub="What Klyro holds, and what it still has to deliver or give back." />
      {ov.error && <ErrorBox error={ov.error} onRetry={ov.reload} />}
      {owed.error && <ErrorBox error={owed.error} onRetry={owed.reload} />}
      {low && (
        <div role="alert" className="mb-5 flex items-center gap-3 rounded-xl bg-bad/10 px-5 py-3.5 text-bad ring-1 ring-bad/30">
          <AlertTriangle className="size-5 shrink-0" />
          <p className="text-sm font-medium">The paymaster is below {ov.data!.thresholds.paymasterMinXlm} XLM. Top it up so fees keep being paid.</p>
        </div>
      )}

      {all.error ? (
        <ErrorBox error={all.error} onRetry={all.reload} />
      ) : !all.data ? (
        <Sk className="h-32 w-full rounded-2xl" />
      ) : (
        <>
          <section aria-label="Held in all wallets" className="night p-6 sm:p-8">
            <p className="text-[15px] text-dim">Held across every Klyro wallet</p>
            <ul className="mt-6 grid grid-cols-2 gap-x-8 gap-y-8 sm:flex sm:flex-wrap sm:gap-x-14">
              {[...totals].map(([asset, total]) => (
                <li key={asset} className="min-w-0">
                  <span className="flex items-center gap-2.5 text-[15px] text-dim">
                    <TokenLogo symbol={asset} className="size-8" />
                    {asset}
                  </span>
                  <p className="mt-3 text-3xl leading-none font-semibold tracking-[-0.03em] [overflow-wrap:anywhere] num sm:text-[44px]">{num(total, 4)}</p>
                </li>
              ))}
            </ul>
          </section>

          <h2 className={H2}>By wallet</h2>
          <Card>
            <ul className="divide-y divide-line">
              {all.data.items.map((w) => (
                <li key={w.wallet + w.chain} className="grid gap-x-6 gap-y-2 px-5 py-4 md:grid-cols-[16rem_minmax(0,1fr)] md:items-center">
                  <div className="min-w-0">
                    <p className="font-semibold">{w.wallet}</p>
                    <p className="flex min-w-0 items-center gap-1.5 text-xs text-dim">
                      <NetworkLogo network={w.chain} className="size-4" />
                      {chainName(w.chain)}
                      <span className="min-w-0 truncate">
                        <Value k="address" v={w.address} network={network} />
                      </span>
                    </p>
                  </div>
                  {w.error ? (
                    <p className="text-sm text-bad">Could not read: {w.error}</p>
                  ) : !w.assets.length ? (
                    <p className="text-sm text-faint">Empty</p>
                  ) : (
                    <ul className="flex flex-wrap gap-2">
                      {w.assets.map((a) => (
                        <li key={a.asset} className="flex items-center gap-2 rounded-full bg-raise/70 py-1 pr-3.5 pl-1 text-sm">
                          <Coin symbol={a.asset} />
                          <span className="font-semibold num">{num(a.amount, 7)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
      <Earnings />
      <div className="mt-10">
        <StellarUpkeep />
      </div>
      <EvmGas />

      <h2 className={H2}>Still to pay out</h2>
      {!owed.data ? (
        !owed.error && <Sk className="h-24 w-full rounded-2xl" />
      ) : (
        <div className="tiles grid-cols-2 lg:grid-cols-4">
          {owes.map((o) => (
            <Link key={o.label} to={o.to} className="p-4 transition-colors hover:!bg-raise/40 sm:p-5">
              <p className="text-sm text-dim">{o.label}</p>
              <p className="mt-1.5 flex items-baseline gap-1.5 font-display text-2xl leading-tight font-semibold tracking-tight num">
                {o.value}
                <span className="text-sm font-medium text-dim">USDC</span>
              </p>
              <p className="mt-1 text-xs text-dim">{o.n}</p>
            </Link>
          ))}
        </div>
      )}

      {owed.data && deposit && !deposit.error && (
        <Card className="mt-4" title="Deposit account reconciliation">
          {!owed.data.byAsset.length ? (
            <p className="flex items-center gap-2 px-5 py-4 text-sm text-dim">
              <CheckCircle2 className="size-4 text-mint" /> Nothing is being held for anyone.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {owed.data.byAsset.map(({ asset, total }) => {
                const has = Number(deposit.assets.find((a) => a.asset === asset)?.amount ?? 0)
                const short = has + 1e-7 < Number(total)
                return (
                  <li key={asset} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                    <span className="flex items-center gap-2.5">
                      <Coin symbol={asset} />
                      <span className="text-dim">
                        Holds <b className="font-semibold text-fg num">{num(has, 4)}</b>, owes <b className="font-semibold text-fg num">{num(total, 4)}</b> to people
                      </span>
                    </span>
                    <span className={cx('flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold', short ? 'bg-bad/10 text-bad' : 'bg-mint/10 text-mint')}>
                      {short ? <AlertTriangle className="size-3.5" /> : <CheckCircle2 className="size-3.5" />}
                      {short ? `Short by ${num(Number(total) - has, 4)} ${asset}` : 'Covered'}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      )}

      <h2 className={H2}>Money in and out, on chain</h2>
      <Card>
        {moves.error ? (
          <ErrorBox error={moves.error} onRetry={moves.reload} />
        ) : !moves.data ? (
          <Sk className="m-4 h-32" />
        ) : (
          <>
            {moves.data.errors.map((e) => (
              <p key={e} className="border-b border-line px-4 py-2 text-sm text-bad">
                Could not read {e}
              </p>
            ))}
            {!moves.data.items.length ? (
              <p className="px-4 py-10 text-center text-sm text-dim">No movements found.</p>
            ) : (
              <>
                <div className="hidden grid-cols-[2rem_7rem_minmax(0,1fr)_11rem_5rem] gap-x-4 border-b border-line px-4 pt-1 pb-2.5 text-xs font-medium text-dim sm:grid">
                  <span className="col-span-2">Account</span>
                  <span>Counterparty</span>
                  <span className="text-right">Amount</span>
                  <span className="text-right">When</span>
                </div>
                <ul className="max-h-[28rem] divide-y divide-line overflow-y-auto">
                  {moves.data.items.map((m, i) => (
                    <li key={i} className="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-2.5 text-sm sm:grid-cols-[2rem_7rem_minmax(0,1fr)_11rem_5rem]">
                      <span className={cx('grid size-7 place-items-center rounded-full', m.dir === 'in' ? 'bg-mint/10 text-mint' : 'bg-raise text-dim')}>
                        {m.dir === 'in' ? <ArrowDownLeft className="size-3.5" /> : <ArrowUpRight className="size-3.5" />}
                      </span>
                      <span className="hidden text-dim sm:block">{m.account === 'paymaster' ? 'Paymaster' : 'Deposits'}</span>
                      <span className="truncate text-dim">
                        {m.dir === 'in' ? 'From ' : 'To '}
                        <span className="font-mono text-xs text-fg">{m.other ? `${m.other.slice(0, 6)}…${m.other.slice(-6)}` : 'unknown'}</span>
                      </span>
                      <a href={explorer(network, 'tx', m.txHash)} target="_blank" rel="noreferrer" className={cx('text-right font-semibold num hover:underline', m.dir === 'in' && 'text-mint')}>
                        {m.dir === 'in' ? '+' : '−'}
                        {num(m.amount, 7)} {m.asset}
                      </a>
                      <span className="hidden text-right text-xs text-dim sm:block">{ago(m.at)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </Card>
    </>
  )
}
