import { api } from '../lib/api'
import { ago, explorer, num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Card, ErrorBox, Sk, Stat, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'

/** What Klyro holds against what it still has to pay out. */
export default function Treasury() {
  const { network } = useAdmin()
  const ov = useLoad(() => api.overview(), [])
  const owed = useLoad(() => api.owed(), [])
  const moves = useLoad(() => api.treasuryActivity(), [])
  const held = ov.data?.accounts.deposit
  return (
    <>
      <PageHead title="Treasury" sub="What Klyro holds, and what it still has to deliver or give back." />
      {ov.error && <ErrorBox error={ov.error} onRetry={ov.reload} />}
      {owed.error && <ErrorBox error={owed.error} onRetry={owed.reload} />}
      {!ov.data ? (
        <Sk className="h-40 w-full rounded-xl" />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {Object.entries(ov.data.accounts).map(([key, a]) => {
            const low = key === 'paymaster' && a?.xlm != null && Number(a.xlm) < ov.data!.thresholds.paymasterMinXlm
            return (
              <Card key={key} title={key === 'paymaster' ? 'Paymaster' : 'Deposit account'} aside={a && <Value k="address" v={a.address} network={network} />}>
                {!a ? (
                  <p className="p-4 text-[13px] text-dim">Not set up on this server.</p>
                ) : a.exists === false ? (
                  <p className="p-4 text-[13px] text-bad">Not on the network yet. Fund it.</p>
                ) : (
                  <div className="grid grid-cols-2 gap-4 p-4">
                    <div>
                      <p className="micro">XLM</p>
                      <p className={cx('mt-1 font-display text-2xl font-semibold num', low && 'text-bad')}>{num(a.xlm, 2)}</p>
                    </div>
                    <div>
                      <p className="micro">USDC</p>
                      <p className="mt-1 font-display text-2xl font-semibold num">{num(a.usdc, 2)}</p>
                    </div>
                    {low && <p className="col-span-2 text-[13px] text-bad">Below {ov.data!.thresholds.paymasterMinXlm} XLM. Top it up so fees keep being paid.</p>}
                  </div>
                )}
              </Card>
            )
          })}
        </div>
      )}
      <h2 className="mt-8 mb-3 font-display text-base font-semibold">Still to pay out</h2>
      {!owed.data ? (
        !owed.error && <Sk className="h-24 w-full rounded-xl" />
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Naira purchases to deliver" value={`${num(owed.data.purchases.total, 2)} USDC`} sub={`${owed.data.purchases.n} orders`} to="/r/onramp" />
          <Stat label="Cash-out refunds" value={`${num(owed.data.refunds.total, 2)} USDC`} sub={`${owed.data.refunds.n} orders`} to="/r/cashout" />
          <Stat label="Deposits held" value={`${num(owed.data.deposits.total, 2)} USDC`} sub={`${owed.data.deposits.n} waiting, plus ${num(owed.data.deposits.xlm, 2)} XLM`} to="/inbox?q=depUnmatched" />
          <Stat label="Fees people owe Klyro" value={`${num(owed.data.fees.total, 4)} USDC`} sub={`${owed.data.fees.n} wallets`} to="/r/users?show=fees" />
        </div>
      )}

      {owed.data && held && held.exists !== false && (
        <Card className="mt-4" title="Reconciliation: deposit account">
          <ul className="divide-y divide-line">
            {(
              [
                ['USDC', Number(held.usdc ?? 0), Number(owed.data.deposits.total)],
                ['XLM', Number(held.xlm ?? 0), Number(owed.data.deposits.xlm ?? 0)],
              ] as const
            ).map(([asset, has, due]) => (
              <li key={asset} className="flex flex-wrap justify-between gap-2 px-4 py-2.5 text-[13px]">
                <span>
                  Holds {num(has, 2)} {asset}, owes {num(due, 2)} to people
                </span>
                <span className={cx('font-semibold', has + 1e-7 < due ? 'text-bad' : 'text-mint')}>{has + 1e-7 < due ? `Short by ${num(due - has, 2)} ${asset}` : 'Covered'}</span>
              </li>
            ))}
          </ul>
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
