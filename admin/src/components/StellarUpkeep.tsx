import { api } from '../lib/api'
import { ago } from '../lib/format'
import { Card, CopyText, Sk, cx, useLoad } from './ui'

/** The days after which Stellar stops running an entry that nobody has paid rent on. */
const WARN_DAYS = 14

/**
 * When the shared Stellar contract code runs out of rent, and whether the fee account that pays for it can.
 * The server renews the code by itself once fewer than the set number of days remain; this shows when that
 * is about to fail, and what to fund.
 */
export function StellarUpkeep() {
  const d = useLoad(() => api.stellarUpkeep(), [])
  if (d.error) return null
  if (!d.data) return <Sk className="mb-4 h-24 w-full rounded-xl" />
  const u = d.data
  if (u.at === null) {
    return (
      <p className="mb-4 rounded-xl border border-line px-4 py-3 text-[13px] text-dim">
        Stellar rent has not been checked yet. The check runs every hour once the server's background jobs are on.
      </p>
    )
  }
  const short = u.rent.filter((r) => r.daysLeft === null || r.daysLeft < WARN_DAYS)
  const low = u.paymaster.lowXlm || u.paymaster.lowUsdc
  const bad = short.length > 0 || low
  return (
    <>
      {bad && (
        <div className="mb-4 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[13px] font-medium text-bad" role="alert">
          {short.length > 0 && <p>Stellar rent for {short.map((r) => r.name).join(', ')} is about to run out. If it does, every Klyro wallet stops working until it is restored.</p>}
          {u.paymaster.lowXlm && <p>The Stellar fee account is low on XLM. It pays the rent, so fund it now.</p>}
          {u.paymaster.lowUsdc && <p>The Stellar fee account is low on USDC.</p>}
        </div>
      )}
      <Card className="mb-4" title="Stellar rent and fee account" aside={<span className="text-xs text-dim">Checked {ago(u.at)}</span>}>
        <ul className="divide-y divide-line">
          {u.rent.map((r) => (
            <li key={r.name} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
              <span>{r.name}</span>
              <span className={cx('font-semibold num', r.daysLeft === null || r.daysLeft < WARN_DAYS ? 'text-bad' : 'text-mint')}>{r.daysLeft === null ? 'Not found' : `${r.daysLeft} days left`}</span>
            </li>
          ))}
          <li className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
            <span>Fee account XLM</span>
            <span className={cx('font-semibold num', u.paymaster.lowXlm && 'text-bad')}>{u.paymaster.xlm}</span>
          </li>
          <li className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
            <span>Fee account USDC</span>
            <span className={cx('font-semibold num', u.paymaster.lowUsdc && 'text-bad')}>{u.paymaster.usdc}</span>
          </li>
        </ul>
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3 text-xs text-dim">
          <span>Fund it by sending XLM to</span>
          <CopyText value={u.paymaster.address} display={`${u.paymaster.address.slice(0, 6)}…${u.paymaster.address.slice(-6)}`} />
        </div>
      </Card>
    </>
  )
}
