/** Public page about security: what the account checks, the protections people can set, and which networks each one covers. */
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { Footer, TapToApprove, SiteNav } from './Landing'
import { NetworkLogo } from '../components/TokenLogo'
import { PageHero } from '../components/PageHero'
import { RuleScene, type Rule } from '../components/RuleScene'
import { Stroke } from '../components/Stroke'

const TOOLS: { rule: Rule; name: string; body: string }[] = [
  { rule: 'limits', name: 'Limits', body: 'Set the most one payment, and one day, can take. The account contract refuses anything over it.' },
  { rule: 'approved', name: 'Approved recipients', body: 'Turn this on and money can only go to addresses you have approved.' },
  { rule: 'lock', name: 'Emergency lock', body: 'Stop every payment out at once, from any device you use to sign in. A guardian can lock it for you too.' },
  { rule: 'lookalike', name: 'Look-alike addresses', body: 'Klyro blocks a payment to an address that starts and ends like one you have paid but differs in the middle.' },
  { rule: 'alerts', name: 'Alerts', body: 'You get an email the moment someone starts to recover your account, with time to cancel.' },
]
const NETWORKS = [
  { names: ['Stellar'], limits: 'Yes, set by you and enforced by the contract', back: 'Guardians you choose, after a wait you can cancel' },
  { names: ['Sui'], limits: 'No', back: 'Guardians, only if enough of them are Klyro wallets' },
  { names: ['Base', 'Monad', 'Injective'], limits: 'No', back: 'A recovery code, whole or in two halves with Klyro, once you have covered that network with it' },
  { names: ['Bitcoin', 'Gno.land'], limits: 'No', back: 'A recovery code, whole or in two halves with Klyro, made on the phone that holds the wallet' },
]
const logoOf = (n: string) => (n === 'Gno.land' ? 'gno' : n)

export default function SecurityInfo() {
  return (
    <div className='relative overflow-x-clip'>
      <SiteNav />
      <main data-no-motion>
        <PageHero art='lock' title='Only you can move it.' over>
          <p>Your fingerprint or face signs each payment, and your account on Stellar checks it before money moves. Klyro’s servers can refuse a payment. They cannot make one or change one.</p>
        </PageHero>

        <section className='theme-dark grid grid-cols-[minmax(0,1fr)] gap-10 bg-on-acid px-5 py-16 text-fg sm:px-8 sm:py-32 xl:grid-cols-[0.8fr_1.2fr] xl:items-center 2xl:px-16'>
          <div>
            <h2 className='font-display text-3xl font-bold tracking-[-0.03em] text-balance sm:text-5xl'>Five checks before money moves</h2>
            <p className='mt-4 max-w-md text-lg leading-relaxed text-dim'>Tap to see what your account on Stellar checks. This is a demo: nothing is sent.</p>
          </div>
          <div className='card p-6 sm:p-10'>
            <TapToApprove />
          </div>
        </section>

        <section className='grid gap-10 border-t border-line px-5 py-16 sm:px-8 sm:py-24 lg:grid-cols-[0.8fr_1.2fr] 2xl:px-16'>
          <div>
            <h2 className='font-display text-3xl font-bold tracking-[-0.03em] sm:text-5xl'>What you can set</h2>
            <p className='mt-4 max-w-md text-lg leading-relaxed text-dim'>These protect your account on Stellar. Find them in the wallet, under Security.</p>
          </div>
          <dl className='border-t border-line'>
            {TOOLS.map((t) => (
              <div key={t.name} data-rule className='grid gap-3 border-b border-line py-6 sm:grid-cols-[19rem_1fr] sm:items-center sm:gap-6 lg:grid-cols-1 lg:gap-3 xl:grid-cols-[19rem_1fr] xl:gap-6'>
                <dt className='flex items-center gap-5 font-display text-xl font-semibold tracking-tight'><RuleScene rule={t.rule} /> <Stroke>{t.name}</Stroke></dt>
                <dd className='text-lg leading-relaxed text-dim'>{t.body}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className='border-t border-line px-5 py-16 sm:px-8 sm:py-24 2xl:px-16'>
          <h2 className='font-display text-3xl font-bold tracking-[-0.03em] sm:text-5xl'>If you lose your phone</h2>
          <p className='mt-4 max-w-3xl text-lg leading-relaxed text-dim'>
            What gets you back in depends on the network, and you have to set it up before you lose the phone. Anyone who has your recovery code can take the money it opens, at once, so keep it private.
          </p>
          <ul className='mt-10 border-t border-line'>
            {NETWORKS.map((n) => (
              <li key={n.names[0]} className='grid gap-3 border-b border-line py-5 lg:grid-cols-[1fr_1fr_1.4fr] lg:items-center lg:gap-8'>
                <span className='flex flex-wrap gap-x-5 gap-y-2 text-lg font-medium'>
                  {n.names.map((x) => (
                    <span key={x} className='flex items-center gap-2.5'>
                      <NetworkLogo network={logoOf(x)} className='size-7' /> {x}
                    </span>
                  ))}
                </span>
                <span><span className='block text-sm text-dim'>Spending limits and lock</span>{n.limits}</span>
                <span><span className='block text-sm text-dim'>Getting back in</span>{n.back}</span>
              </li>
            ))}
          </ul>
          <div className='mt-8 flex flex-wrap gap-x-8 gap-y-4 text-lg font-semibold'>
            <Link to='/app/security/recovery' className='inline-flex items-center gap-2 underline decoration-line-strong decoration-2 underline-offset-[6px] hover:decoration-fg'>Set up recovery <ArrowRight className='size-5' /></Link>
            <Link to='/recover-wallet' className='inline-flex items-center gap-2 underline decoration-line-strong decoration-2 underline-offset-[6px] hover:decoration-fg'>I lost my device <ArrowRight className='size-5' /></Link>
          </div>
        </section>

        <section className='border-t border-line px-5 py-16 sm:px-8 sm:py-24 2xl:px-16'>
          <h2 className='font-display text-3xl font-bold tracking-[-0.03em] sm:text-5xl'>What can still go wrong</h2>
          <p className='mt-4 max-w-3xl text-lg leading-relaxed text-dim'>
            Klyro has not been audited, so a mistake in the contracts could cost you money. Keep amounts small. Klyro staff never ask for your PIN, a code from an email, or your recovery code.
          </p>
          <a href='/proof' className='mt-6 inline-flex items-center gap-2 text-lg font-semibold underline decoration-line-strong decoration-2 underline-offset-[6px] hover:decoration-fg'>See what you can check yourself <ArrowRight className='size-5' /></a>
        </section>
      </main>
      <Footer />
    </div>
  )
}
