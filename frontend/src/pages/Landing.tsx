/** The public home page, with the site header and footer other public pages use. */
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, useMotionValueEvent, useReducedMotion, useScroll, useSpring } from 'motion/react'
import { ArrowRight, ArrowUpRight, Check, Fingerprint } from 'lucide-react'
import { Logo, Mark } from '../components/Logo'
import { ThemeToggle, cx, ease } from '../components/ui'
import { Snippet } from './Developers'
import { KeyholeStory } from '../components/KeyholeStory'
import { NetworkLogo, TokenLogo } from '../components/TokenLogo'

const wrap = 'w-full px-5 sm:px-8 2xl:px-16'

/* ------------------------------------------------------------------ nav */

const links = [
  { label: 'Pay link', href: '/pay-link' },
  { label: 'Security', href: '/security' },
  { label: 'Proof', href: '/proof' },
  { label: 'Developers', href: '/developers' },
]

export function SiteNav() {
  const [open, setOpen] = useState(false)
  const [hover, setHover] = useState<string | null>(null)
  const [compact, setCompact] = useState(false)
  const { scrollY, scrollYProgress } = useScroll()
  const progress = useSpring(scrollYProgress, { stiffness: 200, damping: 30 })
  const { pathname } = useLocation()
  useMotionValueEvent(scrollY, 'change', (y) => setCompact(y > 40))
  useEffect(() => setOpen(false), [pathname])

  return (
    <>
      <div className="h-24" aria-hidden />
      <header className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center px-3 pt-4">
        <motion.nav
          layout
          initial={{ y: -40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 260, damping: 30 }}
          className={cx(
            'pointer-events-auto relative w-full overflow-hidden border border-line bg-panel/85 shadow-[0_12px_40px_-16px_rgb(16_16_28/0.25)] backdrop-blur-xl',
            open ? 'max-w-md rounded-[28px]' : 'max-w-fit rounded-full',
          )}
        >
          <motion.div layout="position" className={cx('flex items-center gap-1 transition-[padding] duration-300', compact ? 'p-1' : 'p-1.5')}>
            <Link to="/" aria-label="Klyro home" className="group flex items-center gap-2 rounded-full py-1 pr-3 pl-2.5">
              <Mark className={cx('transition duration-300 group-hover:-rotate-12', compact ? 'size-7' : 'size-8')} />
              <span className="font-display text-[19px] font-bold tracking-[-0.04em]">klyro</span>
            </Link>

            <span className="mx-1 hidden h-6 w-px bg-line md:block" />

            <ul className="hidden items-center md:flex" onMouseLeave={() => setHover(null)}>
              {links.map((l) => {
                const here = l.href === pathname || pathname.startsWith(`${l.href}/`)
                const lit = hover ? hover === l.label : here
                return (
                  <li key={l.label}>
                    <a href={l.href} onMouseEnter={() => setHover(l.label)} className={cx('relative block px-3.5 py-2 text-[14.5px] font-medium transition-colors', lit ? 'text-fg' : 'text-dim')}>
                      {lit && <motion.span layoutId="dock-marker" className="absolute inset-x-3 bottom-1.5 h-[5px] rounded-full bg-acid" transition={{ type: 'spring', stiffness: 520, damping: 36 }} />}
                      <span className="relative">{l.label}</span>
                    </a>
                  </li>
                )
              })}
            </ul>

            <span className="ml-auto flex items-center gap-1 pl-2">
              <ThemeToggle className="border-transparent" />
              <Link
                to="/app"
                className={cx(
                  'group hidden items-center gap-2 rounded-full bg-fg pr-4 pl-1 text-sm font-semibold text-ink transition-[height,transform] duration-300 active:scale-[0.97] sm:inline-flex',
                  compact ? 'h-9' : 'h-10',
                )}
              >
                <span className={cx('grid place-items-center rounded-full bg-acid text-on-acid transition duration-300', compact ? 'size-7' : 'size-8')}>
                  <Fingerprint className="size-4 transition-transform duration-500 group-hover:rotate-[360deg]" strokeWidth={2} />
                </span>
                Open wallet
              </Link>
              <button
                className="grid size-10 place-items-center rounded-full text-fg hover:bg-raise md:hidden"
                onClick={() => setOpen(!open)}
                aria-label={open ? 'Close menu' : 'Open menu'}
                aria-expanded={open}
              >
                <span className="relative block h-3 w-[18px]">
                  <span className={cx('absolute left-0 h-0.5 w-[18px] rounded bg-current transition duration-300', open ? 'top-[5px] rotate-45' : 'top-0')} />
                  <span className={cx('absolute left-0 h-0.5 w-[18px] rounded bg-current transition duration-300', open ? 'top-[5px] -rotate-45' : 'top-2.5')} />
                </span>
              </button>
            </span>
          </motion.div>

          <AnimatePresence initial={false}>
            {open && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.3, ease }} className="md:hidden">
                <ul className="px-3 pt-1 pb-2">
                  {links.map((l, i) => (
                    <motion.li key={l.label} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 + i * 0.05 }}>
                      <a href={l.href} onClick={() => setOpen(false)} className="flex items-center justify-between rounded-2xl px-3 py-3 font-display text-2xl font-semibold tracking-tight hover:bg-raise">
                        {l.label}
                        <ArrowRight className="size-5 text-faint" />
                      </a>
                    </motion.li>
                  ))}
                </ul>
                <div className="p-3 pt-0">
                  <Link to="/app" className="flex h-12 items-center justify-center gap-2 rounded-full bg-acid font-semibold text-on-acid">
                    <Fingerprint className="size-5" strokeWidth={1.8} /> Open wallet
                  </Link>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <motion.span aria-hidden style={{ scaleX: progress }} className="absolute inset-x-6 bottom-0 h-[2px] origin-left rounded-full bg-acid" />
        </motion.nav>
      </header>
    </>
  )
}

/* ------------------------------------------------------------------ hold to approve */

const CHECKS = ['You signed this exact payment', 'You signed it on Klyro’s site', 'The key was made for Klyro', 'Your face or fingerprint was checked', 'The signature is real']

export function HoldToApprove() {
  const [progress, setProgress] = useState(0)
  const [done, setDone] = useState(false)
  const raf = useRef(0)
  const start = useRef(0)
  const HOLD = 1400

  function begin() {
    if (done) return
    start.current = performance.now() - progress * HOLD
    const tick = (t: number) => {
      const p = Math.min(1, (t - start.current) / HOLD)
      setProgress(p)
      if (p < 1) raf.current = requestAnimationFrame(tick)
      else setDone(true)
    }
    raf.current = requestAnimationFrame(tick)
  }
  function end() {
    cancelAnimationFrame(raf.current)
    if (!done) {
      const from = progress
      const t0 = performance.now()
      const back = (t: number) => {
        const p = Math.max(0, from - (t - t0) / 400)
        setProgress(p)
        if (p > 0) raf.current = requestAnimationFrame(back)
      }
      raf.current = requestAnimationFrame(back)
    }
  }
  useEffect(() => () => cancelAnimationFrame(raf.current), [])
  const passed = done ? CHECKS.length : Math.floor(progress * CHECKS.length)
  const C = 2 * Math.PI * 46
  const still = useReducedMotion()
  const holding = progress > 0 && !done
  const idle = !holding && !done && !still

  return (
    <div className='grid items-center gap-10 md:grid-cols-[auto_1fr] md:gap-12'>
      <div className='flex flex-col items-center'>
        <button
          onPointerDown={begin}
          onPointerUp={end}
          onPointerLeave={end}
          onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && !e.repeat && begin()}
          onKeyUp={end}
          aria-label={done ? 'Approved' : 'Press and hold to approve'}
          className='relative grid size-48 touch-none select-none place-items-center rounded-full sm:size-56'
        >
          {/* Idle: rings ripple out to invite a press. */}
          {idle &&
            [0, 1].map((i) => (
              <motion.span
                key={i}
                aria-hidden
                className='pointer-events-none absolute inset-0 rounded-full border-2 border-acid'
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: [0.9, 1.25], opacity: [0.45, 0] }}
                transition={{ duration: 2.4, repeat: Infinity, delay: i * 1.2, ease: 'easeOut' }}
              />
            ))}
          {/* Approved: one burst outward. */}
          <AnimatePresence>
            {done && !still && (
              <motion.span
                key='burst'
                aria-hidden
                className='pointer-events-none absolute inset-0 rounded-full border-4 border-mint'
                initial={{ scale: 1, opacity: 0.7 }}
                animate={{ scale: 1.45, opacity: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.8, ease: 'easeOut' }}
              />
            )}
          </AnimatePresence>
          <svg viewBox='0 0 100 100' className='absolute inset-0 -rotate-90'>
            <circle cx='50' cy='50' r='46' fill='none' stroke='var(--k-line)' strokeWidth='4' />
            <circle cx='50' cy='50' r='46' fill='none' stroke={done ? 'var(--k-mint)' : 'var(--k-accent)'} strokeWidth='4' strokeLinecap='round' strokeDasharray={C} strokeDashoffset={C * (1 - progress)} />
          </svg>
          <motion.span
            animate={{ scale: holding ? 0.94 - progress * 0.03 : 1 }}
            whileHover={still || done ? undefined : { scale: 1.03 }}
            transition={{ type: 'spring', stiffness: 400, damping: 24 }}
            style={{ boxShadow: holding && !still ? `0 0 ${12 + progress * 36}px color-mix(in oklab, var(--k-accent) ${30 + progress * 40}%, transparent)` : undefined }}
            className={cx('relative grid size-40 place-items-center overflow-hidden rounded-full transition-colors duration-500 sm:size-44', done ? 'bg-mint text-white' : 'bg-acid text-on-acid')}
          >
            {/* Holding: a scan line sweeps the fingerprint. */}
            {holding && !still && (
              <motion.span
                aria-hidden
                className='pointer-events-none absolute inset-x-6 h-0.5 rounded-full bg-current opacity-60 shadow-[0_0_12px_currentColor]'
                initial={{ top: '22%' }}
                animate={{ top: ['22%', '78%', '22%'] }}
                transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
              />
            )}
            <AnimatePresence mode='wait'>
              {done ? (
                <motion.span key='ok' initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 14 }}>
                  <Check className='size-20' strokeWidth={2.5} />
                </motion.span>
              ) : (
                <motion.span
                  key='fp'
                  initial={{ scale: 0.6, opacity: 0 }}
                  animate={idle ? { scale: [1, 1.06, 1], opacity: [0.85, 1, 0.85] } : { scale: 1, opacity: 1 }}
                  transition={idle ? { duration: 2.4, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.2 }}
                  exit={{ scale: 0.6, opacity: 0 }}
                >
                  <Fingerprint className='size-20' strokeWidth={1.4} />
                </motion.span>
              )}
            </AnimatePresence>
          </motion.span>
        </button>
        <div className='mt-5 h-5 text-center text-sm text-dim' aria-live='polite'>
          <AnimatePresence mode='wait' initial={false}>
            <motion.p
              key={done ? 'done' : holding ? 'hold' : 'idle'}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
            >
              {done ? 'Approved. Nothing was sent; this is a demo.' : holding ? `Keep holding… ${Math.round(progress * 100)}%` : 'Press and hold'}
            </motion.p>
          </AnimatePresence>
        </div>
        {done && (
          <button onClick={() => (setDone(false), setProgress(0))} className='mt-2 text-sm font-medium underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg'>
            Try again
          </button>
        )}
      </div>
      <div>
        <p className='font-display text-2xl font-semibold tracking-tight'>Send 25 USDC to Tola</p>
        <p className='mt-1 text-dim'>Your fingerprint or face signs. Your account then checks:</p>
        <ul className='mt-6 space-y-3'>
          {CHECKS.map((c, i) => {
            const ok = i < passed
            return (
              <li key={c} className='flex items-center gap-3'>
                <motion.span
                  animate={{ scale: ok ? [0.6, 1.15, 1] : 1 }}
                  transition={{ duration: 0.35 }}
                  className={cx('grid size-7 shrink-0 place-items-center rounded-full transition-colors', ok ? 'bg-mint text-white' : 'border-2 border-dashed border-line-strong')}
                >
                  {ok && <Check className='size-4' strokeWidth={3} />}
                </motion.span>
                <span className={cx('text-lg transition-colors', ok ? 'text-fg' : 'text-faint')}>{c}</span>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ content */

const features = [
  { name: 'Spending limits', body: 'Set the most one payment, and one day, can take. The account contract refuses anything over it, even if Klyro’s servers are hacked.' },
  { name: 'Guardians', body: 'People or devices you trust can move your Stellar account to a new phone after a waiting time. You get an email the moment they start.' },
  { name: 'No gas token', body: 'The network fee comes out of the payment, in the coin you send. You never buy a second coin first.' },
  { name: 'Emergency lock', body: 'Stop every payment out of your account at once, from any device you use to sign in.' },
  { name: 'Bills', body: 'Airtime, data, electricity and TV from the same balance.' },
]

export const FACTORY = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
export const REPO = 'https://github.com/Kingvic300/KLYRO'
const proof = [
  { what: 'The contract on Stellar mainnet', detail: `${FACTORY.slice(0, 6)}…${FACTORY.slice(-6)}`, href: `https://stellar.expert/explorer/public/contract/${FACTORY}` },
  { what: 'Live totals: wallets, payments, naira orders', detail: 'Transparency page', href: '/transparency' },
  { what: 'The source code and how to run it', detail: 'GitHub', href: REPO },
  { what: 'Contract and payment tests, run on every change', detail: 'Latest results', href: `${REPO}/actions/workflows/tests.yml` },
]

const rise = { initial: { opacity: 0, y: 24 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, margin: '-80px' }, transition: { duration: 0.7, ease } }

/* ------------------------------------------------------------------ page */

export default function Landing() {
  const [hover, setHover] = useState<number | null>(null)
  // Arriving with a section in the address (from another page's menu): the browser looked before the page was drawn.
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (id) document.getElementById(id)?.scrollIntoView()
  }, [])

  return (
    <div className='relative overflow-x-clip'>
      <SiteNav />

      <KeyholeStory />

      <OneName />

      {/* Hold to approve */}
      <section id='how' className={cx(wrap, 'grid scroll-mt-24 gap-14 py-24 sm:py-32 xl:grid-cols-[0.8fr_1.2fr] xl:items-center')}>
        <div>
          <motion.h2 {...rise} className='font-display text-4xl leading-[1.02] font-bold tracking-[-0.03em] text-balance sm:text-6xl'>
            It already knows it’s you.
          </motion.h2>
          <motion.p {...rise} className='mt-5 max-w-xl text-lg leading-relaxed text-dim'>
            No seed phrase and no password. One touch signs a payment, and your account on Stellar runs five checks before any money moves. Press and hold to try it.
          </motion.p>
        </div>
        <motion.div {...rise} className='card p-6 sm:p-10'>
          <HoldToApprove />
        </motion.div>
      </section>

      {/* Features index */}
      <section id='features' className='scroll-mt-24 border-t border-line'>
        <div className={cx(wrap, 'py-16 sm:py-32')}>
          <motion.h2 {...rise} className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl'>
            What’s inside
          </motion.h2>
          <ul className='mt-12 border-t border-line' onMouseLeave={() => setHover(null)}>
            {features.map((f, i) => (
              <motion.li
                key={f.name}
                initial='hidden'
                whileInView='shown'
                viewport={{ once: true, margin: '-80px' }}
                variants={{ hidden: { opacity: 0 }, shown: { opacity: 1 } }}
                onMouseEnter={() => setHover(i)}
                className='grid gap-2 border-b border-line py-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] sm:items-center sm:gap-10 sm:py-8'
              >
                <span className='relative w-fit font-display text-3xl font-semibold tracking-tight sm:text-5xl'>
                  {/* Drawn as the row comes into view, so it shows without a mouse too. */}
                  <motion.span
                    aria-hidden
                    variants={{ hidden: { scaleX: 0 }, shown: { scaleX: 1 } }}
                    transition={{ duration: 0.6, delay: 0.15, ease }}
                    style={{ originX: 0, rotate: -1 }}
                    className='absolute inset-x-[-0.1em] bottom-[0.1em] h-[0.38em] rounded-sm bg-acid'
                  />
                  <span className='relative'>{f.name}</span>
                </span>
                <span className={cx('text-lg leading-relaxed transition-colors duration-300', hover === null || hover === i ? 'text-fg' : 'text-faint')}>{f.body}</span>
              </motion.li>
            ))}
          </ul>
        </div>
      </section>

      {/* Proof */}
      <section id='proof' className={cx(wrap, 'grid scroll-mt-24 gap-10 pb-16 sm:pb-32 lg:grid-cols-[0.8fr_1.2fr]')}>
        <div>
          <h2 className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl'>Check it yourself</h2>
          <p className='mt-5 max-w-md text-lg leading-relaxed text-dim'>Klyro runs on Stellar mainnet with real money. It has not been audited yet, so keep amounts small.</p>
        </div>
        <ul className='border-t border-line'>
          {proof.map((x) => (
            <li key={x.what} className='border-b border-line'>
              <a href={x.href} {...(x.href.startsWith('http') ? { target: '_blank', rel: 'noreferrer' } : {})} className='group flex flex-col gap-1 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6'>
                <span className='text-lg font-medium'>{x.what}</span>
                <span className='flex shrink-0 items-center gap-1.5 text-dim underline decoration-line-strong underline-offset-4 group-hover:text-fg group-hover:decoration-fg'>
                  {x.detail} <ArrowUpRight className='size-4' />
                </span>
              </a>
            </li>
          ))}
        </ul>
      </section>

      {/* Developers */}
      <section className='border-t border-line'>
        <div className={cx(wrap, 'grid gap-12 py-16 sm:py-32 lg:grid-cols-[0.8fr_1.2fr] lg:items-center')}>
          <motion.div {...rise}>
            <h2 className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl'>Take naira in a few lines.</h2>
            <p className='mt-5 max-w-md text-lg leading-relaxed text-dim'>
              Your users pay by bank transfer and you receive USDC, with a signed webhook when it lands. One HTTP call to open an order.
            </p>
            <Link to='/developers' className='mt-8 inline-flex items-center gap-2 text-lg font-semibold underline decoration-line-strong decoration-[3px] underline-offset-[6px] hover:decoration-line-strong-ink'>
              Read the developer docs <ArrowRight className='size-5' />
            </Link>
          </motion.div>
          <motion.div {...rise}>
            <Snippet
              file='checkout.ts'
              code={`const r = await fetch('https://api.klyro.usestakesync.xyz/v1/connect/naira/orders', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-klyro-key': process.env.KLYRO_API_KEY },
  body: JSON.stringify({ customerRef: user.id, amountNgn: 5000, idempotencyKey: \`buy-\${order.id}\` }),
})
const { order } = await r.json()
// Show order.payTo: bank, account number and the exact amount
// You get USDC and a naira.order.delivered webhook when it's paid`}
            />
          </motion.div>
        </div>
      </section>

      {/* CTA */}
      <section className={cx(wrap, 'pb-16 sm:pb-24')}>
        <motion.div {...rise} className='relative overflow-hidden rounded-[28px] bg-acid px-6 py-12 text-on-acid sm:rounded-[32px] sm:px-14 sm:py-20'>
          <div className='relative flex flex-col items-start gap-10 lg:flex-row lg:items-end lg:justify-between'>
            <h2 className='max-w-3xl font-display text-5xl leading-[1.05] font-bold tracking-[-0.04em] sm:text-7xl'>Your money. One place.</h2>
            <Link to='/app' className='group inline-flex h-16 shrink-0 items-center gap-3 rounded-full bg-on-acid px-9 text-lg font-semibold text-acid transition-transform active:scale-[0.97]'>
              <Fingerprint className='size-6 transition-transform duration-500 group-hover:rotate-[360deg]' strokeWidth={1.8} /> Create an account
            </Link>
          </div>
        </motion.div>
      </section>

      <Footer />
    </div>
  )
}

const PAY_WITH = [
  ['BTC', 'Bitcoin'],
  ['ETH', 'Ethereum'],
  ['SOL', 'Solana'],
  ['USDT', 'Tron'],
  ['SUI', 'Sui'],
  ['USDC', 'Base'],
]

/** Klyro ID: the payment page anyone can open for a name, with a box to open one. */
export function OneName({ page }: { page?: boolean }) {
  // The page's own title on /pay-link, a section title on the home page.
  const H = page ? 'h1' : 'h2'
  const go = useNavigate()
  const [name, setName] = useState('')
  const clean = name.trim().toLowerCase().replace(/^@/, '').replace(/@klyro$/, '')
  return (
    <section id='klyro-id' className={cx(wrap, 'scroll-mt-24', page ? 'pt-10 pb-16 sm:pb-24' : 'py-16 sm:py-32')}>
      <div className='grid gap-10 lg:grid-cols-2 lg:items-center lg:gap-16'>
        <motion.div {...rise}>
          <H className='font-display text-4xl font-bold tracking-[-0.03em] sm:text-6xl'>One name. Any coin.</H>
          <p className='mt-5 max-w-lg text-lg leading-relaxed text-dim'>
            Pick a name like victor@klyro and share its link. People pay it from the wallet they already have, with no Klyro account. Coins from other networks arrive as USDC on Stellar, minus a conversion fee they see first.
          </p>
          <Link to='/app/id' className='mt-8 inline-flex h-12 items-center gap-2 rounded-full bg-acid px-6 font-semibold text-on-acid hover:bg-acid-hi'>
            Get your Klyro ID <ArrowRight className='size-4' />
          </Link>
        </motion.div>
        <motion.div {...rise} className='card p-5 sm:p-8'>
          <p className='font-display text-lg font-semibold'>Pay with</p>
          <ul className='mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3'>
            {PAY_WITH.map(([symbol, network]) => (
              <li key={symbol} className='flex items-center gap-2.5 rounded-2xl bg-raise p-3'>
                <TokenLogo symbol={symbol!} network={network} className='size-8 shrink-0' />
                <span className='min-w-0'>
                  <span className='block font-medium'>{symbol}</span>
                  <span className='block truncate text-sm text-dim'>{network}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className='mt-4 flex items-center gap-2.5 rounded-2xl border border-line p-3'>
            <TokenLogo symbol='USDC' className='size-8 shrink-0' />
            <span>They receive USDC on Stellar</span>
            <NetworkLogo network='Stellar' className='ml-auto size-6 shrink-0' />
          </p>
          <form
            className='mt-5 flex flex-col gap-2 sm:flex-row'
            onSubmit={(e) => {
              e.preventDefault()
              if (clean) go(`/pay/@${encodeURIComponent(clean)}`)
            }}
          >
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label='Klyro ID to pay'
              placeholder='name@klyro'
              autoCapitalize='none'
              autoComplete='off'
              spellCheck={false}
              className='h-12 min-w-0 shrink-0 rounded-full border sm:flex-1 border-line bg-transparent px-5 text-base outline-none focus:border-fg'
            />
            <button type='submit' disabled={!clean} className='h-12 rounded-full border border-line px-6 font-medium disabled:opacity-50'>
              Pay this ID
            </button>
          </form>
        </motion.div>
      </div>
    </section>
  )
}

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className={cx(wrap, 'flex flex-col gap-6 py-10 sm:flex-row sm:items-center sm:justify-between')}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-8">
          <Logo />
          <nav className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-dim">
            {[...links, { label: 'Changelog', href: '/changelog' }, { label: 'Transparency', href: '/transparency' }, { label: 'Brand', href: '/brand' }, { label: 'Terms', href: '/terms' }, { label: 'CoinGecko data', href: '/coingecko' }].map((l) => (
              <a key={l.label} href={l.href} className="hover:text-fg">
                {l.label}
              </a>
            ))}
          </nav>
        </div>
        <p className="text-sm text-dim">Live on Stellar mainnet. Not audited: keep amounts small.</p>
      </div>
    </footer>
  )
}
