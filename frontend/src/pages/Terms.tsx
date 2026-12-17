/** Terms page. */
import { Footer, SiteNav } from './Landing'

const UPDATED = '2026-12-11'

/** Who does what behind Klyro's screens: the app stays plain, the providers are named here. */
const PROVIDERS: { what: string; who: string; detail: string }[] = [
  { what: 'Buying with naira, cash-out to a bank, bills', who: 'Linq (Linq for Business)', detail: 'Receives your bank transfer, converts naira to USDC, pays naira out to banks and checks your NIN. Linq sets its own exchange rate and charges its own fee, both included in the amount shown before you pay.' },
  { what: 'Sending to other chains, and tokens bought on other chains', who: 'NEAR Intents (1Click)', detail: 'A cross-chain swap network. It receives USDC or XLM from Klyro on Stellar and delivers the token you chose on the other chain. If it cannot deliver, it refunds to your Klyro account on Stellar.' },
  { what: 'Native USDC to other chains', who: 'Circle (CCTP)', detail: 'Burns USDC on Stellar and mints the same amount of native USDC on the chain you send to.' },
  { what: 'Swaps on Stellar', who: 'Soroswap', detail: 'The pools that trade XLM and USDC on Stellar when you swap or top up.' },
  { what: 'Swaps on Starknet', who: 'AVNU', detail: 'Finds the price for STRK and ETH swaps on Starknet.' },
  { what: 'Prices', who: 'CoinGecko', detail: 'Market prices used to show your balance in naira and dollars. They are estimates; the price you get is the one shown when you confirm.' },
  { what: 'Networks', who: 'Stellar, Sui, Starknet and other blockchains', detail: 'Your money is held in accounts on these public networks, controlled by your passkey. Klyro fronts the network fee and takes it back from the payment, or the app pays it, so you need no gas token.' },
]

const SECTIONS: { title: string; body: string[] }[] = [
  {
    title: 'What Klyro is',
    body: [
      'Klyro is a wallet: your money sits in accounts on public blockchains that only your passkey can move. Klyro does not hold your money and cannot move it without your passkey.',
      'Some services inside Klyro, such as buying with naira, cashing out to a bank and sending to other chains, are carried out by the providers listed below. Klyro keeps the screens simple and does not name them there; this page does.',
    ],
  },
  {
    title: 'Fees',
    body: [
      'Every fee Klyro charges is shown before you confirm. A provider may also charge its own fee or use its own rate; those are included in what you see before you pay, not added afterwards.',
      'Klyro may change its fees. A change applies to new payments only, never to one you have already confirmed.',
    ],
  },
  {
    title: 'Identity checks',
    body: ['Nigerian rules require an identity check before naira payments. Your NIN is sent to the naira provider to be checked against your name. Klyro does not store your NIN or date of birth.'],
  },
  {
    title: 'Risks',
    body: [
      'Payments on a blockchain cannot be reversed. Check the address and network before you send.',
      'If you lose your passkey and have not set up recovery, Klyro cannot restore access. On chains without Klyro recovery (such as Sui today), money there is tied to the passkey that created the account.',
      'Token prices change. What arrives from a swap or a cross-chain purchase can differ from the estimate, within the minimum shown before you confirm.',
    ],
  },
]

export default function Terms() {
  return (
    <div className="relative">
      <SiteNav />
      <main className="mx-auto w-full max-w-3xl px-5 pt-10 pb-24 sm:px-8">
        <h1 className="font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl">Terms and conditions</h1>
        <p className="mt-4 text-sm text-dim">Last updated {new Date(`${UPDATED}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</p>
        {SECTIONS.slice(0, 1).map((s) => (
          <Section key={s.title} {...s} />
        ))}
        <section id="providers" className="mt-10 border-t border-line pt-8">
          <h2 className="font-display text-xl font-semibold">Service providers</h2>
          <ul className="mt-4 divide-y divide-line rounded-2xl border border-line bg-panel">
            {PROVIDERS.map((p) => (
              <li key={p.who} className="p-4 sm:p-5">
                <p className="text-xs text-dim">{p.what}</p>
                <p className="mt-1 font-medium">{p.who}</p>
                <p className="mt-1.5 text-sm leading-relaxed text-dim">{p.detail}</p>
              </li>
            ))}
          </ul>
        </section>
        {SECTIONS.slice(1).map((s) => (
          <Section key={s.title} {...s} />
        ))}
      </main>
      <Footer />
    </div>
  )
}

function Section({ title, body }: { title: string; body: string[] }) {
  return (
    <section className="mt-10 border-t border-line pt-8">
      <h2 className="font-display text-xl font-semibold">{title}</h2>
      {body.map((p) => (
        <p key={p} className="mt-3 leading-relaxed text-dim">
          {p}
        </p>
      ))}
    </section>
  )
}
