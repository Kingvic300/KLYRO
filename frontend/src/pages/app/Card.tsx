/** Dollar card: not live. Says what it will do and what to use until then. */
import { Link } from 'react-router-dom'
import { Clock } from 'lucide-react'
import { PageHead, Panel } from '../../components/ui'

export default function CardPage() {
  return (
    <>
      <PageHead title="Dollar card" />
      <Panel label="Dollar card">
        <div className="flex flex-col items-start gap-4 p-6">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-raise px-3 py-1 text-xs font-medium text-dim">
            <Clock className="size-3.5" /> Coming soon
          </span>
          <p className="max-w-lg font-display text-2xl font-semibold tracking-tight text-balance">Pay online and in shops with your digital dollars.</p>
          <p className="max-w-lg text-sm leading-relaxed text-dim">We need a card partner before this can open, so there is no date yet. You can't order one, and Klyro will never ask you to pay for early access.</p>
          <p className="text-sm text-dim">Until then, you can spend your dollars in naira:</p>
          <div className="flex flex-wrap gap-2">
            <Link to="/app/cash-out" className="inline-flex h-11 items-center rounded-full bg-fg px-5 text-sm font-medium text-ink">
              Cash out to a bank
            </Link>
            <Link to="/app/bills" className="inline-flex h-11 items-center rounded-full border border-line px-5 text-sm hover:border-line-strong">
              Pay a bill
            </Link>
          </div>
        </div>
      </Panel>
    </>
  )
}
