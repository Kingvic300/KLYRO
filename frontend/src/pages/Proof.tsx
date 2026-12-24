/** Public page of evidence: each claim Klyro makes, where to check it without trusting Klyro, and what that does not prove. */
import { ArrowUpRight } from 'lucide-react'
import { FACTORY, Footer, REPO, SiteNav } from './Landing'
import { CopyText } from '../components/ui'
import { PageHero } from '../components/PageHero'
import { Stroke } from '../components/Stroke'

const CHECKS = [
  { what: 'The contract is live on Stellar mainnet', how: 'Open the factory contract on a public explorer. It made every Klyro account on Stellar, and Klyro does not run the explorer.', not: 'that the contract has no mistakes.', link: 'Stellar Expert', href: `https://stellar.expert/explorer/public/contract/${FACTORY}` },
  { what: 'People use it with real money', how: 'See totals for wallets, payments and naira orders, with the ones that failed or were refunded.', not: 'that Klyro counted right. The totals come from its own records; the contract and account links beside them are on the public ledger.', link: 'Transparency', href: '/transparency' },
  { what: 'The code is public', how: 'Read the contracts, the server and this website, or run them yourself.', not: 'that the server runs exactly this code. The account contract is what limits the server.', link: 'GitHub', href: REPO },
  { what: 'Tests run on every change', how: 'Open the latest run to see which contract and payment tests passed.', not: 'that everything is tested.', link: 'Test results', href: `${REPO}/actions/workflows/tests.yml` },
  { what: 'We publish the problems we find', how: 'Read our own review of the contracts, with its open findings.', not: 'that nothing was missed. An AI wrote it, and it is not an outside audit.', link: 'Contract review', href: `${REPO}/blob/main/docs/CONTRACT_AUDIT.md` },
  { what: 'What changed, and when', how: 'Every change people can notice is listed by date, fixes included.', not: null, link: 'Changelog', href: '/changelog' },
]

export default function Proof() {
  return (
    <div className='relative overflow-x-clip'>
      <SiteNav />
      <main data-no-motion>
        <PageHero art='lens' address={FACTORY} title='Check it yourself'>
          <p>Klyro runs on Stellar mainnet with real money. It has not been audited yet, so keep amounts small. Here is what you can check, and what each check does not prove.</p>
          <div className='mt-8'>
            <p className='text-base'>Factory contract</p>
            <div className='mt-1 text-fg'><CopyText value={FACTORY} className='max-w-full' /></div>
          </div>
        </PageHero>
        <div className='px-5 pb-24 sm:px-8 2xl:px-16'>
        <ul className='border-t border-line'>
          {CHECKS.map((c) => (
            <li key={c.what} className='grid gap-4 border-b border-line py-8 lg:grid-cols-[1fr_1.4fr_auto] lg:gap-10'>
              <h2 className='font-display text-2xl font-semibold tracking-tight'><Stroke wrap>{c.what}</Stroke></h2>
              <div className='space-y-2 text-lg leading-relaxed'>
                <p>{c.how}</p>
                {c.not && <p className='text-dim'><span className='font-medium'>It does not prove</span> {c.not}</p>}
              </div>
              <a href={c.href} {...(c.href.startsWith('http') ? { target: '_blank', rel: 'noreferrer' } : {})} className='inline-flex min-h-11 items-center gap-1.5 self-start font-medium underline decoration-line-strong underline-offset-4 hover:decoration-fg lg:w-40 lg:justify-end'>
                {c.link} <ArrowUpRight className='size-4 shrink-0' />
              </a>
            </li>
          ))}
        </ul>
        </div>
      </main>
      <Footer />
    </div>
  )
}
