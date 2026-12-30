/** Public status page: which services Klyro depends on are answering now, and which coins are limited. */
import { Footer, SiteNav } from './Landing'
import { Skeleton, cx } from '../components/ui'
import { TokenLogo } from '../components/TokenLogo'
import { useStatus, type ServiceState } from '../lib/status'

const WORD: Record<ServiceState, string> = { ok: 'Working', down: 'Not working', unknown: 'Not checked' }
const TONE: Record<ServiceState, string> = { ok: 'bg-mint/15 text-mint', down: 'bg-bad/15 text-bad', unknown: 'bg-raise text-dim' }
const time = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export default function Status() {
  const { status, failed } = useStatus()
  const title = failed ? "Klyro's server is not answering" : !status ? 'Checking' : status.state === 'ok' ? 'Everything is working' : status.state === 'down' ? 'Some things are not working' : 'Some services have not been checked'
  return (
    <div className="relative">
      <SiteNav />
      <main className="mx-auto w-full max-w-3xl px-5 pt-10 pb-24 sm:px-8">
        <h1 className="font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl">Status</h1>
        <p role="status" className="mt-4 text-lg font-medium">{title}</p>
        <p className="mt-1 text-sm text-dim">
          {failed ? 'Try again in a minute. If you already sent money, do not send it again.' : status?.checkedAt ? `Last checked ${time(status.checkedAt)}. Klyro checks every minute.` : 'Klyro checks every minute.'}
        </p>
        {!status && !failed && <Skeleton className="mt-8 h-72 w-full rounded-2xl" />}
        {status && !failed && (
          <>
            <ul className="mt-8 divide-y divide-line rounded-2xl border border-line bg-panel">
              {status.services.map((s) => (
                <li key={s.id} className="flex items-start justify-between gap-4 p-5">
                  <div className="min-w-0">
                    <p className="font-medium">{s.name}</p>
                    <p className="mt-0.5 text-sm text-dim">{s.affects}</p>
                    {s.state === 'down' && s.since && <p className="mt-1 text-sm text-bad">Since {time(s.since)}</p>}
                  </div>
                  <span className={cx('shrink-0 rounded-full px-2.5 py-1 text-xs font-medium', TONE[s.state])}>{WORD[s.state]}</span>
                </li>
              ))}
            </ul>
            {status.coins.length > 0 && (
              <section className="mt-10">
                <h2 className="font-display text-xl font-semibold">Coins with limits right now</h2>
                <ul className="mt-4 divide-y divide-line rounded-2xl border border-line bg-panel">
                  {status.coins.map((c) => (
                    <li key={`${c.symbol}-${c.network}`} className="flex items-center gap-3 p-4 text-sm">
                      <TokenLogo symbol={c.symbol} className="size-7" />
                      <p className="min-w-0 flex-1 font-medium">{c.symbol} on {c.network}</p>
                      <p className="text-right text-dim">{!c.receive && !c.send ? 'Unavailable' : !c.receive ? "Can't be brought in" : !c.send ? "Can't be sent" : `Bring in at least $${c.minUsd}`}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </main>
      <Footer />
    </div>
  )
}
