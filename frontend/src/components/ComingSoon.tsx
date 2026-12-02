import { NavLink } from 'react-router-dom'
import { Clock } from 'lucide-react'
import { PageHead, Panel } from './ui'

/** Stand-in for Solana features while Klyro runs on Stellar mainnet only. */
export function ComingSoon({ title, note }: { title: string; note?: string }) {
  return (
    <>
      <PageHead title={title} />
      <Panel label={note ? title : 'Solana'}>
        <div className="flex flex-col items-start gap-3 p-6">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-raise px-3 py-1 text-xs font-medium text-dim">
            <Clock className="size-3.5" /> Coming soon
          </span>
          <p className="max-w-lg text-sm text-dim">{note ?? `${title} on Solana is coming soon. Your Klyro account runs on Stellar today: pay, request money, swap and check your portfolio from there.`}</p>
          <div className="flex flex-wrap gap-2">
            <NavLink to="/app/pay" className="inline-flex h-9 items-center rounded-full bg-fg px-4 text-sm font-medium text-ink">
              Pay on Stellar
            </NavLink>
            <NavLink to="/app/portfolio" className="inline-flex h-9 items-center rounded-full border border-line px-4 text-sm hover:border-line-strong">
              Portfolio
            </NavLink>
          </div>
        </div>
      </Panel>
    </>
  )
}

/** Small tag for navigation entries that are not live yet. */
export function SoonTag() {
  return <span className="ml-auto rounded-full bg-raise px-1.5 py-px text-[10px] font-medium text-faint">Soon</span>
}
