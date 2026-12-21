import { Footer, SiteNav } from './Landing'
import { CHANGELOG, POLICY, type Kind } from '../lib/changelog'
import { cx } from '../components/ui'

const TONE: Record<Kind, string> = {
  breaking: 'bg-bad/15 text-bad',
  added: 'bg-mint/15 text-mint',
  changed: 'bg-raise text-fg',
  deprecated: 'bg-warn/15 text-warn',
  fixed: 'bg-raise text-dim',
}

/** Dated changes to the Klyro wallet and the Klyro Connect API, webhooks and popup. */
export default function Changelog() {
  return (
    <div className="relative">
      <SiteNav />
      <main className="w-full px-5 pt-10 pb-24 sm:px-8 2xl:px-16">
        <h1 className="font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl">Changelog</h1>
        <p className="mt-4 text-dim">Changes to the Klyro wallet and to the Klyro Connect API, webhooks and popup, newest first. The promises below are for Connect.</p>
        <ul className="mt-6 grid gap-x-8 gap-y-1.5 rounded-2xl border border-line bg-panel p-5 text-sm lg:grid-cols-3">
          {POLICY.map((p) => (
            <li key={p} className="flex gap-2">
              <span className="mt-2 size-1 shrink-0 rounded-full bg-dim" /> {p}
            </li>
          ))}
        </ul>
        {CHANGELOG.map((e) => (
          // Wide screens: the date in its own column, the changes two across.
          <section key={e.date} id={e.date} className="mt-12 border-t border-line pt-8 lg:grid lg:grid-cols-[12rem_1fr] lg:gap-8">
            <h2 className="font-mono text-sm text-dim lg:sticky lg:top-24 lg:self-start">
              <a href={`#${e.date}`}>{new Date(`${e.date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</a>
            </h2>
            <ul className="mt-4 grid gap-x-10 gap-y-6 lg:mt-0 xl:grid-cols-2">
              {e.items.map((i) => (
                <li key={i.title}>
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    <span className={cx('rounded-full px-2 py-0.5 font-mono text-xs', TONE[i.kind])}>{i.kind}</span>
                    <span className="rounded-full border border-line px-2 py-0.5 font-mono text-xs text-dim">{i.area === 'app' ? 'app' : 'connect'}</span>
                    {i.title}
                  </p>
                  <p className="mt-1.5 text-sm leading-relaxed text-dim">{i.body}</p>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
      <Footer />
    </div>
  )
}
