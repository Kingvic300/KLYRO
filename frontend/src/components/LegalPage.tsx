/** The page both legal documents share: contents on the left, each section across the full width. */
import { useEffect, type ReactNode } from 'react'
import { Footer, SiteNav } from '../pages/Landing'
import type { Block, LegalDoc } from '../lib/legal'

export function LegalPage({ doc, other, providers }: { doc: LegalDoc; other: { label: string; href: string }; providers?: ReactNode }) {
  const date = new Date(`${doc.updated}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  // The browser looks for the section before the page has drawn it, so a link such as /terms#providers is followed here,
  // once the fonts are in: they change how tall the text above it is.
  useEffect(() => {
    const id = location.hash.slice(1)
    if (id) void document.fonts.ready.then(() => document.getElementById(id)?.scrollIntoView({ behavior: 'instant' }))
  }, [])
  const contents = doc.sections.map((s) => (
    <li key={s.id}>
      <a href={`#${s.id}`} className="block rounded-lg px-3 py-1.5 text-sm text-dim hover:bg-raise hover:text-fg">
        {s.title}
      </a>
    </li>
  ))
  return (
    <div className="relative">
      <SiteNav />
      <main data-no-motion className="w-full px-5 pt-10 pb-24 sm:px-8 2xl:px-16">
        <header className="grid gap-x-12 gap-y-4 lg:grid-cols-2 lg:items-end">
          <div>
            <h1 className="font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl">{doc.title}</h1>
            <p className="mt-4 text-sm text-dim">
              Last updated {date}. See also the{' '}
              <a href={other.href} className="font-medium text-fg underline underline-offset-2">
                {other.label}
              </a>
              .
            </p>
          </div>
          <p className="text-lg leading-relaxed text-dim">{doc.intro}</p>
        </header>
        <dl className="mt-10 grid gap-px overflow-hidden rounded-3xl bg-fg/15 sm:grid-cols-2 xl:grid-cols-4">
          {doc.short.map(([k, v]) => (
            <div key={k} className="bg-fg p-6 text-ink">
              <dt className="font-display text-lg font-semibold">{k}</dt>
              <dd className="mt-2 text-sm leading-relaxed opacity-75">{v}</dd>
            </div>
          ))}
        </dl>
        <details className="mt-8 rounded-2xl border border-line bg-panel p-3 lg:hidden">
          <summary className="cursor-pointer px-3 py-2 font-medium">Contents</summary>
          <ul className="mt-1">{contents}</ul>
        </details>
        <div className="mt-6 lg:mt-12 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-12 2xl:gap-20">
          <nav aria-label="Contents" className="hidden lg:block">
            <ul className="sticky top-24 max-h-[calc(100vh-7rem)] overflow-y-auto pb-6">{contents}</ul>
          </nav>
          <div>
            {doc.sections.map((s) => (
              <section key={s.id} id={s.id} className="scroll-mt-24 border-t border-line py-9 first:border-t-0 lg:first:pt-0 xl:grid xl:grid-cols-[16rem_minmax(0,1fr)] xl:gap-10">
                <h2 className="font-display text-xl font-semibold">{s.title}</h2>
                <div className="mt-4 space-y-5 xl:mt-0">
                  {groups(s.body).map((g, i) => (
                    <Part key={i} part={g} />
                  ))}
                  {s.providers && providers}
                </div>
              </section>
            ))}
          </div>
        </div>
      </main>
      <Footer />
    </div>
  )
}

/** Neighbouring paragraphs go side by side on a wide screen, so the text fills the page without lines too long to read. */
function groups(body: Block[]): (string[] | Exclude<Block, string>)[] {
  const out: (string[] | Exclude<Block, string>)[] = []
  for (const b of body) {
    const last = out.at(-1)
    if (typeof b !== 'string') out.push(b)
    else if (Array.isArray(last)) last.push(b)
    else out.push([b])
  }
  return out
}

function Part({ part }: { part: string[] | Exclude<Block, string> }) {
  if (Array.isArray(part))
    return (
      <div className={part.length > 1 ? 'grid gap-x-10 gap-y-4 2xl:grid-cols-2' : undefined}>
        {part.map((p) => (
          <p key={p} className="leading-relaxed text-dim">
            {p}
          </p>
        ))}
      </div>
    )
  if ('list' in part)
    return (
      <ul className="grid list-disc gap-x-14 gap-y-2.5 pl-5 text-dim marker:text-acid lg:grid-cols-2">
        {part.list.map((l) => (
          <li key={l} className="pl-1 leading-relaxed">
            {l}
          </li>
        ))}
      </ul>
    )
  return (
    <dl className="overflow-hidden rounded-2xl border border-line bg-panel">
      {part.rows.map(([k, v]) => (
        <div key={k} className="grid gap-1 border-t border-line px-5 py-4 first:border-t-0 sm:grid-cols-[14rem_minmax(0,1fr)] sm:gap-8">
          <dt className="font-medium">{k}</dt>
          <dd className="leading-relaxed text-dim">{v}</dd>
        </div>
      ))}
    </dl>
  )
}
