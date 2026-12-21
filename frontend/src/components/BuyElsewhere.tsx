/**
 * The way in when the NIN check or the naira partner isn't working: buy USDC or XLM on an exchange you
 * already use, then withdraw it on the Stellar network to this wallet's deposit address and memo.
 * Klyro links to no exchange and earns nothing from this.
 */
import { useState } from 'react'
import { ArrowLeftRight, ChevronDown } from 'lucide-react'
import { Panel, cx } from './ui'
import { TokenLogo } from './TokenLogo'
import { StellarDeposit } from '../pages/app/ReceiveStellar'

const STEPS = [
  'On an exchange you already use, buy USDC (or XLM) with naira, for example through its P2P market.',
  'Choose Withdraw, pick USDC or XLM, and set the network to Stellar (sometimes called XLM).',
  'Paste the address and the memo below. Both are needed: without the memo the money can’t be matched to you.',
  'Send a small amount first. It shows in Klyro within a minute or two of the exchange sending it.',
]

/** Compact link that opens the full guide; pass `open` to show it expanded (after a failed check). */
export function BuyElsewhere({ open: start = false, reason }: { open?: boolean; reason?: string }) {
  const [open, setOpen] = useState(start)
  return (
    <Panel label="Buy on an exchange instead" aside={<ArrowLeftRight className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5 text-sm">
        <p className="text-dim">
          {reason ?? 'Can’t verify your NIN right now?'} You can still fund your wallet: buy dollars on an exchange and send them here on Stellar. No NIN check with Klyro.
        </p>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1.5 font-medium">
          {open ? 'Hide the steps' : 'Show me how'} <ChevronDown className={cx('size-4 transition-transform', open && 'rotate-180')} />
        </button>
        {open && (
          <>
            <ol className="space-y-2.5">
              {STEPS.map((s, i) => (
                <li key={s} className="flex gap-3">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-raise text-xs font-semibold">{i + 1}</span>
                  <span>{s}</span>
                </li>
              ))}
            </ol>
            <p className="flex items-center gap-2 text-xs text-dim">
              <TokenLogo symbol="USDC" className="size-4" /> <TokenLogo symbol="XLM" className="size-4" /> USDC and XLM on Stellar arrive as sent. Exchanges charge their own fees and set their own rates; Klyro takes nothing.
            </p>
            <StellarDeposit />
          </>
        )}
      </div>
    </Panel>
  )
}
