import { api } from '../lib/api'
import { ago, chainName, explorer, num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { assetTone } from '../lib/colors'
import { Card, ErrorBox, Sk, Stat, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'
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
  return (
    <>
      <PageHead title="Treasury" sub="What Klyro holds, and what it still has to deliver or give back." />
      <StellarUpkeep />
      {ov.error && <ErrorBox error={ov.error} onRetry={ov.reload} />}
      {owed.error && <ErrorBox error={owed.error} onRetry={owed.reload} />}
      {ov.data && ov.data.accounts.paymaster?.xlm != null && Number(ov.data.accounts.paymaster.xlm) < ov.data.thresholds.paymasterMinXlm && (
        <p className="mb-4 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[13px] font-medium text-bad">
          The paymaster is below {ov.data.thresholds.paymasterMinXlm} XLM. Top it up so fees keep being paid.
        </p>
      )}
      {all.error ? (
        <ErrorBox error={all.error} onRetry={all.reload} />
      ) : !all.data ? (
        <Sk className="h-48 w-full rounded-xl" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 [&>*]:!rounded-3xl [&>*]:!border-0">
            {[...totals].map(([asset, total]) => (
              <div key={asset} className="card p-4 sm:p-5">
                <p className="text-[13px] font-semibold">{asset}</p>
                <p className="mt-2 font-display text-xl font-semibold text-fg [overflow-wrap:anywhere] num sm:text-2xl">{num(total, 4)}</p>
                <p className="text-xs text-dim">All wallets</p>
              </div>
            ))}
          </div>
          <h2 className="mt-8 mb-3 font-display text-base font-semibold">By wallet</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {all.data.items.map((w) => (
              <Card key={w.wallet + w.chain} title={`${w.wallet}, ${chainName(w.chain)}`} aside={<Value k="address" v={w.address} network={network} />}>
                {w.error ? (
                  <p className="p-4 text-[13px] text-bad">Could not read: {w.error}</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {w.assets.map((a) => (
                      <li key={a.asset} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                        <span className={cx('rounded-md border px-2 py-0.5 text-xs font-semibold', assetTone(a.asset))}>{a.asset}</span>
                        <span className="font-semibold num">{num(a.amount, 7)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>
        </>
      )}
      <EvmGas />

      <h2 className="mt-8 mb-3 font-display text-base font-semibold">Still to pay out</h2>
      {!owed.data ? (
        !owed.error && <Sk className="h-24 w-full rounded-xl" />
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Naira purchases to deliver" value={`${num(owed.data.purchases.total, 2)} USDC`} sub={`${owed.data.purchases.n} orders`} to="/transactions/deposits?type=purchase" />
          <Stat label="Cash-out refunds" value={`${num(owed.data.refunds.total, 2)} USDC`} sub={`${owed.data.refunds.n} orders`} to="/transactions/deposits?type=cashout" />
          <Stat label="Deposits held" value={`${num(owed.data.deposits.total, 2)} USDC`} sub={`${owed.data.deposits.n} waiting; other assets below`} to="/inbox?q=depUnmatched" />
          <Stat label="Fees people owe Klyro" value={`${num(owed.data.fees.total, 4)} USDC`} sub={`${owed.data.fees.n} wallets`} to="/r/users?show=fees" />
        </div>
      )}

      {owed.data && deposit && !deposit.error && (
        <Card className="mt-4" title="Reconciliation: deposit account">
          {!owed.data.byAsset.length ? (
            <p className="px-4 py-3 text-[13px] text-dim">Nothing is being held for anyone.</p>
          ) : (
            <ul className="divide-y divide-line">
              {owed.data.byAsset.map(({ asset, total }) => {
                const has = Number(deposit.assets.find((a) => a.asset === asset)?.amount ?? 0)
                const short = has + 1e-7 < Number(total)
                return (
                  <li key={asset} className="flex flex-wrap justify-between gap-2 px-4 py-2.5 text-[13px]">
                    <span>
                      Holds {num(has, 4)} {asset}, owes {num(total, 4)} to people
                    </span>
                    <span className={cx('font-semibold', short ? 'text-bad' : 'text-mint')}>{short ? `Short by ${num(Number(total) - has, 4)} ${asset}` : 'Covered'}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      )}

      <h2 className="mt-8 mb-3 font-display text-base font-semibold">Money in and out, on chain</h2>
      <Card>
        {moves.error ? (
          <ErrorBox error={moves.error} onRetry={moves.reload} />
        ) : !moves.data ? (
          <Sk className="m-4 h-32" />
        ) : (
          <>
            {moves.data.errors.map((e) => (
              <p key={e} className="border-b border-line px-4 py-2 text-[13px] text-bad">
                Could not read {e}
              </p>
            ))}
            {!moves.data.items.length ? (
              <p className="px-4 py-8 text-center text-[13px] text-dim">No movements found.</p>
            ) : (
              <ul className="max-h-[28rem] divide-y divide-line overflow-y-auto">
                {moves.data.items.map((m, i) => (
                  <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-4 py-2 text-[13px] sm:grid-cols-[7rem_minmax(0,1fr)_10rem_5rem]">
                    <span className="hidden text-dim sm:block">{m.account === 'paymaster' ? 'Paymaster' : 'Deposits'}</span>
                    <span className="truncate">
                      {m.dir === 'in' ? 'From ' : 'To '}
                      <span className="font-mono text-xs">{m.other ? `${m.other.slice(0, 6)}…${m.other.slice(-6)}` : 'unknown'}</span>
                    </span>
                    <a href={explorer(network, 'tx', m.txHash)} target="_blank" rel="noreferrer" className={cx('text-right font-semibold num hover:underline', m.dir === 'in' && 'text-mint')}>
                      {m.dir === 'in' ? '+' : '−'}
                      {num(m.amount, 7)} {m.asset}
                    </a>
                    <span className="hidden text-right text-xs text-dim sm:block">{ago(m.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
    </>
  )
}
