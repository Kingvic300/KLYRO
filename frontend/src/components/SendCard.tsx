/** The two choices every Send form shares, on every network: the coin it comes from, above the amount, and what they receive, below it. */
import { useState, type ReactNode } from 'react'
import { Approx } from './Money'
import { Select } from './Select'
import { TokenLogo } from './TokenLogo'
import { cx } from './ui'

export interface FromCoin {
  key: string
  symbol: string
  network: string
  balance?: number | string | null
  /** Instead of the coin's name and its balance. */
  title?: string
  detail?: ReactNode
}

export function FromChips({ coins, value, onChange }: { coins: FromCoin[]; value: string; onChange?: (key: string) => void }) {
  return (
    <div>
      <p className="mb-2 text-sm text-dim">From</p>
      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {coins.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={c.key === value}
            onClick={() => onChange?.(c.key)}
            className={cx('flex shrink-0 items-center gap-2 rounded-2xl border py-1.5 pr-3 pl-1.5 text-left transition-colors', c.key === value ? 'border-fg bg-raise' : 'border-line hover:border-line-strong')}
          >
            <TokenLogo symbol={c.symbol} network={c.network} className="size-8" />
            <span>
              <span className="block text-sm leading-tight font-medium">{c.title ?? c.symbol}</span>
              <span className="block text-xs leading-tight text-dim tabular-nums">
                {c.detail ?? (
                  <>
                    {c.network}, {c.balance == null ? '…' : +Number(c.balance).toFixed(c.symbol === 'USDC' ? 2 : 4)} <Approx amount={c.balance ?? 0} symbol={c.symbol} />
                  </>
                )}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * The coin that pays, as one line. Klyro picks it (`auto`); Change opens the rest. `onChange` with null gives the choice back to Klyro.
 */
export function PayingFrom({ coins, value, auto, note, onChange }: { coins: FromCoin[]; value: string; auto: boolean; note?: ReactNode; onChange: (key: string | null) => void }) {
  const [open, setOpen] = useState(false)
  const c = coins.find((x) => x.key === value)
  if (open || !c)
    return (
      <div className="space-y-2">
        <FromChips coins={coins} value={value} onChange={(k) => (onChange(k), setOpen(false))} />
        {open && (
          <button type="button" onClick={() => (onChange(null), setOpen(false))} className="text-sm font-medium text-fg underline underline-offset-4">
            Let Klyro choose
          </button>
        )}
      </div>
    )
  return (
    <div>
      <p className="mb-2 text-sm text-dim">From</p>
      <div className="flex items-center gap-3 rounded-2xl border border-line py-2 pr-3 pl-2">
        <TokenLogo symbol={c.symbol} network={c.network} className="size-9" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">
            {c.symbol} on {c.network}
          </span>
          <span aria-live="polite" className="block text-xs text-dim">
            {auto ? (note ?? 'Klyro picks where it comes from') : 'You picked this'}
          </span>
        </span>
        {(coins.length > 1 || !auto) && (
          <button type="button" aria-label="Change what pays" onClick={() => setOpen(true)} className="shrink-0 rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:border-line-strong">
            Change
          </button>
        )}
      </div>
    </div>
  )
}

/** Dollars are enough in all, but no one network holds the amount. */
export const SendInParts = ({ total, most, onUse }: { total: number; most: number; onUse: () => void }) => (
  <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-warn">
    You have ${total.toFixed(2)} in all, but on different networks. The most one payment can send is ${(Math.floor(most * 100) / 100).toFixed(2)}.
    <button type="button" onClick={onUse} className="rounded-full border border-current px-2.5 py-1 font-medium">
      Use ${(Math.floor(most * 100) / 100).toFixed(2)}
    </button>
  </p>
)

export const TheyReceive = ({ options, value, onChange }: { options: readonly string[]; value: string; onChange?: (symbol: string) => void }) => (
  <Select label="They receive" value={value} onChange={(s) => onChange?.(s)} options={options.map((s) => ({ value: s, label: s }))} />
)
