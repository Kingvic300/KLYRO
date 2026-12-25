/** The front door for developers: what the API does, shown working, then a key from the console or the docs. */
import { useRef, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import { useGSAP } from '@gsap/react'
import { ArrowRight, Bell, Check, Fingerprint, Landmark, Lock, Plus } from 'lucide-react'
import { Footer, SiteNav } from './Landing'
import { Mark } from '../components/Logo'
import { PageArt } from '../components/PageArt'
import { TokenLogo } from '../components/TokenLogo'
import { cx } from '../components/ui'

gsap.registerPlugin(useGSAP, ScrollTrigger, SplitText)

const wrap = 'w-full px-5 sm:px-8 2xl:px-16'
const primary = 'inline-flex h-14 items-center justify-center gap-2 rounded-full bg-acid px-8 text-lg font-semibold text-on-acid transition-transform hover:bg-acid-hi active:scale-[0.97]'
const second = 'inline-flex h-14 items-center justify-center rounded-full border border-line-strong px-8 text-lg font-medium transition-colors hover:border-fg'
const stage = 'overflow-hidden rounded-[28px] bg-raise sm:rounded-[40px]'
const card = 'rounded-[22px] bg-panel text-fg shadow-[var(--k-shadow)] sm:rounded-[28px]'

const FAQ = [
  { q: 'What do I need to start?', a: 'An invite. Request access and tell us what you are building. Once you are in, make an app in the console and copy its API key.' },
  { q: 'Is there a test mode?', a: 'No. There is no sandbox, so every call that pays moves real money. Start with small amounts.' },
  { q: 'What does it cost?', a: '0.5% of each payment request, naira collection and naira payout (at most 5 USDC on a payout), taken from inside the payment. Calls are free, and there is nothing to top up.' },
  { q: 'Does Klyro hold my money?', a: 'Payment requests pay your own Stellar address. Payouts work differently: you send Klyro the USDC and it pays the person. If a payout fails, you get it all back.' },
  { q: 'Is there an SDK?', a: 'Not yet. The API is plain HTTP with JSON, so any language can call it. The docs have examples in cURL, TypeScript, Python and Go.' },
  { q: 'Has Klyro been audited?', a: 'No. Keep amounts small. The Proof page lists what you can check yourself.' },
]

/**
 * No `once: true` on a ScrollTrigger here or on the other pages: it removes itself while GSAP is still going through its
 * list, which crashes a page opened already scrolled down. Without it, a scene still plays only once.
 */
/** Plays a scene once: at once when it opens the page, or when it scrolls into view. Without motion, the scene stays as it is drawn: finished. */
function useScene(root: RefObject<HTMLElement | null>, build: (tl: gsap.core.Timeline, q: gsap.utils.SelectorFunc) => void, now?: boolean) {
  useGSAP(
    () => {
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        const tl = gsap.timeline({ defaults: { ease: 'expo.out', duration: 0.7 }, ...(now ? { delay: 0.35 } : { scrollTrigger: { trigger: root.current, start: 'top 72%' } }) })
        build(tl, gsap.utils.selector(root))
      })
    },
    { scope: root },
  )
}

function Row({ children, in: deep }: { children: ReactNode; in?: boolean }) {
  return <span data-line className={cx('block', deep && 'pl-5')}>{children}</span>
}

function Dots() {
  return <span aria-hidden className="flex gap-1.5">{[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-line-strong" />)}</span>
}

/** Code and an assistant both lead to Klyro, and a payment comes out. */
function Opening() {
  const root = useRef<HTMLDivElement>(null)
  useScene(root, (tl, q) => {
    tl.from(q('[data-card]'), { y: 50, opacity: 0, stagger: 0.12, duration: 0.9 }, 0)
      .from(q('[data-line]'), { opacity: 0, x: -10, stagger: 0.07, duration: 0.35 }, 0.35)
      .fromTo(q('[data-wire]'), { clipPath: 'inset(-10% 100% -10% 0%)' }, { clipPath: 'inset(-10% 0% -10% 0%)', duration: 0.6, stagger: 0.55, ease: 'power2.inOut' }, 0.95)
      .from(q('[data-paid]'), { scale: 0.86, y: 20, opacity: 0, duration: 0.7, ease: 'back.out(1.8)' }, 1.95)
      .from(q('[data-tag]'), { scale: 0, duration: 0.45, ease: 'back.out(2.5)' }, 2.35)
  }, true)
  const wire = { vectorEffect: 'non-scaling-stroke' as const, fill: 'none', stroke: 'var(--k-accent)', strokeWidth: 3, strokeLinecap: 'round' as const }
  return (
    <div ref={root} className={cx(stage, 'px-4 py-10 sm:px-10 sm:py-16 lg:px-14 lg:py-20')}>
      <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(40px,0.35fr)_minmax(180px,0.7fr)_minmax(30px,0.25fr)_minmax(0,1.05fr)] lg:gap-0">
        <div className="space-y-4">
          <div data-card className={cx(card, 'theme-dark overflow-hidden')}>
            <p className="flex items-center gap-4 border-b border-line px-5 py-3.5 font-mono text-sm text-dim sm:px-6"><Dots /> checkout.ts</p>
            <pre className="px-5 py-5 font-mono text-[13px] leading-[1.8] whitespace-pre-wrap sm:px-6 sm:text-[15px]">
              <Row>{'await klyro('}<b className="font-normal text-acid">'POST'</b>{', '}<b className="font-normal text-acid">'/payment-requests'</b>{', {'}</Row>
              <Row in>to: <b className="font-normal text-acid">'G…'</b>,</Row>
              <Row in>asset: <b className="font-normal text-acid">'USDC'</b>, amount: <b className="font-normal text-acid">'12.50'</b>,</Row>
              <Row in>memo: <b className="font-normal text-acid">'Order 1042'</b>,</Row>
              <Row>{'})'}</Row>
            </pre>
          </div>
          <div data-card className={cx(card, 'overflow-hidden')}>
            <p className="flex items-center gap-4 border-b border-line px-5 py-3.5 font-mono text-sm text-dim sm:px-6"><Dots /> your AI assistant</p>
            <div className="space-y-4 px-5 py-5 sm:px-6">
              <p data-line className="font-medium sm:text-lg">Add Klyro payments to my checkout.</p>
              <div data-line className="flex gap-3 font-mono text-[13px] leading-[1.7] sm:text-[15px]">
                <Check className="mt-1 size-4 shrink-0 text-mint" strokeWidth={3} />
                <span className="min-w-0"><span className="block">Read klyro llms.txt</span><span className="block text-dim">every route, status and error</span></span>
              </div>
              <div data-line className="flex gap-3 font-mono text-[13px] leading-[1.7] sm:text-[15px]">
                <Check className="mt-1 size-4 shrink-0 text-mint" strokeWidth={3} />
                <span className="min-w-0"><span className="block">Wrote checkout/route.ts</span><span className="block text-dim">POST /payment-requests</span></span>
              </div>
            </div>
          </div>
        </div>
        <svg data-wire viewBox="0 0 100 100" preserveAspectRatio="none" className="hidden h-full w-full lg:block" aria-hidden>
          <path {...wire} d="M0 24H50V50H100" />
          <path {...wire} d="M0 76H50V50H100" />
        </svg>
        <PageArt art="code" className="mx-auto max-w-[200px] lg:max-w-none lg:px-4" />
        <svg data-wire viewBox="0 0 100 100" preserveAspectRatio="none" className="hidden h-full w-full lg:block" aria-hidden>
          <path {...wire} d="M0 50H100" />
        </svg>
        <div data-paid className={cx(card, 'flex items-center gap-3 p-5 sm:gap-4 sm:p-7')}>
          <TokenLogo symbol="USDC" network="Stellar" className="size-11 shrink-0 sm:size-14" />
          <span className="min-w-0 flex-1">
            <span className="block font-display text-2xl font-bold tracking-tight whitespace-nowrap sm:text-3xl">12.50 USDC</span>
            <span className="block text-dim">Order 1042</span>
          </span>
          <span data-tag className="rounded-full bg-mint/12 px-3.5 py-1.5 font-semibold text-mint">Paid</span>
        </div>
      </div>
    </div>
  )
}

/** Half of a pair: a scene above, words and a link below. */
function Half({ title, body, to, link, children, scene }: { title: string; body: string; to: string; link: string; children: ReactNode; scene: (tl: gsap.core.Timeline, q: gsap.utils.SelectorFunc) => void }) {
  const root = useRef<HTMLDivElement>(null)
  useScene(root, scene)
  const go = 'mt-4 inline-flex min-h-11 items-center gap-2 text-lg font-semibold underline decoration-line-strong decoration-2 underline-offset-[6px] hover:decoration-fg'
  return (
    <div ref={root} className={cx(stage, 'flex flex-col')}>
      <div className="grid flex-1 place-items-center px-4 pt-10 sm:px-10 sm:pt-14"><div className="w-full max-w-[440px]">{children}</div></div>
      <div className="p-6 pt-8 sm:p-10">
        <h3 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h3>
        <p className="mt-2 max-w-xl text-lg leading-relaxed text-dim">{body}</p>
        {to.endsWith('.txt') ? <a href={to} className={go}>{link} <ArrowRight className="size-5" /></a> : <Link to={to} className={go}>{link} <ArrowRight className="size-5" /></Link>}
      </div>
    </div>
  )
}

const IN: [string, string, string, string][] = [
  ['USDT', 'Tron', 'USDT on Tron', 'Klyro ID'],
  ['BTC', 'Bitcoin', 'Bitcoin', 'Klyro ID'],
  ['USDC', 'Stellar', 'USDC on Stellar', 'Payment request'],
]

function MoneyIn() {
  const root = useRef<HTMLDivElement>(null)
  useScene(root, (tl, q) => {
    tl.from(q('[data-row]'), { x: 60, opacity: 0, stagger: 0.14 }).from(q('[data-got]'), { scale: 0, stagger: 0.14, duration: 0.5, ease: 'back.out(2.5)' }, 0.5)
  })
  return (
    <div ref={root} className={cx(stage, 'grid grid-cols-[minmax(0,1fr)] items-center gap-10 p-6 sm:p-10 lg:grid-cols-2 lg:p-14')}>
      <div>
        <h3 className="font-display text-3xl font-semibold tracking-tight text-balance sm:text-5xl">They pay with what they have.</h3>
        <p className="mt-4 max-w-xl text-lg leading-relaxed text-dim">Coins from other networks, naira from a bank, or USDC from a Klyro account. It reaches you as USDC on Stellar.</p>
        <Link to="/docs/networks" className="mt-5 inline-flex min-h-11 items-center gap-2 text-lg font-semibold underline decoration-line-strong decoration-2 underline-offset-[6px] hover:decoration-fg">See every network <ArrowRight className="size-5" /></Link>
      </div>
      <ul className={cx(card, 'divide-y divide-line px-5 sm:px-7')}>
        <li data-row className="flex items-center gap-4 py-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-raise"><Landmark className="size-5" /></span>
          <span className="min-w-0 flex-1"><span className="block text-lg font-semibold">Naira</span><span className="block text-dim">Bank transfer</span></span>
          <ArrowRight className="size-5 shrink-0 text-dim" /><span data-got className="shrink-0"><TokenLogo symbol="USDC" className="size-9" /></span>
        </li>
        {IN.map(([symbol, network, name, how]) => (
          <li key={name} data-row className="flex items-center gap-4 py-4">
            <TokenLogo symbol={symbol} network={network} className="size-11 shrink-0" />
            <span className="min-w-0 flex-1"><span className="block text-lg font-semibold">{name}</span><span className="block text-dim">{how}</span></span>
            <ArrowRight className="size-5 shrink-0 text-dim" /><span data-got className="shrink-0"><TokenLogo symbol="USDC" className="size-9" /></span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const EVENTS = ['naira.order.delivered', 'payment.confirmed', 'naira.payout.success', 'payment.refunded']

export default function Developers() {
  const hero = useRef<HTMLElement>(null)
  useGSAP(
    () => {
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        const split = SplitText.create('h1', { type: 'words' })
        gsap.from(split.words, { yPercent: 60, opacity: 0, duration: 0.8, stagger: 0.06, ease: 'expo.out', onComplete: () => split.revert() })
        gsap.from('[data-rest] > *', { y: 20, opacity: 0, duration: 0.7, stagger: 0.08, delay: 0.2, ease: 'expo.out', clearProps: 'opacity,transform' })
      })
    },
    { scope: hero },
  )
  const h2 = 'font-display text-4xl font-bold tracking-[-0.03em] text-balance sm:text-6xl'
  return (
    <div className="relative overflow-x-clip">
      <SiteNav />
      <main data-no-motion>
        <section ref={hero} className={cx(wrap, 'pt-8 text-center sm:pt-14')}>
          <h1 className="font-display text-[clamp(2.4rem,11.4vw,5rem)] leading-[0.98] font-bold tracking-[-0.045em] lg:text-[clamp(4rem,6.2vw,8rem)]"><span className="max-sm:block">One API.</span> <span className="max-sm:block">Any way they pay.</span></h1>
          <div data-rest className="mx-auto mt-6 max-w-2xl lg:mt-8">
            <p className="text-lg leading-relaxed text-dim sm:text-xl">Take naira, USDC and coins from other networks. Pay out to any Nigerian bank. Write the code yourself, or let your AI assistant do it.</p>
            <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <Link to="/console" className={primary}>Get an API key <ArrowRight className="size-5" /></Link>
              <Link to="/docs" className={second}>Read the docs</Link>
            </div>
          </div>
        </section>

        <section className={cx(wrap, 'mt-12 sm:mt-16')}><Opening /></section>

        <section className={cx(wrap, 'pt-24 sm:pt-36')}>
          <h2 className={h2}>Choose how you build</h2>
          <div className="mt-10 grid grid-cols-[minmax(0,1fr)] gap-4 sm:gap-6 lg:grid-cols-2">
            <Half
              title="Call the API"
              body="Make a payment request on your server and send the person to it. They approve with a fingerprint or face, and you get a webhook."
              to="/docs/payment-requests"
              link="Payment requests"
              scene={(tl, q) => {
                tl.from(q('[data-sheet]'), { y: 80, opacity: 0, duration: 0.9 }).from(q('[data-part]'), { y: 16, opacity: 0, stagger: 0.08, duration: 0.5 }, 0.25)
                tl.fromTo(q('[data-ask]'), { opacity: 1 }, { opacity: 0, duration: 0.2, ease: 'none' }, 1.6).from(q('[data-done]'), { opacity: 0, scale: 0.7, duration: 0.5, ease: 'back.out(2)' }, 1.7)
              }}
            >
              <div data-sheet className={cx(card, 'overflow-hidden')}>
                <p className="flex items-center gap-3 border-b border-line px-5 py-3.5 text-dim"><Dots /><span className="flex min-w-0 items-center gap-1.5 truncate rounded-full bg-raise px-3 py-1 text-sm"><Lock className="size-3.5 shrink-0" /> klyro.usestakesync.xyz</span></p>
                <div className="space-y-5 p-5 sm:p-7">
                  <div data-part className="flex items-center gap-3"><Mark className="size-11" /><span><span className="block text-lg font-semibold">Pay your shop</span><span className="block text-dim">Order 1042</span></span></div>
                  <p data-part className="flex items-center gap-3 font-display text-4xl font-bold tracking-tight">12.50 <TokenLogo symbol="USDC" network="Stellar" className="size-9" /> <span className="text-2xl">USDC</span></p>
                  <div data-part className="relative grid h-14 place-items-center rounded-full bg-acid text-lg font-semibold text-on-acid">
                    <span data-ask aria-hidden className="col-start-1 row-start-1 flex items-center gap-2 opacity-0"><Fingerprint className="size-5" /> Approve</span>
                    <span data-done className="col-start-1 row-start-1 flex items-center gap-2"><Check className="size-5" strokeWidth={3} /> Paid</span>
                  </div>
                </div>
              </div>
            </Half>
            <Half
              title="Let your AI build it"
              body="Give your assistant one link. It holds every route, status, error code and working example, so it writes calls that exist."
              to="/docs/sdks"
              link="Copy the prompt"
              scene={(tl, q) => {
                tl.from(q('[data-say]'), { y: 30, opacity: 0, scale: 0.94, stagger: 0.45, duration: 0.6, ease: 'back.out(1.5)' })
              }}
            >
              <div className="space-y-4">
                <p data-say className="ml-auto w-fit max-w-[90%] origin-bottom-right rounded-[24px] rounded-br-md bg-fg px-5 py-4 text-lg leading-snug text-ink">Read klyro.usestakesync.xyz/llms.txt and add payments to my shop.</p>
                <div data-say className={cx(card, 'origin-bottom-left p-5')}>
                  <p className="flex items-center justify-between gap-3 font-mono text-sm font-semibold sm:text-base"><span className="min-w-0 truncate">POST /payment-requests</span> <span className="rounded-full bg-mint/12 px-3 py-1 font-sans text-sm text-mint">Added</span></p>
                  <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 rounded-2xl bg-raise p-4 font-mono text-sm">
                    <dt className="text-dim">asset</dt><dd>"USDC"</dd>
                    <dt className="text-dim">amount</dt><dd>cart.total</dd>
                    <dt className="text-dim">idempotencyKey</dt><dd className="truncate">order.id</dd>
                  </dl>
                </div>
                <p data-say className={cx(card, 'w-fit max-w-[90%] origin-bottom-left rounded-bl-md px-5 py-4 text-lg leading-snug')}>Done. The webhook checks the signature before it marks an order as paid.</p>
              </div>
            </Half>
          </div>
        </section>

        <section className={cx(wrap, 'pt-24 sm:pt-36')}>
          <h2 className={h2}>Money in, money out</h2>
          <div className="mt-10 space-y-4 sm:space-y-6">
            <MoneyIn />
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:gap-6 lg:grid-cols-2">
              <Half
                title="Pay out in naira"
                body="Check the account name, then send to any Nigerian bank. You fund it with USDC. If it fails, you get it all back."
                to="/docs/naira-out"
                link="Naira payouts"
                scene={(tl, q) => {
                  tl.from(q('[data-sheet]'), { y: 60, opacity: 0, duration: 0.8 }).from(q('[data-step]'), { x: -24, opacity: 0, stagger: 0.3, duration: 0.5 }, 0.3)
                }}
              >
                <div data-sheet className={cx(card, 'p-5 sm:p-7')}>
                  <p className="text-dim">Payout</p>
                  <p className="font-display text-4xl font-bold tracking-tight">₦20,000</p>
                  <ul className="mt-5 space-y-3.5 border-t border-line pt-5 text-lg">
                    {['Account name checked', 'USDC received', 'Naira in the bank'].map((t) => (
                      <li key={t} data-step className="flex items-center gap-3"><span className="grid size-7 shrink-0 place-items-center rounded-full bg-mint/12 text-mint"><Check className="size-4" strokeWidth={3} /></span> {t}</li>
                    ))}
                  </ul>
                </div>
              </Half>
              <Half
                title="Know the moment it moves"
                body="A signed webhook tells your server when a payment lands, a payout arrives or a refund goes back."
                to="/docs/webhooks"
                link="Webhooks"
                scene={(tl, q) => {
                  tl.from(q('[data-event]'), { y: -36, opacity: 0, stagger: { each: 0.22, from: 'end' }, duration: 0.6, ease: 'back.out(1.4)' }).from(q('[data-bell]'), { rotation: -28, transformOrigin: '50% 10%', stagger: { each: 0.22, from: 'end' }, duration: 1.1, ease: 'elastic.out(1,0.3)' }, 0.1)
                }}
              >
                <ul className="space-y-3">
                  {EVENTS.map((e) => (
                    <li key={e} data-event className={cx(card, 'flex items-center gap-3.5 px-5 py-4 font-mono text-sm sm:text-base')}>
                      <Bell data-bell className="size-5 shrink-0 text-acid-ink" /> <span className="min-w-0 truncate">{e}</span>
                    </li>
                  ))}
                </ul>
              </Half>
            </div>
          </div>
        </section>

        <section className={cx(wrap, 'pt-24 pb-24 sm:pt-36 sm:pb-36')}>
          <h2 className={h2}>Before you start</h2>
          <div className="mt-10 border-t border-line">
            {FAQ.map((f) => (
              <details key={f.q} className="faq group border-b border-line">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-6 text-xl font-semibold sm:py-7 sm:text-2xl [&::-webkit-details-marker]:hidden">
                  {f.q}
                  <Plus className="size-6 shrink-0 transition-transform duration-300 group-open:rotate-45" />
                </summary>
                <p className="max-w-3xl pb-7 text-lg leading-relaxed text-dim">{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="bg-acid px-5 py-24 text-center text-on-acid sm:py-36">
          <h2 className="mx-auto max-w-[16ch] font-display text-[clamp(2.75rem,8vw,7.5rem)] leading-[0.98] font-bold tracking-[-0.045em] text-balance">Take your first payment.</h2>
          <div className="mt-10 flex flex-col justify-center gap-3 sm:flex-row">
            <Link to="/console" className="inline-flex h-14 items-center justify-center gap-2 rounded-full bg-on-acid px-8 text-lg font-semibold text-acid transition-transform active:scale-[0.97]">Get an API key <ArrowRight className="size-5" /></Link>
            <Link to="/docs" className="inline-flex h-14 items-center justify-center rounded-full border-2 border-on-acid px-8 text-lg font-semibold">Read the docs</Link>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  )
}
