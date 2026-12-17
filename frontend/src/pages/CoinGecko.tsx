import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Activity, ExternalLink } from 'lucide-react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { useGSAP } from '@gsap/react'
import { Footer, SiteNav } from './Landing'
import { Panel, Skeleton, cx } from '../components/ui'
import { market, type SellCheck } from '../lib/stellar'

gsap.registerPlugin(useGSAP, ScrollTrigger, SplitText)

type Info = Awaited<ReturnType<typeof market.coingecko>>

const OK = '(prefers-reduced-motion: no-preference)'

const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`
}

const usd = (n: number) => (n >= 1000 ? `$${Math.round(n).toLocaleString()}` : n >= 1 ? `$${n.toFixed(2)}` : `$${n.toPrecision(2)}`)
const TONE = { sellable: 'text-mint', risky: 'text-warn', worthless: 'text-bad' } as const
const LABEL = { sellable: 'Looks sellable', risky: 'Risky', worthless: 'Worthless' } as const
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

/** A number that counts up once, when it scrolls into view. */
function CountUp({ to }: { to: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  useGSAP(
    () => {
      const el = ref.current!
      el.textContent = to.toLocaleString()
      gsap.matchMedia().add(OK, () => {
        const o = { v: 0 }
        el.textContent = '0'
        gsap.to(o, { v: to, duration: 1.6, ease: 'expo.out', snap: { v: 1 }, onUpdate: () => (el.textContent = Math.round(o.v).toLocaleString()), scrollTrigger: { trigger: el, start: 'top 92%', once: true } })
      })
    },
    { dependencies: [to], scope: ref, revertOnUpdate: true },
  )
  return <span ref={ref} className="tabular-nums" />
}

/**
 * The one big moment: a coin's journey, drawn live. An address goes in, CoinGecko is asked, a verdict comes out.
 * Packets travel the lines, each stop pulses as they arrive, and the verdict changes with every pass.
 */
function Flow() {
  const root = useRef<HTMLDivElement>(null)
  useGSAP(
    () => {
      const mm = gsap.matchMedia()
      mm.add(OK, () => {
        const lines = gsap.utils.toArray<SVGPathElement>('.fl-line')
        lines.forEach((l) => {
          const len = l.getTotalLength()
          gsap.set(l, { strokeDasharray: len, strokeDashoffset: len })
        })
        gsap.set('.fl-node', { transformOrigin: '50% 50%', scale: 0.6, autoAlpha: 0 })
        gsap.set('.fl-packet', { autoAlpha: 0 })
        const verdicts = [
          { t: 'Looks sellable', c: 'var(--k-mint)' },
          { t: 'Risky', c: 'var(--k-warn)' },
          { t: 'Worthless', c: 'var(--k-bad)' },
        ]
        const verdict = root.current!.querySelector<SVGTextElement>('.fl-verdict')!
        const ring = root.current!.querySelector<SVGElement>('.fl-ring-out')!
        const pulse = (sel: string) => gsap.timeline().to(sel, { scale: 1.18, duration: 0.18, ease: 'power2.out' }).to(sel, { scale: 1, duration: 0.7, ease: 'elastic.out(1,0.35)' })

        const intro = gsap.timeline({ defaults: { ease: 'power3.out' } })
        intro
          .to('.fl-node', { scale: 1, autoAlpha: 1, duration: 0.7, stagger: 0.18, ease: 'back.out(1.8)' })
          .to(lines, { strokeDashoffset: 0, duration: 0.9, stagger: 0.25, ease: 'power2.inOut' }, 0.25)

        let n = 0
        const loop = gsap.timeline({ repeat: -1, paused: true, repeatRefresh: true, delay: 0 })
        loop
          .set('.fl-packet', { autoAlpha: 1, attr: { cx: 120, cy: 90 } })
          .to('.fl-packet', { attr: { cx: 500 }, duration: 1.1, ease: 'power2.inOut' })
          .add(() => void pulse('.fl-n2'))
          .to('.fl-spark', { autoAlpha: 1, scale: 1, duration: 0.15, stagger: 0.05, transformOrigin: '50% 50%' })
          .to('.fl-spark', { autoAlpha: 0, scale: 0.4, duration: 0.5, stagger: 0.05 }, '>-0.05')
          .to('.fl-packet', { attr: { cx: 880 }, duration: 1.1, ease: 'power2.inOut' }, '-=0.35')
          .add(() => {
            const v = verdicts[n++ % verdicts.length]!
            verdict.textContent = v.t
            gsap.set(ring, { stroke: v.c })
            gsap.set(verdict, { fill: v.c })
            pulse('.fl-n3')
            gsap.fromTo(ring, { strokeDashoffset: 120 }, { strokeDashoffset: 0, duration: 0.8, ease: 'power3.out' })
            gsap.fromTo(verdict, { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.5, ease: 'back.out(2)' })
          })
          .to('.fl-packet', { autoAlpha: 0, duration: 0.2 })
          .to({}, { duration: 1.4 })
        intro.add(() => void loop.play())

        // Only run while it is on screen.
        ScrollTrigger.create({ trigger: root.current, start: 'top bottom', end: 'bottom top', onToggle: (self) => (self.isActive ? loop.play() : loop.pause()) })
        return () => {
          loop.kill()
        }
      })
    },
    { scope: root },
  )
  return (
    <div ref={root} className="card overflow-hidden p-4 sm:p-6">
      <svg viewBox="0 0 1000 150" role="img" aria-label="A Solana address goes to CoinGecko and comes back as a sell verdict" className="w-full">
        <path className="fl-line" d="M156 70 H452" fill="none" stroke="currentColor" strokeOpacity=".35" strokeWidth="2" strokeLinecap="round" strokeDasharray="1 7" />
        <path className="fl-line" d="M548 70 H844" fill="none" stroke="currentColor" strokeOpacity=".35" strokeWidth="2" strokeLinecap="round" strokeDasharray="1 7" />
        <circle className="fl-packet fill-acid" cx="120" cy="70" r="6" />
        <g className="fl-node fl-n1">
          <circle cx="120" cy="70" r="30" className="fill-raise" stroke="currentColor" strokeOpacity=".5" strokeWidth="2" />
          <text x="120" y="74" textAnchor="middle" className="fill-current font-mono" fontSize="12">7xKX…</text>
          <text x="120" y="126" textAnchor="middle" className="fill-current" fillOpacity=".6" fontSize="13">Solana address</text>
        </g>
        <g className="fl-node fl-n2">
          <circle cx="500" cy="70" r="38" className="fill-acid" />
          <text x="500" y="75" textAnchor="middle" className="fill-on-acid font-semibold" fontSize="14">Gecko</text>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <circle key={i} className="fl-spark fill-acid" cx={500 + Math.cos((i / 6) * Math.PI * 2) * 54} cy={70 + Math.sin((i / 6) * Math.PI * 2) * 54} r="3" opacity="0" />
          ))}
          <text x="500" y="140" textAnchor="middle" className="fill-current" fillOpacity=".6" fontSize="13">CoinGecko on-chain data</text>
        </g>
        <g className="fl-node fl-n3">
          <circle cx="880" cy="70" r="32" className="fill-raise" />
          <circle className="fl-ring-out" cx="880" cy="70" r="32" fill="none" stroke="var(--k-mint)" strokeWidth="3" strokeDasharray="120" strokeLinecap="round" transform="rotate(-90 880 70)" />
          <text className="fl-verdict" x="880" y="126" textAnchor="middle" fontSize="14" fontWeight="600" fill="var(--k-mint)">Looks sellable</text>
        </g>
      </svg>
    </div>
  )
}

/** Live proof: well-known long-tail tokens, checked by CoinGecko's on-chain data a moment ago. */
function Sample() {
  const [s, setS] = useState<Awaited<ReturnType<typeof market.coingeckoSample>> | null>(null)
  const body = useRef<HTMLTableSectionElement>(null)
  useEffect(() => {
    market.coingeckoSample().then(setS, () => setS({ at: '', saleUsd: 1000, tokens: [] }))
  }, [])
  useGSAP(
    () => {
      if (!s?.tokens.length) return
      gsap.matchMedia().add(OK, () => {
        const rows = gsap.utils.toArray<HTMLElement>('tr', body.current)
        gsap.from(rows, { autoAlpha: 0, x: -40, duration: 0.7, stagger: 0.09, ease: 'expo.out', scrollTrigger: { trigger: body.current, start: 'top 88%', once: true } })
        // The sale figure lands after the price, so it reads as a result.
        gsap.from(gsap.utils.toArray('[data-got]', body.current), { autoAlpha: 0, scale: 0.6, duration: 0.6, stagger: 0.09, delay: 0.5, ease: 'back.out(2.4)', scrollTrigger: { trigger: body.current, start: 'top 88%', once: true } })
      })
    },
    { dependencies: [s], scope: body, revertOnUpdate: true },
  )
  return (
    <Panel label={`What a ${s ? usd(s.saleUsd) : '$1,000'} sale would really fetch`}>
      {!s ? (
        <div className="p-5"><Skeleton className="h-32 w-full" /></div>
      ) : s.tokens.length === 0 ? (
        <p className="px-5 py-6 text-sm text-dim">CoinGecko did not answer just now. Try again in a minute.</p>
      ) : (
        <>
        <ul className="divide-y divide-line sm:hidden">
          {s.tokens.map((t) => (
            <li key={t.symbol} className="px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold">{t.symbol}</span>
                <span className={cx('text-[13px] font-medium', TONE[t.verdict])}>{LABEL[t.verdict]}</span>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px] tabular-nums">
                <div><dt className="text-xs text-dim">Price</dt><dd>{usd(t.priceUsd)}</dd></div>
                <div><dt className="text-xs text-dim">You would get</dt><dd className="font-medium">{usd(t.estimateUsd)}</dd></div>
                <div><dt className="text-xs text-dim">Pooled money</dt><dd>{usd(t.liquidityUsd)}</dd></div>
                <div><dt className="text-xs text-dim">Top 10 hold</dt><dd>{t.top10Pct === null ? 'n/a' : `${Math.round(t.top10Pct)}%`}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full min-w-[34rem] text-left text-[13px]">
            <thead className="text-xs text-dim">
              <tr className="border-b border-line">
                <th className="px-5 py-2 font-medium">Token</th>
                <th className="py-2 font-medium">Price</th>
                <th className="py-2 font-medium">Pooled money</th>
                <th className="py-2 font-medium">Top 10 hold</th>
                <th className="py-2 font-medium">You would get</th>
                <th className="px-5 py-2 font-medium">Verdict</th>
              </tr>
            </thead>
            <tbody ref={body} className="divide-y divide-line tabular-nums">
              {s.tokens.map((t) => (
                <tr key={t.symbol} className="transition-colors hover:bg-raise/60">
                  <td className="px-5 py-2.5 font-semibold">{t.symbol}</td>
                  <td>{usd(t.priceUsd)}</td>
                  <td>{usd(t.liquidityUsd)}</td>
                  <td>{t.top10Pct === null ? 'n/a' : `${Math.round(t.top10Pct)}%`}</td>
                  <td><span data-got className="inline-block origin-left">{usd(t.estimateUsd)}</span></td>
                  <td className={cx('px-5 font-medium', TONE[t.verdict])}>{LABEL[t.verdict]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
      <p className="border-t border-line px-5 py-3 text-xs text-dim">Read from CoinGecko on-chain data and refreshed every five minutes. Not advice: it shows how the check works.</p>
    </Panel>
  )
}

/** Paste any Solana token address and run the same check Klyro runs, right here. */
function TryIt() {
  const [mint, setMint] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [res, setRes] = useState<(SellCheck & { price: number }) | null>(null)
  const out = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const go = async (e: FormEvent) => {
    e.preventDefault()
    const m = mint.trim()
    setError('')
    setRes(null)
    if (!MINT.test(m)) return setError('That does not look like a Solana token address.')
    setBusy(true)
    try {
      const one = await market.sellCheck(m, 1)
      const r = one.paperUsd > 0 ? await market.sellCheck(m, 1000 / one.paperUsd) : one
      setRes({ ...r, price: one.paperUsd })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  // The answer opens like a drawer, then its lines drop in one by one.
  useGSAP(
    () => {
      if (!res) return
      gsap.matchMedia().add(OK, () => {
        const tl = gsap.timeline({ defaults: { ease: 'expo.out' } })
        tl.from(out.current, { height: 0, autoAlpha: 0, duration: 0.7 }).from(gsap.utils.toArray('p', out.current), { y: 18, autoAlpha: 0, stagger: 0.12, duration: 0.6 }, '-=0.35')
        const big = out.current!.querySelector('[data-verdict]')
        if (big) tl.from(big, { scale: 0.5, rotate: -4, duration: 0.7, ease: 'back.out(2.5)', transformOrigin: 'left center' }, '<')
      })
    },
    { dependencies: [res], scope: out },
  )
  // The button leans toward the pointer.
  useGSAP(
    (_c, safe) => {
      const b = btn.current!
      gsap.matchMedia().add(OK, () => {
        const qx = gsap.quickTo(b, 'x', { duration: 0.5, ease: 'power3.out' })
        const qy = gsap.quickTo(b, 'y', { duration: 0.5, ease: 'power3.out' })
        const move = safe!((e: PointerEvent) => {
          const r = b.getBoundingClientRect()
          qx((e.clientX - (r.left + r.width / 2)) * 0.3)
          qy((e.clientY - (r.top + r.height / 2)) * 0.4)
        })
        const leave = safe!(() => {
          qx(0)
          qy(0)
        })
        b.addEventListener('pointermove', move)
        b.addEventListener('pointerleave', leave)
        return () => {
          b.removeEventListener('pointermove', move)
          b.removeEventListener('pointerleave', leave)
        }
      })
    },
    { scope: btn },
  )
  return (
    <Panel label="Try the sell check on any Solana token">
      <form onSubmit={go} className="flex flex-col gap-2 p-5 sm:flex-row">
        <input value={mint} onChange={(e) => setMint(e.target.value)} placeholder="Paste a token address (mint)" aria-label="Token address" className="h-11 flex-1 rounded-xl border border-line bg-transparent px-3 font-mono text-sm" />
        <button ref={btn} disabled={busy} className="h-11 rounded-full bg-acid px-5 text-sm font-semibold text-on-acid disabled:opacity-60">
          {busy ? 'Asking CoinGecko…' : 'Check'}
        </button>
      </form>
      {error && <p className="px-5 pb-4 text-sm text-bad">{error}</p>}
      {res && (
        <div ref={out} className="space-y-2 overflow-hidden border-t border-line p-5 text-sm">
          <p data-verdict className={cx('font-display text-lg font-semibold', TONE[res.verdict])}>{LABEL[res.verdict]}</p>
          <p>
            Price {usd(res.price)}. Selling {usd(1000)} would fetch about <b>{usd(res.estimateUsd)}</b>. Pooled behind it: {usd(res.liquidityUsd)}; traded today: {usd(res.volume24hUsd)}.
          </p>
          {res.warnings.map((w) => (
            <p key={w} className="text-warn">{w}</p>
          ))}
        </div>
      )}
    </Panel>
  )
}

const STEPS = [
  ['You paste a Solana address.', 'Klyro reads the tokens it holds straight from the chain.'],
  ['CoinGecko prices them.', "One batched on-chain call returns each token's price and pool, including tokens no exchange lists."],
  ['Each token is checked.', 'Pool size, 24-hour volume, holder spread, age and the honeypot, mint and freeze flags come from CoinGecko too.'],
  ['Klyro does the sums.', 'It estimates what selling would really fetch, since each sale moves the price, and shows a plain verdict with the reasons.'],
  ['Results are cached', 'for one to five minutes, so a busy page does not hammer the API.'],
] as const

/** The steps light up one by one as the page scrolls past; a line fills down the side. */
function Steps() {
  const root = useRef<HTMLDivElement>(null)
  useGSAP(
    () => {
      gsap.matchMedia().add(OK, () => {
        const items = gsap.utils.toArray<HTMLElement>('[data-step]', root.current)
        gsap.set(items, { opacity: 0.25, x: 12 })
        gsap.set('[data-dot]', { scale: 0.6, backgroundColor: 'transparent' })
        const tl = gsap.timeline({ defaults: { ease: 'none' }, scrollTrigger: { trigger: root.current, start: 'top 75%', end: 'bottom 55%', scrub: 0.6 } })
        tl.fromTo('[data-line]', { scaleY: 0 }, { scaleY: 1, duration: items.length, transformOrigin: 'top' }, 0)
        items.forEach((el, i) => {
          tl.to(el, { opacity: 1, x: 0, duration: 0.6, ease: 'power2.out' }, i)
          tl.to(el.querySelector('[data-dot]'), { scale: 1, backgroundColor: 'var(--k-accent)', duration: 0.4, ease: 'back.out(3)' }, i)
        })
      })
    },
    { scope: root },
  )
  return (
    <div ref={root} className="relative p-5 pl-12">
      <span className="absolute bottom-7 left-[1.65rem] top-7 w-px bg-line" />
      <span data-line className="absolute bottom-7 left-[1.65rem] top-7 w-px origin-top bg-acid" />
      <ol className="space-y-5 text-sm leading-relaxed">
        {STEPS.map(([a, b], i) => (
          <li key={a} data-step className="relative">
            <span data-dot className="absolute -left-[1.9rem] top-1 size-3 rounded-full border-2 border-acid bg-bg" />
            <b>{a}</b> {b}
            <span className="sr-only"> Step {i + 1} of {STEPS.length}.</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** Where Klyro uses CoinGecko, which endpoints, and the calls it is making right now. Nothing here is a person's address or search. */
const SHOTS = [
  { name: 'Market', src: '/cg-screens/market.webp', h: 674, what: 'Top coins, movers and prices that update live.', endpoints: ['/coins/markets'] },
  { name: 'Rates', src: '/cg-screens/rates.webp', h: 709, what: 'What each coin is worth in naira, with a month of history.', endpoints: ['/coins/{coin}/market_chart'] },
  { name: 'Sell check', src: '/cg-screens/sell-check.webp', h: 432, what: 'What selling a Solana token would really fetch.', endpoints: ['/onchain/networks/solana/tokens/{mint}', '/onchain/networks/solana/tokens/{mint}/pools'] },
] as const

export function CoinGeckoBody() {
  const [info, setInfo] = useState<Info | null>(null)
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const seen = useRef<Set<string>>(new Set())
  useEffect(() => {
    let live = true
    const load = () => market.coingecko().then((r) => live && (setInfo(r), setError('')), (e: Error) => live && setError(e.message))
    load()
    const t = setInterval(load, 10_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])

  // Sections rise as they arrive; the feature list builds itself, chips included.
  useGSAP(
    () => {
      if (!info) return
      gsap.matchMedia().add(OK, () => {
        gsap.utils.toArray<HTMLElement>('[data-rise]', root.current).forEach((el) => {
          gsap.from(el, { autoAlpha: 0, y: 56, scale: 0.97, duration: 0.9, ease: 'expo.out', scrollTrigger: { trigger: el, start: 'top 90%', once: true } })
        })
        gsap.utils.toArray<HTMLElement>('[data-feature]', root.current).forEach((li) => {
          const tl = gsap.timeline({ scrollTrigger: { trigger: li, start: 'top 92%', once: true }, defaults: { ease: 'expo.out' } })
          tl.from(li, { autoAlpha: 0, x: -60, duration: 0.8 }).from(li.querySelectorAll('code'), { scale: 0, autoAlpha: 0, rotate: -8, duration: 0.5, stagger: 0.08, ease: 'back.out(3)' }, '-=0.5')
        })
        const cards = gsap.utils.toArray<HTMLElement>('[data-card]', root.current)
        gsap.from(cards, { autoAlpha: 0, y: 40, rotationX: -30, transformPerspective: 700, duration: 0.9, stagger: 0.12, ease: 'expo.out', scrollTrigger: { trigger: cards[0], start: 'top 92%', once: true } })
        // Cards tilt toward the pointer.
        cards.forEach((c) => {
          const rx = gsap.quickTo(c, 'rotationX', { duration: 0.5, ease: 'power3.out' })
          const ry = gsap.quickTo(c, 'rotationY', { duration: 0.5, ease: 'power3.out' })
          gsap.set(c, { transformPerspective: 700 })
          c.addEventListener('pointermove', (e) => {
            const r = c.getBoundingClientRect()
            ry(((e.clientX - r.left) / r.width - 0.5) * 14)
            rx(-((e.clientY - r.top) / r.height - 0.5) * 14)
          })
          c.addEventListener('pointerleave', () => {
            rx(0)
            ry(0)
          })
        })
      })
    },
    { dependencies: [!!info], scope: root, revertOnUpdate: true },
  )

  // New calls in the live feed flash in; the ones already there stay still.
  const feed = useRef<HTMLUListElement>(null)
  useGSAP(
    () => {
      if (!info || !feed.current) return
      const fresh = gsap.utils.toArray<HTMLElement>('[data-call]', feed.current).filter((el) => !seen.current.has(el.dataset.call!))
      const first = seen.current.size === 0
      info.recent.forEach((r) => seen.current.add(`${r.at}|${r.path}|${r.ms}`))
      if (!fresh.length || first) return
      gsap.matchMedia().add(OK, () => {
        gsap.fromTo(fresh, { x: 80, autoAlpha: 0, backgroundColor: 'rgba(52,224,161,0.35)' }, { x: 0, autoAlpha: 1, backgroundColor: 'rgba(52,224,161,0)', duration: 1.1, stagger: 0.07, ease: 'expo.out', clearProps: 'backgroundColor' })
      })
    },
    { dependencies: [info?.recent], scope: feed },
  )

  return (
    <div ref={root} className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2 [&>*]:min-w-0">
      <div data-rise className="xl:col-span-2">
        <Panel label="How Klyro uses CoinGecko">
          <div className="space-y-3 p-5 text-sm leading-relaxed">
            <p>
              Klyro is a passkey wallet. Every price, chart and token check you see in it comes from the{' '}
              <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="font-medium text-acid-ink underline underline-offset-2">
                CoinGecko API
              </a>
              . It is how a wallet can show a Solana token that has no exchange listing, work out whether it can really be sold, and price a balance in dollars and naira.
            </p>
            <p className="text-dim">The list below is what the code calls, and the table under it is what it is calling now. Addresses, token lists and search words are never shown.</p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link to="/solana" className="inline-flex h-10 items-center rounded-full bg-acid px-4 text-sm font-semibold text-on-acid">
                Try it: paste a Solana address
              </Link>
              <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-full border border-line px-4 text-sm font-medium">
                CoinGecko API <ExternalLink className="size-3.5" />
              </a>
            </div>
          </div>
        </Panel>
      </div>

      {error && <p className="xl:col-span-2 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">Could not load the live numbers: {error}</p>}

      <div className="grid grid-cols-3 gap-2 sm:gap-3 xl:col-span-2">
        <div data-card className="card min-w-0 p-3 sm:p-5">
          <p className="micro">Plan in use</p>
          <p className="mt-1.5 font-display text-lg font-semibold sm:mt-2 sm:text-2xl">{info ? (info.tier === 'pro' ? 'Pro API key' : 'Public tier') : <Skeleton className="h-7 w-24" />}</p>
        </div>
        <div data-card className="card min-w-0 p-3 sm:p-5">
          <p className="micro">Calls today</p>
          <p className="mt-1.5 font-display text-lg font-semibold sm:mt-2 sm:text-2xl">{info ? <CountUp to={info.today.total} /> : <Skeleton className="h-7 w-16" />}</p>
        </div>
        <div data-card className="card min-w-0 p-3 sm:p-5">
          <p className="micro">Features</p>
          <p className="mt-1.5 font-display text-lg font-semibold sm:mt-2 sm:text-2xl">{info ? <CountUp to={info.features.length} /> : <Skeleton className="h-7 w-10" />}</p>
        </div>
      </div>

      {info?.days && (
        <div className="xl:col-span-2">
          <Panel label="Calls per day">
            {(() => {
              const max = Math.max(1, ...info.days.map((d) => d.calls))
              const hits = info.days.reduce((a, d) => a + d.hits, 0)
              const reads = hits + info.days.reduce((a, d) => a + d.misses, 0)
              return (
                <div className="p-5">
                  <div className="flex h-24 items-end gap-2">
                    {info.days.map((d) => (
                      <div key={d.day} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
                        <span className="text-[11px] tabular-nums text-dim">{d.calls.toLocaleString()}</span>
                        <div className="w-full rounded-t-md bg-acid" style={{ height: `${Math.max(3, (d.calls / max) * 70)}%` }} />
                      </div>
                    ))}
                  </div>
                  <div className="mt-1 flex gap-2">
                    {info.days.map((d) => (
                      <span key={d.day} className="min-w-0 flex-1 text-center text-[11px] text-dim">{d.day.slice(5)}</span>
                    ))}
                  </div>
                  <p className="mt-4 text-sm text-dim">
                    Cache hit rate, last 7 days: <b className="text-fg">{reads ? `${Math.round((hits / reads) * 100)}%` : 'no data yet'}</b>
                    {reads ? ` (${hits.toLocaleString()} of ${reads.toLocaleString()} price reads came from the saved copy, not a new call)` : ''}
                  </p>
                </div>
              )
            })()}
          </Panel>
        </div>
      )}
      <div className="xl:col-span-2"><Sample /></div>
      <div data-rise><TryIt /></div>

      <div data-rise>
        <Panel label="How a number gets to your screen">
          <Steps />
        </Panel>
      </div>

      <div data-rise>
        <Panel label="What it is used for">
          <ul className="divide-y divide-line">
            {(info?.features ?? []).map((f) => (
              <li key={f.name} data-feature className="space-y-2 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-[15px] font-semibold">{f.name}</span>
                  <span className="text-xs text-dim tabular-nums">{(info?.today.byFeature[f.name] ?? 0).toLocaleString()} calls today</span>
                </div>
                <p className="text-sm leading-relaxed text-dim">{f.what}</p>
                <div className="flex flex-wrap gap-1.5">
                  {f.endpoints.map((e) => (
                    <code key={e} className="rounded-md bg-raise px-2 py-0.5 font-mono text-[11px]">
                      {e}
                    </code>
                  ))}
                </div>
                <Link to={f.where} className="inline-block text-sm font-medium text-acid-ink underline underline-offset-2">
                  See it in Klyro
                </Link>
              </li>
            ))}
            {!info && <li className="p-5"><Skeleton className="h-24 w-full" /></li>}
          </ul>
        </Panel>
      </div>

      <div data-rise id="live">
        <Panel label="Calls to CoinGecko, live" aside={<span className="flex items-center gap-1.5 text-xs text-dim"><span className="relative flex size-2.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-mint opacity-75" /><span className="relative inline-flex size-2.5 rounded-full bg-mint" /></span><Activity className="size-3.5" /> refreshes every 10 seconds</span>}>
          {!info ? (
            <div className="p-5"><Skeleton className="h-24 w-full" /></div>
          ) : info.recent.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-dim">No calls yet. Open the Solana page and paste an address to make some.</p>
          ) : (
            <ul ref={feed} className="max-h-[26rem] divide-y divide-line overflow-y-auto">
              {info.recent.map((r) => (
                <li key={`${r.at}|${r.path}|${r.ms}`} data-call={`${r.at}|${r.path}|${r.ms}`} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px] sm:grid-cols-[6rem_9rem_1fr_auto]">
                  <span className="text-dim tabular-nums">{ago(r.at)}</span>
                  <span className="font-medium">{r.feature}</span>
                  <code className="col-span-2 truncate font-mono text-[11px] text-dim sm:col-span-1">{r.path}</code>
                  <span className={cx('text-right tabular-nums', r.status >= 400 ? 'text-bad' : 'text-fg')}>
                    {r.status} · {r.ms} ms · {r.tier}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="xl:col-span-2">
        <Panel label="See it in Klyro">
          <div className="grid gap-5 p-5 md:grid-cols-3">
            {SHOTS.map((x) => (
              <figure key={x.name} className="min-w-0 space-y-2">
                <img src={x.src} alt={`The ${x.name} screen in Klyro`} width={880} height={x.h} loading="lazy" className="w-full rounded-xl border border-line" />
                <figcaption className="space-y-1">
                  <span className="block font-display text-[15px] font-semibold">{x.name}</span>
                  <span className="block text-sm text-dim">{x.what}</span>
                  {x.endpoints.map((e) => (
                    <code key={e} className="mr-1 inline-block rounded-md bg-raise px-2 py-0.5 font-mono text-[11px]">{e}</code>
                  ))}
                </figcaption>
              </figure>
            ))}
          </div>
        </Panel>
      </div>

      <div data-rise>
        <Panel label="Why CoinGecko">
          <div className="space-y-3 p-5 text-sm leading-relaxed">
            <p>Klyro holds money on many chains, and most of what people hold on Solana has no exchange listing. CoinGecko prices those tokens too, through GeckoTerminal's on-chain pool data, so a balance can be valued and a sale checked before money moves.</p>
            <p className="text-dim">One source for every price keeps the balance, the charts and the sell check in agreement.</p>
          </div>
        </Panel>
      </div>

      <div data-rise>
        <Panel label="Contact">
          <div className="space-y-2 p-5 text-sm leading-relaxed">
            <p>Questions about how Klyro uses CoinGecko, or want to see something in the app?</p>
            <a href="mailto:oladimejivictor611@gmail.com" className="inline-block font-medium text-acid-ink underline underline-offset-2">oladimejivictor611@gmail.com</a>
          </div>
        </Panel>
      </div>

      <p className="text-xs text-dim xl:col-span-2">Market data by CoinGecko. Prices are estimates. A token's sell check is an estimate from pooled money, not a quote.</p>
    </div>
  )
}

const ORBIT = [
  { name: 'Portfolio', to: '/app/portfolio', note: 'Every balance priced in dollars and naira, from CoinGecko prices.' },
  { name: 'Solana tokens', to: '/app/solana', note: 'Any Solana address, long-tail tokens included, priced from on-chain pools.' },
  { name: 'Sell check', to: '/app/solana', note: 'What a sale would really fetch, plus honeypot, mint and freeze flags.' },
  { name: 'Dollar rate', to: '/app/rates', note: 'Price charts and the dollar-to-naira history.' },
  { name: 'Send and swap', to: '/app/pay', note: 'Gas coin prices decide what a network fee costs, shown before you confirm.' },
  { name: 'Search', to: '/app/portfolio', note: 'Find any coin and follow its price.' },
] as const

/** Klyro's screens circle CoinGecko. Hover one and the orbit stops and says what that screen takes from it. */
function Orbit() {
  const root = useRef<HTMLDivElement>(null)
  const note = useRef<HTMLParagraphElement>(null)
  useGSAP(
    (_c, safe) => {
      gsap.matchMedia().add(OK, () => {
        const sats = gsap.utils.toArray<HTMLElement>('.or-sat', root.current)
        gsap.from('.or-core', { scale: 0, duration: 1, ease: 'elastic.out(1,0.5)' })
        gsap.from(sats, { scale: 0, autoAlpha: 0, duration: 0.7, stagger: 0.1, delay: 0.5, ease: 'back.out(2.5)' })
        const spin = gsap.to('.or-ring', { rotation: 360, duration: 60, ease: 'none', repeat: -1, transformOrigin: '50% 50%' })
        gsap.to(sats.map((el) => el.firstElementChild), { rotation: -360, duration: 60, ease: 'none', repeat: -1 })
        gsap.to('.or-ripple', { scale: 2.1, autoAlpha: 0, duration: 2.6, stagger: 0.85, ease: 'power1.out', repeat: -1, from: undefined })
        gsap.set('.or-ripple', { autoAlpha: 0.5 })
        const idle = note.current!.textContent
        sats.forEach((el) => {
          const inn = el.firstElementChild as HTMLElement
          const on = safe!(() => {
            gsap.to(spin, { timeScale: 0, duration: 0.5, ease: 'power2.out' })
            gsap.to(inn, { scale: 1.18, duration: 0.4, ease: 'back.out(3)' })
            note.current!.textContent = el.dataset.note ?? ''
          })
          const off = safe!(() => {
            gsap.to(spin, { timeScale: 1, duration: 1.2, ease: 'power2.inOut' })
            gsap.to(inn, { scale: 1, duration: 0.4 })
            note.current!.textContent = idle
          })
          el.addEventListener('pointerenter', on)
          el.addEventListener('pointerleave', off)
          el.addEventListener('focusin', on)
          el.addEventListener('focusout', off)
        })
      })
    },
    { scope: root },
  )
  return (
    <div ref={root} className="mx-auto w-full max-w-[34rem]">
      <div className="relative aspect-square w-full">
        <svg aria-hidden viewBox="0 0 100 100" className="absolute inset-0 size-full">
          <circle cx="50" cy="50" r="36" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth=".4" strokeDasharray="1 2.2" />
          <circle cx="50" cy="50" r="22" fill="none" stroke="currentColor" strokeOpacity=".15" strokeWidth=".3" />
        </svg>
        <span className="or-ripple absolute left-1/2 top-1/2 size-[22%] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-acid" />
        <span className="or-ripple absolute left-1/2 top-1/2 size-[22%] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-acid" />
        <div className="or-core absolute left-1/2 top-1/2 grid size-[22%] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-acid text-center text-[clamp(0.7rem,2.4vw,1rem)] font-semibold leading-tight text-on-acid shadow-lg">
          Coin
          <br />
          Gecko
        </div>
        <div className="or-ring absolute inset-0">
          {ORBIT.map((o, i) => {
            const a = (i / ORBIT.length) * Math.PI * 2 - Math.PI / 2
            return (
              <Link key={o.name} to={o.to} data-note={o.note} style={{ left: `${50 + Math.cos(a) * 33}%`, top: `${50 + Math.sin(a) * 36}%` }} className="or-sat absolute -translate-x-1/2 -translate-y-1/2">
                <span className="block whitespace-nowrap rounded-full border border-line bg-bg px-3 py-1.5 text-xs font-medium shadow-sm sm:text-sm">{o.name}</span>
              </Link>
            )
          })}
        </div>
      </div>
      <p ref={note} aria-live="polite" className="mt-2 min-h-[2.75rem] text-center text-sm text-dim">
        Six screens in Klyro take their numbers from CoinGecko. Hover one to see what.
      </p>
    </div>
  )
}

/** The public page: no sign-in, so anyone can see it. */
export default function CoinGecko() {
  const head = useRef<HTMLDivElement>(null)
  useGSAP(
    () => {
      gsap.matchMedia().add(OK, () => {
        const split = SplitText.create('.cg-title', { type: 'chars,lines', mask: 'lines', autoSplit: true, onSplit: (self) => gsap.from(self.chars, { yPercent: 120, rotate: 8, duration: 1, stagger: { each: 0.035, from: 'start' }, ease: 'expo.out' }) })
        gsap.from('.cg-sub', { autoAlpha: 0, y: 20, duration: 0.9, delay: 0.55, ease: 'power3.out' })
        return () => split.revert()
      })
      // The headline drifts up and fades slightly as the page scrolls.
      gsap.matchMedia().add(OK, () => {
        gsap.to('.cg-title', { yPercent: -18, autoAlpha: 0.2, ease: 'none', scrollTrigger: { trigger: head.current, start: 'top top', end: 'bottom top', scrub: true } })
      })
    },
    { scope: head },
  )
  return (
    <>
      <SiteNav />
      <main data-no-motion className="w-full px-5 py-10 sm:px-8 2xl:px-16">
        <div ref={head} className="mb-8 grid items-center gap-8 lg:grid-cols-[1.1fr_1fr]">
          <div>
            <h1 className="cg-title font-display text-4xl font-semibold leading-[1.05] tracking-tight sm:text-6xl">Real naira you can get out</h1>
            <p className="cg-sub mt-3 max-w-xl text-dim">Not the listed price: what a sale would really fetch, worked out from CoinGecko's on-chain pool data. Here is every screen that uses CoinGecko, and the calls Klyro makes, live.</p>
            <div className="cg-sub mt-6 flex flex-wrap gap-2">
              <Link to="/solana" className="inline-flex h-11 items-center rounded-full bg-acid px-5 text-sm font-semibold text-on-acid">
                Paste a Solana address
              </Link>
              <a href="#live" className="inline-flex h-11 items-center rounded-full border border-line px-5 text-sm font-medium">
                See the live calls
              </a>
            </div>
          </div>
          <Orbit />
        </div>
        <div className="mb-8">
          <Flow />
        </div>
        <CoinGeckoBody />
      </main>
      <Footer />
    </>
  )
}
