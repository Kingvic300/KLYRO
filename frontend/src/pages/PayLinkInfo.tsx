/** Public page about the payment link: what the payer does, what the owner gets, and what a Klyro ID costs. */
import { useRef } from 'react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { useGSAP } from '@gsap/react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { Footer, PayWith, SiteNav } from './Landing'
import { PageHero } from '../components/PageHero'
import { Stroke } from '../components/Stroke'

gsap.registerPlugin(useGSAP, ScrollTrigger)

const STEPS = [
  { name: 'Share your link', body: 'It is your name after /pay/. Send it in a chat, or show it as a QR code.' },
  { name: 'They pick a coin', body: 'The page opens with no account and no sign-in. They choose the coin and network they already have.' },
  { name: 'They send it', body: 'They get an address and pay from their own wallet. If the coin has to be converted, they see the fee before they send.' },
  { name: 'You get the money', body: 'USDC and XLM on Stellar arrive as they are. Other coins are converted and arrive as USDC on Stellar.' },
]
const FACTS = [
  { q: 'What does a name cost?', a: 'Five characters or more is free, one for each wallet, with no end date. Shorter names and some common words are rented by the year.' },
  { q: 'Can I change it?', a: 'Yes. The old name still pays you for 90 days, and nobody else can take it in that time.' },
  { q: 'Who can see my addresses?', a: 'Anyone can see your Stellar address. Your addresses on other networks stay off the link until you switch them on.' },
  { q: 'Who converts the coins?', a: 'NEAR Intents does. The USDC then passes through Klyro’s own account on its way to you, and the payment page says so.' },
  { q: 'Can people type my name into another wallet?', a: 'No. Typing victor@klyro works inside Klyro. From any other wallet, people open your link.' },
]

/** Every coin flies from its tile into the USDC row, once. Pointing at a tile sends that coin again. */
function useCoinFlight() {
  const root = useRef<HTMLElement>(null)
  useGSAP(
    () => {
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        const card = root.current!.querySelector<HTMLElement>('[data-flight]')!
        const lands = card.querySelector<HTMLElement>('[data-lands]')!
        const target = lands.firstElementChild as HTMLElement
        const flying = new Map<HTMLElement, gsap.core.Timeline>()
        const fly = (tile: HTMLElement) => {
          if (flying.has(tile)) return
          const logo = tile.firstElementChild as HTMLElement
          const [c, a, b] = [card, logo, target].map((e) => e.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect]
          const coin = logo.cloneNode(true) as HTMLElement
          coin.setAttribute('aria-hidden', 'true')
          Object.assign(coin.style, { position: 'absolute', left: `${a.left - c.left - card.clientLeft}px`, top: `${a.top - c.top - card.clientTop}px`, pointerEvents: 'none', zIndex: '1' })
          card.append(coin)
          const end = () => (coin.remove(), flying.delete(tile))
          const tl = gsap.timeline({ onComplete: end })
          flying.set(tile, tl)
          tl.fromTo(logo, { scale: 0.7 }, { scale: 1, duration: 0.6, ease: 'back.out(2.5)' }, 0)
            .to(coin, { x: b.left - a.left, duration: 0.85, ease: 'power1.inOut' }, 0)
            .to(coin, { y: -22, duration: 0.25, ease: 'power2.out' }, 0)
            .to(coin, { y: b.top - a.top, duration: 0.6, ease: 'power2.in' }, 0.25)
            .to(coin, { opacity: 0, scale: 0.5, duration: 0.12 }, 0.8)
            .fromTo(target, { scale: 1.3 }, { scale: 1, duration: 0.5, ease: 'back.out(3)', immediateRender: false, overwrite: 'auto' }, 0.85)
        }
        const tiles = [...card.querySelectorAll<HTMLElement>('[data-coin]')]
        const queue = gsap.timeline({ paused: true, delay: 0.7 })
        tiles.forEach((t, i) => queue.call(fly, [t], i * 0.45))
        ScrollTrigger.create({ trigger: card, start: 'clamp(top 75%)', once: true, onEnter: () => void queue.play() })
        const offs = tiles.map((t) => {
          const on = () => fly(t)
          t.addEventListener('pointerenter', on)
          return () => t.removeEventListener('pointerenter', on)
        })
        return () => {
          offs.forEach((f) => f())
          flying.forEach((tl) => tl.progress(1).kill())
        }
      })
    },
    { scope: root },
  )
  return root
}

export default function PayLinkInfo() {
  const root = useCoinFlight()
  return (
    <div className='relative overflow-x-clip'>
      <SiteNav />
      <main ref={root} data-no-motion>
        <PageHero art='link' title='One name. Any coin.'>
          <p>Pick a name like victor@klyro and share its link. People pay it from the wallet they already have, with no Klyro account. Coins from other networks arrive as USDC on Stellar, minus a conversion fee they see first.</p>
          <Link to='/app/id' className='mt-8 inline-flex h-14 items-center gap-2 rounded-full bg-acid px-8 text-lg font-semibold text-on-acid hover:bg-acid-hi'>
            Get your Klyro ID <ArrowRight className='size-5' />
          </Link>
        </PageHero>
        <section className='px-5 pb-16 sm:px-8 sm:pb-24 2xl:px-16'>
          <PayWith wide />
        </section>
        <section className='border-t border-line px-5 py-16 sm:px-8 sm:py-24 2xl:px-16'>
          <h2 className='font-display text-3xl font-bold tracking-[-0.03em] sm:text-5xl'>How a payment reaches you</h2>
          <ol className='mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 xl:grid-cols-4'>
            {STEPS.map((s, i) => (
              <li key={s.name} className='border-t border-line pt-5'>
                <p className='font-display text-xl font-semibold'>{i + 1}. <Stroke>{s.name}</Stroke></p>
                <p className='mt-2 text-lg leading-relaxed text-dim'>{s.body}</p>
              </li>
            ))}
          </ol>
        </section>
        <section className='grid gap-10 border-t border-line px-5 py-16 sm:px-8 sm:py-24 lg:grid-cols-[0.8fr_1.2fr] 2xl:px-16'>
          <h2 className='font-display text-3xl font-bold tracking-[-0.03em] sm:text-5xl'>Good to know</h2>
          <dl className='border-t border-line'>
            {FACTS.map((f) => (
              <div key={f.q} className='border-b border-line py-5'>
                <dt className='text-lg font-medium'><Stroke wrap>{f.q}</Stroke></dt>
                <dd className='mt-1 text-lg leading-relaxed text-dim'>{f.a}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>
      <Footer />
    </div>
  )
}
