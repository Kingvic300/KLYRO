/** Solana tokens page: every token an address holds, its value, and what selling it would really fetch. Read-only. */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { SplitText } from 'gsap/SplitText'
import { motion } from 'motion/react'
import { ChevronDown, Coins, TrendingDown, TrendingUp, TriangleAlert, Wallet } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { LineChart } from '../../components/Charts'
import { Footer, SiteNav } from '../Landing'
import { SolanaWalletPicker } from '../../components/SolanaWalletPicker'
import { Button, Empty, Field, PageHead, Panel, SkeletonLines, cx } from '../../components/ui'
import { addMySolana } from '../../lib/solanaWallet'
import { useStore } from '../../lib/store'
import { addPoolAlert, removePoolAlert, usePoolAlerts } from '../../lib/poolAlerts'
import { market, short, type SellCheck, type SolanaPortfolio, type SolanaToken } from '../../lib/stellar'
import { fmtNgn, useNgnRate } from '../../lib/worth'
import { CoinGeckoNote } from '../../components/CoinGeckoNote'

gsap.registerPlugin(useGSAP, SplitText)

const KEY = 'klyro.solana.address'
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const usd = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** Long-tail prices are tiny: keep four significant figures rather than rounding to nothing. */
const price = (n: number) => (n >= 1 ? usd(n) : `$${n.toLocaleString(undefined, { maximumSignificantDigits: 4 })}`)


export default function Solana({ inApp = true }: { inApp?: boolean }) {
  const [address, setAddress] = useState(() => localStorage.getItem(KEY) ?? '')
  const [input, setInput] = useState(address)
  const [data, setData] = useState<SolanaPortfolio | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const rate = useNgnRate()
  const added = useStore((s) => s.watchWallets.some((w) => w.chain === 'solana' && w.address === address))
  const add = () => addMySolana(address)

  const load = useCallback((a: string) => {
    setLoading(true)
    setError('')
    market
      .solana(a)
      .then(setData, (e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => {
    if (address) load(address)
  }, [address, load])

  const show = (a: string) => {
    if (!ADDRESS.test(a)) return setError('That is not a Solana address.')
    localStorage.setItem(KEY, a)
    setInput(a)
    if (a === address) return load(a)
    setData(null)
    setAddress(a)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    show(input.trim())
  }
  // Connecting only reads the public address; nothing is ever signed here.
  const [picking, setPicking] = useState(false)
  const connect = () => setPicking(true)
  const picked = (a: string) => {
    setPicking(false)
    // Connecting the wallet is saying it is yours.
    if (inApp) addMySolana(a)
    show(a)
  }
  const picker = picking && <SolanaWalletPicker onClose={() => setPicking(false)} onPick={picked} />

  const money = (n: number) => (rate ? fmtNgn(n * rate) : usd(n))
  const solid = data?.tokens.filter((t) => !t.thin) ?? []
  const thin = data?.tokens.filter((t) => t.thin) ?? []
  const checks = useChecks(data?.tokens ?? [])

  if (!inApp) return <><PublicView {...{ input, setInput, submit, connect, error, loading, data, checks, money, solid, thin }} />{picker}</>

  return (
    <>
      {inApp ? (
        <PageHead title="Solana tokens">Every token a Solana wallet holds, long-tail ones included, priced by CoinGecko and shown in naira. Klyro has no Solana account, so you can't hold SOL here: this page only shows the balances of an address you add.</PageHead>
      ) : (
        <div className="mb-8 max-w-3xl">
          <h1 className="font-display text-4xl font-semibold leading-[1.05] tracking-tight sm:text-6xl">What is your wallet really worth?</h1>
          <p className="mt-4 max-w-xl text-lg leading-relaxed text-dim">Paste any Solana address. Every token is priced from CoinGecko, then checked for what a sale would actually fetch, so a long-tail token shows its real value, not its listed one.</p>
        </div>
      )}
      <motion.div initial="hidden" animate="show" className="grid gap-5">
        <Panel>
          <form onSubmit={submit} className="flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
            <Field className="min-w-0 flex-1" label="Solana address" placeholder="Paste an address" value={input} onChange={(e) => setInput(e.target.value)} autoComplete="off" spellCheck={false} />
            <div className="flex gap-2">
              <Button type="submit" variant="primary" className="flex-1 sm:flex-none">
                Show
              </Button>
              <Button type="button" onClick={connect} className="flex-1 sm:flex-none">
                <Wallet className="size-4" /> Connect
              </Button>
            </div>
          </form>
          {error && (
            <p role="alert" className="border-t border-line px-5 py-3 text-sm text-bad">
              {error}
            </p>
          )}
        </Panel>

        {loading && !data && (
          <Panel>
            <SkeletonLines lines={5} className="p-5" />
          </Panel>
        )}

        {data && (
          <div className={cx('grid items-start gap-5', inApp ? 'xl:grid-cols-[24rem_minmax(0,1fr)]' : 'lg:grid-cols-[26rem_minmax(0,1fr)]')}>
            <div className={cx('grid gap-5', inApp ? 'xl:sticky xl:top-4' : 'lg:sticky lg:top-24')}>
              <Panel label={short(data.address)} aside={<span className="text-xs text-dim">{loading ? 'Updating' : 'Solana'}</span>}>
                <div className="p-5">
                  <p className="text-xs text-dim">Listed value</p>
                  <p className="font-display text-4xl font-semibold tracking-tight tabular-nums">{money(data.totalUsd)}</p>
                  <p className="mt-1 text-sm text-dim tabular-nums">
                    {usd(data.totalUsd)}
                    {!!data.totalUsd && (
                      <span className={cx('ml-2', data.dayChangeUsd >= 0 ? 'text-mint' : 'text-bad')}>
                        {data.dayChangeUsd >= 0 ? '+' : '-'}
                        {money(Math.abs(data.dayChangeUsd))} today
                      </span>
                    )}
                  </p>
                  {inApp &&
                    (added ? (
                      <p className="mt-3 text-xs text-dim">
                        Counted in your net worth on the{' '}
                        <Link to="/app/portfolio" className="underline">
                          Tokens page
                        </Link>
                        .
                      </p>
                    ) : (
                      <Button type="button" onClick={add} className="mt-3">
                        This is mine: add to my net worth
                      </Button>
                    ))}
                </div>
              </Panel>
              <Gap tokens={data.tokens} checks={checks} money={money} />
            </div>

            <div className="grid gap-5">
              <Panel label="Tokens">
                {solid.length ? <List tokens={solid} money={money} checks={checks} /> : <Empty icon={<Coins className="size-5" />} title="No priced tokens">This address holds nothing CoinGecko can price with a real market.</Empty>}
              </Panel>

              {!!thin.length && (
                <Panel label="Thin markets" aside={<TriangleAlert className="size-3.5 text-dim" />}>
                  <p className="border-b border-line px-5 py-3 text-xs text-dim">Very little money is pooled behind these, so their price may not be one you can sell at. They are left out of the total. Treat unexpected tokens with care.</p>
                  <List tokens={thin} money={money} checks={checks} />
                </Panel>
              )}

              <p className="text-center text-xs text-dim">
                {data.unpriced > 0 && `${data.unpriced} token${data.unpriced === 1 ? '' : 's'} with no price left out. `}
                <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="underline">
                  Data by CoinGecko
                </a>
              </p>
            </div>
          </div>
        )}
      </motion.div>
      {picker}
    </>
  )
}


const ARC = Math.PI * 80
const OK_MOTION = '(prefers-reduced-motion: no-preference)'

/** A half-dial: how much of a wallet's listed value a sale would really fetch. Idle, it sweeps through examples. */
function Gauge({ ratio, checking }: { ratio: number | null; checking: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const pct = useRef<HTMLSpanElement>(null)
  const demo = ratio === null
  useGSAP(
    () => {
      const arc = root.current!.querySelector<SVGPathElement>('[data-real]')!
      const mm = gsap.matchMedia()
      const set = (r: number) => {
        gsap.set(arc, { strokeDashoffset: ARC * (1 - r) })
        pct.current!.textContent = `${Math.round(r * 100)}%`
      }
      mm.add(OK_MOTION, () => {
        const o = { r: 0 }
        const draw = () => {
          arc.style.strokeDashoffset = String(ARC * (1 - o.r))
          pct.current!.textContent = `${Math.round(o.r * 100)}%`
        }
        gsap.set(arc, { strokeDasharray: ARC, strokeDashoffset: ARC })
        gsap.from('[data-tick]', { autoAlpha: 0, scale: 0.5, transformOrigin: '50% 100%', stagger: 0.03, duration: 0.5, ease: 'back.out(2)' })
        if (demo) {
          const tl = gsap.timeline({ repeat: -1 })
          for (const r of [0.93, 0.31, 0.64, 0.08]) tl.to(o, { r, duration: 1.6, ease: 'power3.inOut', onUpdate: draw }).to({}, { duration: 0.9 })
          return () => tl.kill()
        }
        const t = gsap.to(o, { r: ratio!, duration: 1.8, ease: 'expo.out', onUpdate: draw })
        return () => t.kill()
      })
      mm.add('(prefers-reduced-motion: reduce)', () => {
        gsap.set(arc, { strokeDasharray: ARC })
        set(demo ? 0.64 : ratio!)
      })
    },
    { dependencies: [ratio], scope: root, revertOnUpdate: true },
  )
  const ticks = Array.from({ length: 21 }, (_, i) => i / 20)
  return (
    <div ref={root} className="mx-auto w-full max-w-[30rem]">
      <svg viewBox="0 0 200 118" role="img" aria-label="Share of listed value a sale would fetch" className="w-full overflow-visible">
        {ticks.map((t, i) => {
          const a = Math.PI * (1 - t)
          const major = i % 5 === 0
          return <line key={i} data-tick x1={100 + Math.cos(a) * (major ? 70 : 74)} y1={100 - Math.sin(a) * (major ? 70 : 74)} x2={100 + Math.cos(a) * 78} y2={100 - Math.sin(a) * 78} stroke="currentColor" strokeOpacity={major ? 0.5 : 0.22} strokeWidth={major ? 1.4 : 0.8} />
        })}
        <path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="currentColor" strokeOpacity=".12" strokeWidth="14" strokeLinecap="round" />
        <path data-real d="M20 100 A80 80 0 0 1 180 100" fill="none" className="stroke-acid" strokeWidth="14" strokeLinecap="round" strokeDasharray={ARC} strokeDashoffset={ARC} />
        <foreignObject x="30" y="52" width="140" height="62">
          <div className="text-center">
            <p className="font-display text-[34px] font-semibold leading-none tracking-tight"><span ref={pct}>0%</span></p>
            <p className="mt-1 text-[9px] leading-tight text-dim">{demo ? (checking ? 'checking each token…' : 'example wallet: a sale fetches this much of the listed value') : 'of the listed value a sale would fetch'}</p>
          </div>
        </foreignObject>
      </svg>
    </div>
  )
}

type ViewProps = {
  input: string
  setInput: (v: string) => void
  submit: (e: FormEvent) => void
  connect: () => void
  error: string
  loading: boolean
  data: SolanaPortfolio | null
  checks: Record<string, SellCheck | null>
  money: (n: number) => string
  solid: SolanaToken[]
  thin: SolanaToken[]
}

/** The public page: a dial and a headline, then the wallet laid out wide: three numbers, where the value sits, every token in a table. */
function PublicView({ input, setInput, submit, connect, error, loading, data, checks, money, solid, thin }: ViewProps) {
  const head = useRef<HTMLDivElement>(null)
  const table = useRef<HTMLDivElement>(null)
  useGSAP(
    () => {
      gsap.matchMedia().add(OK_MOTION, () => {
        const split = SplitText.create('.sp-title', { type: 'words', mask: 'words', autoSplit: true, onSplit: (self) => gsap.from(self.words, { yPercent: 115, duration: 1, stagger: 0.07, ease: 'expo.out' }) })
        gsap.from('.sp-in', { autoAlpha: 0, y: 24, duration: 0.9, stagger: 0.12, delay: 0.5, ease: 'power3.out' })
        return () => split.revert()
      })
    },
    { scope: head },
  )
  const list = data ? [...data.tokens].sort((a, b) => b.value - a.value).slice(0, CHECKED) : []
  const ok = list.flatMap((t) => (checks[t.mint] ? [checks[t.mint]!] : []))
  const waiting = list.filter((t) => !(t.mint in checks)).length
  const paper = ok.reduce((n, c) => n + c.paperUsd, 0)
  const real = ok.reduce((n, c) => n + c.estimateUsd, 0)
  const ratio = ok.length && paper > 0 ? Math.min(1, real / paper) : null
  const total = data?.tokens.reduce((n, t) => n + t.value, 0) || 1
  const count = (v: keyof typeof DOT) => ok.filter((c) => c.verdict === v).length

  useGSAP(
    () => {
      if (!data) return
      gsap.matchMedia().add(OK_MOTION, () => {
        gsap.from('[data-stat]', { autoAlpha: 0, y: 36, duration: 0.8, stagger: 0.1, ease: 'expo.out' })
        gsap.from('[data-trow]', { autoAlpha: 0, x: -36, duration: 0.7, stagger: 0.06, delay: 0.3, ease: 'expo.out' })
        gsap.from('[data-seg]', { scaleY: 0, transformOrigin: 'bottom', duration: 0.7, stagger: 0.05, delay: 0.2, ease: 'back.out(2)' })
      })
    },
    { dependencies: [data?.address], scope: table, revertOnUpdate: true },
  )

  return (
    <>
      <div ref={head} className="grid items-center gap-10 pb-14 pt-2 lg:grid-cols-[1.15fr_1fr] lg:pb-20">
        <div>
          <h1 className="sp-title font-display text-5xl font-semibold leading-[1.02] tracking-[-0.03em] sm:text-7xl">What is your wallet really worth?</h1>
          <p className="sp-in mt-5 max-w-xl text-lg leading-relaxed text-dim">A token's listed price is not what selling it fetches. Paste a Solana address and CoinGecko's on-chain data shows the difference, token by token.</p>
          <form onSubmit={submit} className="sp-in mt-7 flex max-w-2xl items-center gap-2 rounded-full border border-line-strong bg-raise/60 p-1.5 pl-5 focus-within:ring-2 focus-within:ring-acid/50">
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Paste a Solana address" aria-label="Solana address" autoComplete="off" spellCheck={false} className="h-11 min-w-0 flex-1 bg-transparent font-mono text-sm outline-none placeholder:font-sans" />
            <button type="button" onClick={connect} aria-label="Connect a wallet" title="Connect a wallet" className="flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm text-dim transition-colors hover:bg-raise hover:text-fg">
              <Wallet className="size-4" /> <span className="hidden sm:inline">Connect</span>
            </button>
            <button className="h-11 shrink-0 rounded-full bg-acid px-6 text-sm font-semibold text-on-acid transition-transform active:scale-95">{loading ? 'Reading…' : 'Show'}</button>
          </form>
          {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
          <p className="sp-in mt-4 text-xs text-dim">
            Read-only: nothing is signed. Data by{' '}
            <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="underline underline-offset-2">
              CoinGecko
            </a>
            .
          </p>
        </div>
        <div className="sp-in">
          <Gauge ratio={data ? ratio : null} checking={!!data && waiting > 0} />
        </div>
      </div>

      {loading && !data && <SkeletonLines lines={4} className="rounded-2xl bg-raise/50 p-6" />}

      {data && (
        <div ref={table} className="space-y-6">
          <div className="grid gap-px overflow-hidden rounded-card bg-line sm:grid-cols-3">
            {[
              ['Listed value', money(paper || data.totalUsd), `${short(data.address)} on Solana`],
              ['Would fetch if sold', ok.length ? money(real) : '…', waiting > 0 ? `checking ${waiting} more` : `${ok.length} token${ok.length === 1 ? '' : 's'} checked`],
              ['Lost to price impact', ok.length ? money(Math.max(0, paper - real)) : '…', ratio !== null ? `${Math.round((1 - ratio) * 100)}% of the listed value` : 'waiting for the checks'],
            ].map(([k, v, sub], i) => (
              <div key={k} data-stat className="bg-bg p-6 sm:p-8">
                <p className="text-sm text-dim">{k}</p>
                <p className={cx('mt-2 font-display text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl', i === 1 && 'text-acid-ink')}>{v}</p>
                <p className="mt-2 text-sm text-dim">{sub}</p>
              </div>
            ))}
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
              <p className="text-dim">Where the value sits, coloured by what a sale would do to it</p>
              <div className="flex flex-wrap gap-2 text-xs">
                {(['sellable', 'risky', 'worthless'] as const).map((v) => (
                  <span key={v} className="inline-flex items-center gap-1.5 rounded-full bg-raise px-2.5 py-1">
                    <span className={cx('size-2 rounded-full', DOT[v])} />
                    <span className="tabular-nums">{count(v)}</span> {WORD[v].toLowerCase()}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex h-14 items-end gap-1">
              {list.map((t) => {
                const c = checks[t.mint]
                return <span key={t.mint} data-seg title={`${t.symbol}: ${c ? WORD[c.verdict] : 'not checked'}`} className={cx('min-w-[6px] rounded-md', c ? DOT[c.verdict] : 'bg-line-strong')} style={{ flexGrow: Math.max(0.02, t.value / total) * 100, height: '100%' }} />
              })}
            </div>
          </div>

          <TokenTable title="Tokens" tokens={solid} checks={checks} money={money} empty="This address holds nothing CoinGecko can price with a real market." />
          {!!thin.length && <TokenTable title="Thin markets" note="Very little money is pooled behind these, so their price may not be one you can sell at. They are left out of the total." tokens={thin} checks={checks} money={money} />}

          <p className="text-center text-xs text-dim">
            {data.unpriced > 0 && `${data.unpriced} token${data.unpriced === 1 ? '' : 's'} with no price left out. `}
            Market data by{' '}
            <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="underline">
              CoinGecko
            </a>
            . An estimate from pooled money, not a quote.
          </p>
        </div>
      )}
    </>
  )
}

function TokenTable({ title, note, tokens, checks, money, empty }: { title: string; note?: string; tokens: SolanaToken[]; checks: Record<string, SellCheck | null>; money: (n: number) => string; empty?: string }) {
  const [open, setOpen] = useState('')
  return (
    <section className="card overflow-hidden">
      <header className="flex items-baseline justify-between gap-3 border-b border-line px-5 py-4 sm:px-8">
        <h2 className="font-display text-xl font-semibold">{title}</h2>
        {note && <p className="max-w-xl text-right text-xs text-dim">{note}</p>}
      </header>
      {!tokens.length ? (
        <p className="px-8 py-10 text-center text-sm text-dim">{empty}</p>
      ) : (
        <>
          <div className="hidden grid-cols-[minmax(0,2.2fr)_1fr_1fr_1fr_1fr_0.7fr_2rem] gap-4 px-8 py-2.5 text-xs text-dim md:grid">
            <span>Token</span>
            <span className="text-right">Holding</span>
            <span className="text-right">Price</span>
            <span className="text-right">Listed</span>
            <span className="text-right">Would fetch</span>
            <span className="text-right">24h</span>
            <span />
          </div>
          <ul className="divide-y divide-line">
            {tokens.map((t, i) => {
              const c = checks[t.mint]
              const up = (t.change24h ?? 0) >= 0
              const isOpen = open === `${t.mint}:${i}`
              return (
                <li key={`${t.mint}:${i}`} data-trow>
                  <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? '' : `${t.mint}:${i}`)} className="grid w-full grid-cols-[minmax(0,1fr)_auto_2rem] items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-raise/60 sm:px-8 md:grid-cols-[minmax(0,2.2fr)_1fr_1fr_1fr_1fr_0.7fr_2rem]">
                    <span className="flex min-w-0 items-center gap-3">
                      {t.image ? <img src={t.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-10 shrink-0 rounded-full" /> : <span className="grid size-10 shrink-0 place-items-center rounded-full bg-raise text-xs font-semibold">{t.symbol.slice(0, 2)}</span>}
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{t.name}</span>
                        <span className="flex items-center gap-1.5 text-xs text-dim">
                          {t.symbol}
                          {c && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-raise px-1.5 py-0.5 text-[10px] font-medium">
                              <span className={cx('size-1.5 rounded-full', DOT[c.verdict])} />
                              {WORD[c.verdict]}
                            </span>
                          )}
                        </span>
                      </span>
                    </span>
                    <span className="hidden text-right text-sm tabular-nums md:block">{t.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })}</span>
                    <span className="hidden text-right text-sm tabular-nums text-dim md:block">{price(t.usd)}</span>
                    <span className="text-right text-sm font-medium tabular-nums">{money(t.value)}</span>
                    <span className={cx('hidden text-right text-sm font-semibold tabular-nums md:block', c && c.verdict !== 'sellable' ? (c.verdict === 'risky' ? 'text-warn' : 'text-bad') : '')}>{c ? money(c.estimateUsd) : t.mint in checks ? 'n/a' : '…'}</span>
                    <span className={cx('hidden items-center justify-end gap-1 text-sm tabular-nums md:flex', up ? 'text-mint' : 'text-bad')}>
                      {t.change24h !== null && (
                        <>
                          {up ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
                          {Math.abs(t.change24h).toFixed(1)}%
                        </>
                      )}
                    </span>
                    <ChevronDown className={cx('size-4 text-dim transition-transform', isOpen && 'rotate-180')} />
                  </button>
                  {isOpen && (
                    <div className="grid gap-4 pb-4 lg:grid-cols-2">
                      <SellCheckCard token={t} money={money} />
                      <History token={t} />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}

/** What a sale of each of a wallet's biggest tokens would fetch, from CoinGecko's on-chain pools, one call per token. */
export function useChecks(tokens: SolanaToken[]) {
  const [checks, setChecks] = useState<Record<string, SellCheck | null>>({})
  const key = tokens.map((t) => `${t.mint}:${t.amount}`).join(',')
  useEffect(() => {
    let live = true
    setChecks({})
    ;[...tokens]
      .sort((a, b) => b.value - a.value)
      .slice(0, CHECKED)
      .forEach((t) =>
        market.sellCheck(t.mint, t.amount).then(
          (c) => live && setChecks((p) => ({ ...p, [t.mint]: c })),
          () => live && setChecks((p) => ({ ...p, [t.mint]: null })),
        ),
      )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return checks
}
const CHECKED = 8
const DOT = { sellable: 'bg-mint', risky: 'bg-warn', worthless: 'bg-bad' } as const
const WORD = { sellable: 'Sellable', risky: 'Risky', worthless: 'Worthless' } as const

/** A number that eases to its new value whenever it changes. */
function Tween({ to, fmt }: { to: number; fmt: (n: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const last = useRef(0)
  useGSAP(
    () => {
      const el = ref.current!
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        const o = { v: last.current }
        gsap.to(o, { v: to, duration: 1.2, ease: 'expo.out', onUpdate: () => (el.textContent = fmt(o.v)), onComplete: () => (last.current = to) })
      })
      gsap.matchMedia().add('(prefers-reduced-motion: reduce)', () => {
        el.textContent = fmt(to)
      })
    },
    { dependencies: [to], scope: ref, revertOnUpdate: true },
  )
  return <span ref={ref} className="tabular-nums">{fmt(last.current)}</span>
}

/**
 * The point of the page: what the wallet is listed at against what selling it would fetch. The gap is the long-tail
 * problem, and it only shows once each token has been checked against its pool.
 */
function Gap({ tokens, checks, money }: { tokens: SolanaToken[]; checks: Record<string, SellCheck | null>; money: (n: number) => string }) {
  const root = useRef<HTMLDivElement>(null)
  const list = [...tokens].sort((a, b) => b.value - a.value).slice(0, CHECKED)
  const done = list.filter((t) => t.mint in checks)
  const ok = done.flatMap((t) => (checks[t.mint] ? [{ t, c: checks[t.mint]! }] : []))
  const waiting = list.length - done.length
  const paper = ok.reduce((n, x) => n + x.c.paperUsd, 0)
  const real = ok.reduce((n, x) => n + x.c.estimateUsd, 0)
  const lost = paper > 0 ? Math.max(0, 1 - real / paper) : 0
  const count = (v: keyof typeof DOT) => ok.filter((x) => x.c.verdict === v).length
  const total = tokens.reduce((n, t) => n + t.value, 0) || 1

  useGSAP(
    () => {
      if (!ok.length) return
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        gsap.fromTo('[data-bar]', { scaleX: 0 }, { scaleX: 1, duration: 1.1, ease: 'expo.out', transformOrigin: 'left center', stagger: 0.12 })
        gsap.fromTo('[data-seg]', { scaleY: 0.2, autoAlpha: 0 }, { scaleY: 1, autoAlpha: 1, duration: 0.7, ease: 'back.out(2)', stagger: 0.05, transformOrigin: 'bottom' })
      })
    },
    { dependencies: [ok.length], scope: root, revertOnUpdate: true },
  )

  if (!list.length) return null
  return (
    <Panel label="Listed against what it would fetch">
      <div ref={root} className="space-y-4 p-5">
        {!ok.length ? (
          <div className="space-y-2" aria-live="polite">
            <SkeletonLines lines={3} />
            <p className="text-xs text-dim">Checking {waiting} token{waiting === 1 ? '' : 's'} against their pools…</p>
          </div>
        ) : (
          <>
            <div>
              <div className="flex items-baseline justify-between text-xs text-dim">
                <span>Listed</span>
                <span className="tabular-nums"><Tween to={paper * 1} fmt={(n) => money(n)} /></span>
              </div>
              <div className="mt-1 h-3 rounded-full bg-raise"><div data-bar className="h-full rounded-full bg-line-strong" style={{ width: '100%' }} /></div>
            </div>
            <div>
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium">Would fetch if sold</span>
                <span className="font-display text-lg font-semibold tabular-nums"><Tween to={real} fmt={(n) => money(n)} /></span>
              </div>
              <div className="mt-1 h-3 rounded-full bg-raise"><div data-bar className="h-full rounded-full bg-acid" style={{ width: `${Math.max(2, (real / (paper || 1)) * 100)}%` }} /></div>
            </div>
            <p className={cx('text-sm', lost > 0.05 ? 'text-warn' : 'text-dim')}>
              {lost > 0.05 ? `Selling it all would cost about ${Math.round(lost * 100)}% of its listed value.` : 'Selling it all would lose little to price impact.'}
              {waiting > 0 && ` Still checking ${waiting} more.`}
            </p>
            <div className="flex flex-wrap gap-2 text-xs">
              {(['sellable', 'risky', 'worthless'] as const).map((v) => (
                <span key={v} className="inline-flex items-center gap-1.5 rounded-full bg-raise px-2.5 py-1">
                  <span className={cx('size-2 rounded-full', DOT[v])} />
                  <span className="tabular-nums">{count(v)}</span> {WORD[v].toLowerCase()}
                </span>
              ))}
            </div>
            <div>
              <p className="mb-1.5 text-xs text-dim">Where the value sits, coloured by verdict</p>
              <div className="flex h-9 items-end gap-0.5">
                {list.map((t) => {
                  const c = checks[t.mint]
                  return <span key={t.mint} data-seg title={`${t.symbol}: ${c ? WORD[c.verdict] : 'not checked'}`} className={cx('min-w-[3px] rounded-sm', c ? DOT[c.verdict] : 'bg-line-strong')} style={{ flexGrow: Math.max(0.02, t.value / total) * 100, height: '100%' }} />
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </Panel>
  )
}

export function List({ tokens, money, checks }: { tokens: SolanaToken[]; money: (n: number) => string; checks?: Record<string, SellCheck | null> }) {
  const [open, setOpen] = useState('')
  return (
    <ul className="divide-y divide-line">
      {tokens.map((t, i) => {
        const up = (t.change24h ?? 0) >= 0
        return (
          <li key={`${t.mint}:${i}`}>
            <button type="button" aria-expanded={open === t.mint} onClick={() => setOpen(open === t.mint ? '' : t.mint)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-raise">
              {t.image ? <img src={t.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-8 shrink-0 rounded-full" /> : <span className="grid size-8 shrink-0 place-items-center rounded-full bg-raise text-xs font-semibold">{t.symbol.slice(0, 2)}</span>}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 truncate text-sm font-medium">
                  {t.name}
                  {checks?.[t.mint] && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-raise px-1.5 py-0.5 text-[10px] font-medium text-dim">
                      <span className={cx('size-1.5 rounded-full', DOT[checks[t.mint]!.verdict])} />
                      {WORD[checks[t.mint]!.verdict]}
                    </span>
                  )}
                </span>
                <span className="block truncate text-xs text-dim tabular-nums">
                  {t.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })} {t.symbol}, {price(t.usd)}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-sm font-medium tabular-nums">{money(t.value)}</span>
                {t.change24h !== null && (
                  <span className={cx('flex items-center justify-end gap-1 text-xs tabular-nums', up ? 'text-mint' : 'text-bad')}>
                    {up ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
                    {Math.abs(t.change24h).toFixed(1)}%
                  </span>
                )}
              </span>
              <ChevronDown className={cx('size-4 shrink-0 text-dim transition-transform', open === t.mint && 'rotate-180')} />
            </button>
            {open === t.mint && (
              <>
                <SellCheckCard token={t} money={money} />
                <History token={t} />
              </>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const VERDICT = {
  sellable: { label: 'Looks sellable', tone: 'text-mint' },
  risky: { label: 'Risky', tone: 'text-warn' },
  worthless: { label: 'Effectively worthless', tone: 'text-bad' },
} as const

/**
 * "Can I really cash this out?": the likely proceeds of selling it all, not price times amount.
 * `watch` offers the pool-drop alert, which only the app shell checks.
 */
export function SellCheckCard({ token, money, watch = true, what = 'if you sold all of it now' }: { token: Pick<SolanaToken, 'mint' | 'amount' | 'symbol'>; money: (n: number) => string; watch?: boolean; what?: string }) {
  const alert = usePoolAlerts().find((a) => a.mint === token.mint)
  const inApp = useLocation().pathname.startsWith('/app')
  const [check, setCheck] = useState<SellCheck | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    market.sellCheck(token.mint, token.amount).then(
      (c) => live && (setCheck(c), setError('')),
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [token.mint, token.amount])
  return (
    <div className="mx-5 mb-4 rounded-2xl bg-raise/60 p-4">
      <p className="text-sm font-semibold">Can I really cash this out?</p>
      {error ? (
        <p className="mt-2 text-xs text-bad">{error}</p>
      ) : !check ? (
        <SkeletonLines lines={3} className="mt-3" />
      ) : (
        <>
          <p className={cx('mt-2 text-sm font-medium', VERDICT[check.verdict].tone)}>{VERDICT[check.verdict].label}</p>
          <p className="mt-1 font-display text-2xl font-semibold tabular-nums">about {money(check.estimateUsd)}</p>
          <p className="text-xs text-dim">{what}. Listed value: {money(check.paperUsd)}.</p>
          {!!check.warnings.length && (
            <ul className="mt-3 space-y-1.5 text-xs">
              {check.warnings.map((w) => (
                <li key={w} className="flex gap-2">
                  <TriangleAlert className="mt-0.5 size-3 shrink-0 text-warn" />
                  {w}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-dim">
            Pooled: {usd(check.liquidityUsd)}, traded today: {usd(check.volume24hUsd)}
            {check.holders !== null && `, ${check.holders.toLocaleString()} holders`}
            {check.ageDays !== null && `, trading for at least ${check.ageDays} days`}
          </p>
          {watch && inApp && check.liquidityUsd > 0 && (
            <div className="mt-3">
              <Button type="button" onClick={() => (alert && !alert.firedAt ? removePoolAlert(token.mint) : addPoolAlert(token.mint, token.symbol, check.liquidityUsd))}>
                {alert && !alert.firedAt ? 'Stop alert' : 'Alert me if this money drops'}
              </Button>
              <p className="mt-1 text-xs text-dim">{alert?.firedAt ? 'Your last alert fired. ' : ''}Tells you if 30% of the pooled money leaves. Checked while Klyro is open.</p>
            </div>
          )}
          <CoinGeckoNote
            className="mt-1"
            what={`Pool size, volume, holders and the honeypot, mint and freeze checks come from CoinGecko's on-chain data. A rough estimate, not an offer or advice.${check.checked ? '' : ' Safety details are not available for this token.'}`}
          />
        </>
      )}
    </div>
  )
}

function History({ token }: { token: SolanaToken }) {
  const [points, setPoints] = useState<{ t: number; v: number }[] | null>(null)
  useEffect(() => {
    const from = token.coinId ? market.history(token.coinId, 30) : token.pool ? market.solanaHistory(token.pool, token.mint) : Promise.resolve({ prices: [] as [number, number][] })
    from.then(
      (h) => setPoints(h.prices.map(([t, v]) => ({ t, v }))),
      () => setPoints([]),
    )
  }, [token.coinId, token.pool, token.mint])
  return (
    <div className="px-5 pb-4">
      {!points ? (
        <SkeletonLines lines={3} />
      ) : points.length > 1 ? (
        <LineChart points={points} height={140} format={price} label={`${token.symbol} price, last 30 days`} />
      ) : (
        <p className="text-xs text-dim">No price history for this token yet.</p>
      )}
      <p className="mt-2 break-all font-mono text-xs text-dim">{token.mint}</p>
    </div>
  )
}

/** The same screen for someone without a wallet: it only reads public data. */
export function SolanaPublic() {
  return (
    <>
      <SiteNav />
      <main data-no-motion className="w-full px-5 py-10 sm:px-8 2xl:px-16">
        <Solana inApp={false} />
      </main>
      <Footer />
    </>
  )
}

/** The Solana wallets the person has added as their own, priced in full. */
export function useSolanaWatched() {
  const wallets = useStore((s) => s.watchWallets)
  const key = wallets.filter((w) => w.chain === 'solana').map((w) => w.address).join()
  const [data, setData] = useState<SolanaPortfolio[]>([])
  useEffect(() => {
    let live = true
    Promise.all((key ? key.split(',') : []).map((a) => market.solana(a).catch(() => null))).then((all) => live && setData(all.filter((x): x is SolanaPortfolio => !!x)))
    return () => {
      live = false
    }
  }, [key])
  return data
}
