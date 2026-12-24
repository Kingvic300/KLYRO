/** Public page about the payment link: what the payer does, what the owner gets, and what a Klyro ID costs. */
import { Footer, OneName, SiteNav } from './Landing'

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

export default function PayLinkInfo() {
  return (
    <div className='relative overflow-x-clip'>
      <SiteNav />
      <main data-no-motion>
        <OneName page />
        <section className='border-t border-line px-5 py-16 sm:px-8 sm:py-24 2xl:px-16'>
          <h2 className='font-display text-3xl font-bold tracking-[-0.03em] sm:text-5xl'>How a payment reaches you</h2>
          <ol className='mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 xl:grid-cols-4'>
            {STEPS.map((s, i) => (
              <li key={s.name} className='border-t border-line pt-5'>
                <p className='font-display text-xl font-semibold'>{i + 1}. {s.name}</p>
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
                <dt className='text-lg font-medium'>{f.q}</dt>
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
