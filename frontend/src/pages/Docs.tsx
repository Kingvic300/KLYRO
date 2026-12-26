/** The developer docs: one page for each topic, from lib/docs.ts, with their own header, tabs, search, a copy button and calls to try. */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { motion } from 'motion/react'
import { ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, Banknote, Bell, Braces, Check, ChevronDown, Copy, FileText, HandCoins, History, Info, KeyRound, LayoutDashboard, LifeBuoy, Link2, List, Menu, Network, Play, ReceiptText, Rocket, Search, Send, TriangleAlert, UserRound, Workflow, X, type LucideIcon } from 'lucide-react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { Logo } from '../components/Logo'
import { Snippet } from '../components/Snippet'
import { ThemeToggle, cx } from '../components/ui'
import { Spin } from '../components/Spin'
import { NetworkLogo } from '../components/TokenLogo'
import { API_URL } from '../lib/api'
import { DOCS, LIVE_CALLS, TABS, cardPath, docMarkdown, docPath, docText, type Block, type DocPage } from '../lib/docs'

gsap.registerPlugin(useGSAP)

const ICONS: Record<string, LucideIcon> = {
  '': Rocket, networks: Network, 'naira-in': Banknote, 'payment-requests': ReceiptText, 'klyro-id': UserRound, 'naira-out': Send, 'klyro-payouts': HandCoins, swaps: ArrowLeftRight, popup: Workflow, webhooks: Bell,
  api: List, errors: TriangleAlert, try: Play, sdks: Braces, help: LifeBuoy, '/changelog': History, '/developers/apply': KeyRound,
}

/* ---------------------------------------------------------------- content */

const link = 'font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg'
const APP_ROUTE = /^\/(docs|developers|console)/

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
      <h2 id={idOf(b.h)} className="scroll-mt-32 pt-8 font-display text-2xl font-semibold tracking-tight text-fg">
        <a href={`#${idOf(b.h)}`} className="hover:underline hover:decoration-line-strong hover:decoration-2 hover:underline-offset-[6px]">{b.h}</a>
      </h2>
    )
  if ('p' in b) return <p className="max-w-[72ch]"><Inline text={b.p} /></p>
  if ('note' in b) {
    const Icon = b.tone ? TriangleAlert : Info
    return (
      <div role="note" className={cx('flex gap-3 rounded-2xl px-5 py-4 text-fg', b.tone ? 'bg-warn/12' : 'bg-raise')}>
        <Icon className={cx('mt-1 size-[18px] shrink-0', b.tone ? 'text-warn' : 'text-dim')} />
        <p className="min-w-0"><Inline text={b.note} /></p>
      </div>
    )
  }
  if ('tabs' in b) return <Snippet tabs={b.tabs} />
  if ('cards' in b)
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {b.cards.map((c) => {
          const Icon = ICONS[c.to] ?? ArrowRight
          return (
            <Link key={c.to} to={cardPath(c.to)} className="group rounded-3xl border border-line p-5 transition-colors hover:border-fg sm:p-6">
              <Icon className="size-6 text-fg" strokeWidth={1.7} />
              <span className="mt-4 block text-lg font-semibold text-fg">{c.title}</span>
              <span className="mt-0.5 block">{c.body}</span>
            </Link>
          )
        })}
      </div>
    )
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

/* ---------------------------------------------------------------- search */

type Hit = { to: string; page: string; title: string; text: string }
const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*]/g, '')
/** One entry for each page and each heading, with the text under it. */
const INDEX: Hit[] = DOCS.flatMap((d) => {
  const hits: Hit[] = [{ to: docPath(d), page: d.group, title: d.title, text: d.intro }]
  for (const b of d.blocks) {
    if ('h' in b) hits.push({ to: `${docPath(d)}#${idOf(b.h)}`, page: d.title, title: b.h, text: '' })
    else hits.at(-1)!.text += ' ' + plain('p' in b ? b.p : 'note' in b ? b.note : 'rows' in b ? b.rows.flat().join(' ') : 'cards' in b ? b.cards.map((c) => c.title).join(' ') : 'code' in b ? b.code : '')
  }
  return hits
})

function find(q: string): Hit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return INDEX.filter((h) => !h.to.includes('#')).slice(0, 7)
  const score = (h: Hit) => words.reduce((n, w) => n + (h.title.toLowerCase().includes(w) ? 3 : 0) + (h.page.toLowerCase().includes(w) ? 1 : 0), 0)
  return INDEX.filter((h) => words.every((w) => `${h.title} ${h.page} ${h.text}`.toLowerCase().includes(w))).sort((a, b) => score(b) - score(a)).slice(0, 12)
}

/** The part of the text around the first word found. */
function around(text: string, q: string) {
  const w = q.toLowerCase().split(/\s+/).find(Boolean)
  const at = w ? text.toLowerCase().indexOf(w) : 0
  const from = Math.max(0, at - 40)
  return (from ? '…' : '') + text.slice(from, from + 120).trim()
}

function SearchBox({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const go = useNavigate()
  const hits = useMemo(() => find(q), [q])
  useEffect(() => box.current?.showModal(), [])
  const open = (h?: Hit) => {
    if (!h) return
    onClose()
    go(h.to)
  }
  return (
    <dialog ref={box} onClose={onClose} onClick={(e) => e.target === box.current && onClose()} aria-label="Search the docs" className="mx-auto mt-[10vh] w-[min(94vw,680px)] overflow-hidden rounded-3xl border border-line bg-panel p-0 text-fg shadow-[var(--k-shadow-3)] backdrop:bg-black/50">
      <div className="flex items-center gap-3 border-b border-line px-5">
        <Search className="size-5 shrink-0 text-dim" />
        <input
          autoFocus
          type="search"
          value={q}
          onChange={(e) => (setQ(e.target.value), setAt(0))}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setAt(Math.min(hits.length - 1, at + 1)))
            if (e.key === 'ArrowUp') (e.preventDefault(), setAt(Math.max(0, at - 1)))
            if (e.key === 'Enter') open(hits[at])
          }}
          placeholder="Search a route, a topic or an error code"
          aria-label="Search the docs"
          className="h-16 min-w-0 flex-1 bg-transparent text-lg outline-none placeholder:text-faint [&::-webkit-search-cancel-button]:hidden"
        />
        <button onClick={onClose} aria-label="Close search" className="grid size-11 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg"><X className="size-5" /></button>
      </div>
      <ul className="max-h-[60vh] overflow-y-auto p-2">
        {!hits.length && <li className="px-4 py-6 text-dim">Nothing found. Try a route, such as payouts, or an error code.</li>}
        {hits.map((h, i) => (
          <li key={h.to}>
            <button onClick={() => open(h)} onPointerMove={() => setAt(i)} aria-current={i === at || undefined} className={cx('block w-full rounded-2xl px-4 py-3 text-left', i === at && 'bg-raise')}>
              <span className="flex items-baseline gap-2"><span className="font-semibold">{h.title}</span> <span className="truncate text-sm text-dim">{h.page}</span></span>
              <span className="mt-0.5 block truncate text-sm text-dim">{around(h.text, q)}</span>
            </button>
          </li>
        ))}
      </ul>
    </dialog>
  )
}

/* ---------------------------------------------------------------- page */

const OUT = [
  { to: '/console', label: 'Developer console', icon: LayoutDashboard },
  { to: '/changelog', label: 'Changelog', icon: History },
  { to: '/llms.txt', label: 'llms.txt for AI', icon: FileText },
]

function Sidebar({ d }: { d: DocPage }) {
  const mine = DOCS.filter((x) => (x.tab ?? 'docs') === (d.tab ?? 'docs'))
  return (
    <>
      <ul className="space-y-1">
        {OUT.map((o) => (
          <li key={o.to}>
            <a href={o.to} className="group flex min-h-10 items-center gap-3 rounded-xl text-[15px] text-dim hover:text-fg">
              <span className="grid size-8 place-items-center rounded-lg border border-line group-hover:border-line-strong"><o.icon className="size-4" /></span> {o.label}
            </a>
          </li>
        ))}
      </ul>
      <nav aria-label="Pages" className="mt-8 space-y-8">
        {[...new Set(mine.map((x) => x.group))].map((g) => (
          <div key={g}>
            <p className="mb-2 text-[15px] font-semibold">{g}</p>
            <ul className="space-y-0.5">
              {mine.filter((x) => x.group === g).map((x) => {
                const Icon = ICONS[x.slug] ?? FileText
                const here = x.slug === d.slug
                return (
                  <li key={x.slug}>
                    <Link to={docPath(x)} aria-current={here ? 'page' : undefined} className={cx('-mx-3 flex min-h-10 items-center gap-3 rounded-xl px-3 text-[15px] transition-colors max-lg:min-h-11', here ? 'bg-raise font-semibold text-fg' : 'text-dim hover:text-fg')}>
                      <Icon className="size-[17px] shrink-0" strokeWidth={here ? 2.2 : 1.8} /> {x.title}
                    </Link>
                  </li>
                )
              })}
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
    const mark = () => setActive([...heads].reverse().find((h) => (document.getElementById(idOf(h))?.getBoundingClientRect().top ?? 1e9) < 220) ?? heads[0])
    mark()
    addEventListener('scroll', mark, { passive: true })
    return () => removeEventListener('scroll', mark)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d])
  if (heads.length < 2) return null
  return (
    <nav aria-label="On this page">
      <p className="text-[15px] font-semibold">On this page</p>
      <ul className="mt-2">
        {heads.map((h) => (
          <li key={h}>
            <a href={`#${idOf(h)}`} className={cx('relative block py-1.5 text-[15px] transition-colors', active === h ? 'font-medium text-fg' : 'text-dim hover:text-fg')}>
              {active === h && <motion.span layoutId="docs-marker" className="absolute inset-y-1.5 -left-4 w-[3px] rounded-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              {h}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** Docs used to live under /developers. Links people saved still work. */
export function OldDocs() {
  const { page = '' } = useParams()
  return <Navigate to={`/docs/${page}${location.hash}`} replace />
}

export default function Docs() {
  const { page = '' } = useParams()
  const i = DOCS.findIndex((d) => d.slug === page)
  const d = DOCS[i]
  const [menu, setMenu] = useState(false)
  const [search, setSearch] = useState(false)
  const main = useRef<HTMLElement>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') (e.preventDefault(), setSearch(true))
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])
  // A quick settle on each new page: short, because people come here to read. No transform is left behind.
  useGSAP(
    () => {
      if (!main.current) return
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        gsap.from([...main.current!.children], { opacity: 0, y: 10, duration: 0.35, stagger: 0.04, ease: 'power3.out', clearProps: 'opacity,transform' })
      })
    },
    { dependencies: [page], scope: main, revertOnUpdate: true },
  )
  useEffect(() => {
    if (!d) return
    const was = document.title
    document.title = `${d.title} | Klyro docs`
    setMenu(false)
    if (!location.hash) scrollTo(0, 0)
    else document.getElementById(location.hash.slice(1))?.scrollIntoView()
    return () => void (document.title = was)
  }, [d])
  if (!d) return <Navigate to="/docs" replace />
  const tab = d.tab ?? 'docs'
  const prev = DOCS[i - 1]
  const next = DOCS[i + 1]
  const wrap = 'w-full px-5 sm:px-8 2xl:px-12'
  const near = 'group rounded-3xl border border-line p-5 transition-colors hover:border-fg'

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b border-line bg-ink">
        <div className={cx(wrap, 'flex h-16 items-center gap-3 lg:grid lg:grid-cols-[1fr_minmax(280px,520px)_1fr]')}>
          <div className="flex items-center gap-3 max-lg:mr-auto">
            <Logo />
            <Link to="/developers" className="hidden rounded-lg px-2 py-1 text-[15px] text-dim hover:text-fg sm:block">Developers</Link>
          </div>
          <button onClick={() => setSearch(true)} aria-label="Search the docs" className="flex h-11 items-center gap-3 rounded-2xl text-left text-[15px] text-dim max-lg:w-11 max-lg:justify-center lg:border lg:border-line-strong lg:px-4 lg:hover:border-fg">
            <Search className="size-[18px] shrink-0" /> <span className="flex-1 max-lg:hidden">Search the docs</span> <kbd className="font-sans text-sm text-dim max-lg:hidden">Ctrl K</kbd>
          </button>
          <div className="flex items-center justify-end gap-2">
            <ThemeToggle className="border-transparent" />
            <Link to="/console" className="hidden h-11 items-center gap-2 rounded-full bg-acid px-5 text-[15px] font-semibold text-on-acid hover:bg-acid-hi sm:inline-flex">Get an API key</Link>
            <button onClick={() => setMenu(!menu)} aria-expanded={menu} aria-label="Pages" className="grid size-11 place-items-center rounded-full hover:bg-raise lg:hidden">{menu ? <X className="size-5" /> : <Menu className="size-5" />}</button>
          </div>
        </div>
        <nav aria-label="Sections" className={cx(wrap, 'flex gap-6 overflow-x-auto [scrollbar-width:none]')}>
          {TABS.map((t) => (
            <Link key={t.id} to={docPath(DOCS.find((x) => (x.tab ?? 'docs') === t.id)!)} aria-current={t.id === tab ? 'true' : undefined} className={cx('relative flex h-12 shrink-0 items-center text-[15px] font-medium transition-colors', t.id === tab ? 'text-fg' : 'text-dim hover:text-fg')}>
              {t.label}
              {t.id === tab && <motion.span layoutId="docs-tab" className="absolute inset-x-0 bottom-0 h-[3px] rounded-t-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
            </Link>
          ))}
        </nav>
      </header>
      {menu && <div className={cx(wrap, 'border-b border-line bg-panel py-6 lg:hidden')}><Sidebar d={d} /></div>}

      <div className={cx(wrap, 'grid grid-cols-[minmax(0,1fr)] gap-x-14 lg:grid-cols-[250px_minmax(0,1fr)] xl:grid-cols-[270px_minmax(0,1fr)_230px] 2xl:gap-x-24')}>
        <aside className="hidden lg:block">
          <div className="sticky top-28 max-h-[calc(100dvh-7rem)] overflow-x-clip overflow-y-auto px-3 -mx-3 py-9 [scrollbar-width:thin]"><Sidebar d={d} /></div>
        </aside>
        <main ref={main} className="min-w-0 pt-8 pb-20 sm:pt-11" data-no-motion key={d.slug}>
          <p className="text-[15px] font-semibold text-acid-ink">{d.group}</p>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-4">
            <h1 className="min-w-0 font-display text-4xl leading-tight font-bold tracking-[-0.03em] sm:text-5xl">{d.title}</h1>
            <CopyPage d={d} />
          </div>
          <p className="mt-4 max-w-[62ch] text-lg leading-relaxed text-dim sm:text-xl">{d.intro}</p>
          <div className="mt-8 space-y-5 text-base leading-relaxed text-dim sm:text-[17px] [&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:bg-raise [&_:not(pre)>code]:box-decoration-clone max-sm:[&_:not(pre)>code]:[overflow-wrap:anywhere] [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.85em] [&_:not(pre)>code]:text-fg [&_[role=note]_code]:bg-panel">
            {d.blocks.map((b, k) => <Content key={k} b={b} />)}
          </div>
          <nav aria-label="Previous and next page" className="mt-16 grid gap-3 sm:grid-cols-2">
            {prev ? <Link to={docPath(prev)} className={near}><span className="flex items-center gap-1.5 text-dim"><ArrowLeft className="size-4" /> Previous</span><span className="mt-1 block text-lg font-semibold">{prev.title}</span></Link> : <span className="max-sm:hidden" />}
            {next && <Link to={docPath(next)} className={cx(near, 'text-right')}><span className="flex items-center justify-end gap-1.5 text-dim">Next <ArrowRight className="size-4" /></span><span className="mt-1 block text-lg font-semibold">{next.title}</span></Link>}
          </nav>
          <p className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-[15px] text-dim">
            <a href="https://github.com/Kingvic300/KLYRO/issues" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">Something wrong here? Tell us <ArrowUpRight className="size-4" /></a>
            <a href="/transparency" className="inline-flex items-center gap-1 hover:text-fg"><Link2 className="size-4" /> Transparency</a>
          </p>
        </main>
        <aside className="hidden xl:block"><div className="sticky top-28 py-11"><OnThisPage key={d.slug} d={d} /></div></aside>
      </div>
      {search && <SearchBox onClose={() => setSearch(false)} />}
    </div>
  )
}
