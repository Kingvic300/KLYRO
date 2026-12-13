import { api } from '../lib/api'
import { num } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Card, ErrorBox, Sk, Stat, cx, useLoad } from '../components/ui'
import { Value } from '../components/Value'
import { PageHead } from './Shell'

/** What Klyro holds against what it still has to pay out. */
export default function Treasury() {
  const { network } = useAdmin()
  const ov = useLoad(() => api.overview(), [])
  const owed = useLoad(() => api.owed(), [])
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
          <Stat label="Deposits held" value={`${num(owed.data.deposits.total, 2)} USDC`} sub={`${owed.data.deposits.n} waiting; XLM is not in this total`} to="/inbox?q=depUnmatched" />
          <Stat label="Fees people owe Klyro" value={`${num(owed.data.fees.total, 4)} USDC`} sub={`${owed.data.fees.n} wallets`} to="/r/users?show=fees" />
        </div>
      )}
    </>
  )
}
