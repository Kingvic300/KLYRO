/** The developer docs: one page for each topic, from lib/docs.ts, with search, a copy button and read-only calls to try. */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { motion } from 'motion/react'
import { ArrowLeft, ArrowRight, Check, ChevronDown, Copy, FileText, Menu, Play, Search } from 'lucide-react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { Footer, SiteNav } from './Landing'
import { cx } from '../components/ui'
import { Spin } from '../components/Spin'
import { NetworkLogo } from '../components/TokenLogo'
import { PageArt } from '../components/PageArt'
import { Stroke } from '../components/Stroke'
import { API_URL } from '../lib/api'
import { DOCS, LIVE_CALLS, docMarkdown, docPath, docText, type Block, type DocPage } from '../lib/docs'

/** Tiny highlighter: strings, comments, keywords. */
function highlight(code: string) {
  // Two slashes inside an address are not a comment.
  const re = /((?<!:)\/\/[^\n]*)|('(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(import|from|const|await|new|async|return|export|function|if|throw)\b|\b(\d+(?:\.\d+)?)\b/g
  const out: (string | { t: string; c: string })[] = []
  let last = 0
  for (const m of code.matchAll(re)) {
    if (m.index! > last) out.push(code.slice(last, m.index))
    const c = m[1] ? 'text-faint' : m[2] ? 'text-acid-ink' : m[3] ? 'text-[#b8a4ff]' : 'text-warn'
    out.push({ t: m[0], c })
    last = m.index! + m[0].length
  }
  out.push(code.slice(last))
  return out.map((p, i) => (typeof p === 'string' ? p : <span key={i} className={p.c}>{p.t}</span>))
}

export function Snippet({ code, file }: { code: string; file?: string }) {
  const [done, setDone] = useState(false)
  return (
    <div className="theme-dark overflow-hidden rounded-card border border-line bg-panel text-fg shadow-[var(--k-shadow)]">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="font-mono text-xs text-dim">{file ?? 'ts'}</span>
        <button
          onClick={() => {
            navigator.clipboard.writeText(code)
            setDone(true)
            setTimeout(() => setDone(false), 1200)
          }}
          className="text-faint hover:text-acid-ink"
          aria-label="Copy code"
        >
          {done ? <Check className="size-3.5 text-acid-ink" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      <pre className="p-4 font-mono text-[12.5px] leading-[1.7] text-fg whitespace-pre-wrap [overflow-wrap:anywhere]">
        <code>{highlight(code)}</code>
      </pre>
    </div>
  )
}

gsap.registerPlugin(useGSAP)

/* ---------------------------------------------------------------- content */

const link = 'font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg'
const APP_ROUTE = /^\/(developers|console)/

/** `code`, **bold** and [links](/path) inside a line of text. */
function Inline({ text }: { text: string }) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g).map((t, i): ReactNode => {
    if (t.startsWith('`')) return <code key={i}>{t.slice(1, -1)}</code>
    if (t.startsWith('**')) return <b key={i}>{t.slice(2, -2)}</b>
    const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)
    if (!m) return <Fragment key={i}>{t}</Fragment>
    return APP_ROUTE.test(m[2]!) ? <Link key={i} to={m[2]!} className={link}>{m[1]}</Link> : <a key={i} href={m[2]} className={link}>{m[1]}</a>
  })
}

function Networks({ names }: { names: string }) {
  return (
    <span className="flex flex-col gap-1.5 font-sans text-sm">
      {names.split(', ').map((n) => (
        <span key={n} className="flex items-center gap-2">
          <NetworkLogo network={n === 'Gno.land' ? 'gno' : n} className="size-5 shrink-0" /> {n}
        </span>
      ))}
    </span>
  )
}

function Table({ t }: { t: Extract<Block, { rows: unknown }> }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-line">
      <table className="stack-table w-full text-left text-sm">
        <thead className="bg-raise text-dim">
          <tr>{t.head.map((h) => <th key={h} className="px-4 py-2.5 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {t.rows.map(([a, b, c]) => (
            <tr key={a} className="border-t border-line align-top">
              <td data-label={t.head[0]} className={cx('stack-block px-4 py-3 font-mono text-[13px] font-medium text-fg', t.networks ? 'whitespace-nowrap' : '[overflow-wrap:anywhere]')}>{t.networks ? <Networks names={a} /> : a}</td>
              <td data-label={t.head[1]} className={cx('stack-block px-4 py-3 text-dim [overflow-wrap:anywhere]', !t.prose && 'font-mono text-[12.5px]', !b && 'max-sm:hidden!')}>{b}</td>
              <td data-label={t.head[2]} className="stack-block px-4 py-3 text-dim">{c}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const idOf = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, '-')

function Content({ b }: { b: Block }) {
  if ('h' in b)
    return (
      <h2 id={idOf(b.h)} className="scroll-mt-28 pt-6 font-display text-2xl font-semibold tracking-tight text-fg">
        <a href={`#${idOf(b.h)}`} className="hover:underline hover:decoration-line-strong hover:decoration-2 hover:underline-offset-[6px]"><Stroke wrap>{b.h}</Stroke></a>
      </h2>
    )
  if ('p' in b) return <p className="max-w-[72ch]"><Inline text={b.p} /></p>
  if ('note' in b) return <p role="note" className="rounded-2xl bg-raise px-5 py-4 text-fg"><Inline text={b.note} /></p>
  if ('code' in b) return <Snippet code={b.code} file={b.file} />
  if ('live' in b) return <Playground />
  return <Table t={b} />
}

/* ---------------------------------------------------------------- try it live */

const API = API_URL ?? 'https://api.klyro.usestakesync.xyz'

/** Reads from the live API. None of these needs a key or moves money. */
function Playground() {
  const [out, setOut] = useState('// Pick a call. It reads from the live API.')
  const [busy, setBusy] = useState<string | null>(null)

  async function run(path: string) {
    setBusy(path)
    const t = performance.now()
    try {
      const r = await fetch(API + path)
      const body = JSON.stringify(await r.json(), null, 2)
      setOut(`// GET ${path}: ${r.status}, ${Math.round(performance.now() - t)} ms\n${body}`)
    } catch {
      setOut(`// GET ${path}\n// The API could not be reached. Check your connection and try again.`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <ul className="grid gap-2 sm:grid-cols-2">
        {LIVE_CALLS.map((x) => (
          <li key={x.path}>
            <button onClick={() => run(x.path)} disabled={!!busy} className="flex w-full items-center gap-3 rounded-xl border border-line bg-panel px-3.5 py-3 text-left transition-colors hover:border-fg disabled:opacity-60">
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-acid text-on-acid">
                {busy === x.path ? <Spin className="size-3.5" /> : <Play className="size-3.5" />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-fg">{x.label}</span>
                <span className="block truncate font-mono text-xs text-dim">{x.path}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="theme-dark min-w-0 overflow-hidden rounded-card border border-line bg-panel text-fg">
        <div className="border-b border-line px-4 py-2.5 font-mono text-xs text-dim">response</div>
        <pre aria-live="polite" className="max-h-[520px] min-h-40 overflow-y-auto p-4 font-mono text-[12.5px] leading-[1.7] whitespace-pre-wrap [overflow-wrap:anywhere]">{out}</pre>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- around the page */

/** Copies the page as Markdown. The menu holds the plain-text file and two assistants that open with it. */
function CopyPage({ d }: { d: DocPage }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false)
    }
    addEventListener('pointerdown', away)
    addEventListener('keydown', away)
    return () => {
      removeEventListener('pointerdown', away)
      removeEventListener('keydown', away)
    }
  }, [open])
  const copy = () =>
    navigator.clipboard.writeText(docMarkdown(d)).then(() => setState('done'), () => setState('failed')).then(() => setTimeout(() => setState('idle'), 1600))
  const ask = encodeURIComponent(`Read https://klyro.usestakesync.xyz${docText(d)} and help me use it.`)
  const item = 'flex min-h-11 items-center gap-2.5 rounded-xl px-3 text-sm hover:bg-raise'
  return (
    <div ref={box} className="relative inline-flex shrink-0">
      <button onClick={copy} className="inline-flex h-11 items-center gap-2 rounded-l-full border border-line-strong pr-3 pl-4 text-sm font-medium hover:bg-raise">
        {state === 'done' ? <Check className="size-4 text-mint" /> : <Copy className="size-4" />}
        <span aria-live="polite">{state === 'done' ? 'Copied' : state === 'failed' ? 'Could not copy' : 'Copy page'}</span>
      </button>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label="More ways to use this page" className="grid h-11 w-11 place-items-center rounded-r-full border border-l-0 border-line-strong hover:bg-raise">
        <ChevronDown className={cx('size-4 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute top-full left-0 z-20 mt-2 w-60 rounded-2xl border border-line bg-panel p-1.5 shadow-[var(--k-shadow)] sm:right-0 sm:left-auto">
          <a href={docText(d)} target="_blank" rel="noreferrer" className={item}><FileText className="size-4" /> View as plain text</a>
          <a href={`https://claude.ai/new?q=${ask}`} target="_blank" rel="noreferrer" className={item}><ArrowRight className="size-4" /> Ask Claude about it</a>
          <a href={`https://chatgpt.com/?q=${ask}`} target="_blank" rel="noreferrer" className={item}><ArrowRight className="size-4" /> Ask ChatGPT about it</a>
        </div>
      )}
    </div>
  )
}

const TEXT = new Map(DOCS.map((d) => [d.slug, docMarkdown(d).toLowerCase()]))

/** Every page by group, with a search over their full text. */
function Sidebar({ slug, onPick }: { slug: string; onPick?: () => void }) {
  const [q, setQ] = useState('')
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return DOCS.filter((d) => words.every((w) => TEXT.get(d.slug)!.includes(w)))
  }, [q])
  return (
    <>
      <label className="flex h-11 items-center gap-2 rounded-xl border border-line-strong px-3 focus-within:border-fg">
        <Search className="size-4 shrink-0 text-dim" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the docs" aria-label="Search the docs" className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-faint lg:text-sm" />
      </label>
      <nav className="mt-6 space-y-6" aria-label="Developer docs">
        {!found.length && <p className="text-sm text-dim">Nothing found. Try a route, such as payouts, or an error code.</p>}
        {[...new Set(found.map((d) => d.group))].map((g) => (
          <div key={g}>
            <p className="mb-1 pl-3 text-sm font-semibold">{g}</p>
            <ul>
              {found.filter((d) => d.group === g).map((d) => (
                <li key={d.slug}>
                  <Link to={docPath(d)} onClick={onPick} aria-current={d.slug === slug ? 'page' : undefined} className={cx('relative flex min-h-9 items-center rounded-lg px-3 py-1.5 text-sm transition-colors max-lg:min-h-11', d.slug === slug ? 'bg-raise font-semibold text-fg' : 'text-dim hover:text-fg')}>
                    {d.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </>
  )
}

function OnThisPage({ d }: { d: DocPage }) {
  const heads = d.blocks.flatMap((b) => ('h' in b ? [b.h] : []))
  const [active, setActive] = useState(heads[0])
  useEffect(() => {
    const mark = () => setActive([...heads].reverse().find((h) => (document.getElementById(idOf(h))?.getBoundingClientRect().top ?? 1e9) < 160) ?? heads[0])
    mark()
    addEventListener('scroll', mark, { passive: true })
    return () => removeEventListener('scroll', mark)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d])
  if (heads.length < 2) return null
  return (
    <nav aria-label="On this page">
      <p className="pl-3 text-sm font-semibold">On this page</p>
      <ul className="mt-1">
        {heads.map((h) => (
          <li key={h}>
            <a href={`#${idOf(h)}`} className={cx('relative block py-1.5 pl-3 text-sm transition-colors', active === h ? 'text-fg' : 'text-dim hover:text-fg')}>
              {active === h && <motion.span layoutId="docs-marker" className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              {h}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/* ---------------------------------------------------------------- page */

export default function Developers() {
  const { page = '' } = useParams()
  const i = DOCS.findIndex((d) => d.slug === page)
  const d = DOCS[i]
  const [menu, setMenu] = useState(false)
  const main = useRef<HTMLElement>(null)
  // A quick settle on each new page: short, because people come here to read. No transform is left behind.
  useGSAP(
    () => {
      if (!main.current) return
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        gsap.from([...main.current!.children], { opacity: 0, y: 12, duration: 0.4, stagger: 0.05, ease: 'power3.out', clearProps: 'opacity,transform' })
      })
    },
    { dependencies: [page], scope: main, revertOnUpdate: true },
  )
  useEffect(() => {
    if (!d) return
    const was = document.title
    document.title = `${d.title} | Klyro developers`
    if (!location.hash) scrollTo(0, 0)
    else document.getElementById(location.hash.slice(1))?.scrollIntoView()
    return () => void (document.title = was)
  }, [d])
  if (!d) return <Navigate to="/developers" replace />
  const prev = DOCS[i - 1]
  const next = DOCS[i + 1]

  return (
    <div className="relative">
      <SiteNav />
      <div className="grid w-full grid-cols-[minmax(0,1fr)] gap-x-10 px-5 pt-6 pb-20 sm:px-8 lg:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[240px_minmax(0,1fr)_200px] xl:gap-x-14 2xl:px-16">
        <aside className="hidden lg:block">
          <div className="sticky top-24 max-h-[calc(100dvh-7rem)] overflow-y-auto pr-1 pb-6"><Sidebar slug={page} /></div>
        </aside>

        <div className="mb-8 lg:hidden">
          <button onClick={() => setMenu(!menu)} aria-expanded={menu} className="flex h-12 w-full items-center gap-3 rounded-2xl border border-line-strong px-4 text-left font-medium">
            <Menu className="size-4 shrink-0" /> <span className="min-w-0 flex-1 truncate">{d.title}</span> <ChevronDown className={cx('size-4 shrink-0 transition-transform', menu && 'rotate-180')} />
          </button>
          {menu && <div className="mt-3 rounded-2xl border border-line bg-panel p-4"><Sidebar slug={page} onPick={() => setMenu(false)} /></div>}
        </div>

        <main ref={main} className="min-w-0" data-no-motion key={d.slug}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <h1 className="min-w-0 font-display text-4xl leading-tight font-bold tracking-[-0.03em] sm:text-5xl">{d.title}</h1>
            <CopyPage d={d} />
          </div>
          <div className={cx(!d.slug && 'grid gap-8 sm:grid-cols-[1fr_minmax(180px,300px)] sm:items-center')}>
          <div>
          <p className="mt-4 max-w-[62ch] text-lg leading-relaxed text-dim">{d.intro}</p>
          {!d.slug && (
            <div className="mt-6 flex flex-wrap gap-3">
              <Link to="/developers/apply" className="inline-flex h-12 items-center gap-2 rounded-full bg-acid px-6 font-semibold text-on-acid hover:bg-acid-hi">Request access <ArrowRight className="size-4" /></Link>
              <Link to="/console" className="inline-flex h-12 items-center rounded-full border border-line-strong px-6 font-medium hover:border-fg">Open the console</Link>
            </div>
          )}
          </div>
          {!d.slug && <PageArt art="code" className="max-w-[220px] max-sm:mx-auto sm:max-w-none" />}
          </div>
          <div className="mt-8 space-y-5 text-base leading-relaxed text-dim [&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:bg-raise [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.85em] [&_:not(pre)>code]:text-fg [&_:not(pre)>code]:[box-decoration-break:clone] [&_[role=note]_code]:bg-panel">
            {d.blocks.map((b, k) => <Content key={k} b={b} />)}
          </div>
          <nav aria-label="Previous and next page" className="mt-14 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
            {prev ? <Link to={docPath(prev)} className="rounded-2xl border border-line p-4 transition-colors hover:border-fg"><span className="flex items-center gap-1.5 text-sm text-dim"><ArrowLeft className="size-4" /> Previous</span><span className="mt-1 block font-medium">{prev.title}</span></Link> : <span className="max-sm:hidden" />}
            {next && <Link to={docPath(next)} className="rounded-2xl border border-line p-4 text-right transition-colors hover:border-fg"><span className="flex items-center justify-end gap-1.5 text-sm text-dim">Next <ArrowRight className="size-4" /></span><span className="mt-1 block font-medium">{next.title}</span></Link>}
          </nav>
        </main>

        <aside className="hidden xl:block"><div className="sticky top-24"><OnThisPage key={d.slug} d={d} /></div></aside>
      </div>
      <Footer />
    </div>
  )
}
