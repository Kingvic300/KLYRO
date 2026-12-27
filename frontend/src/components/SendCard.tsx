/** The two choices every Send form shares, on every network: the coin it comes from, above the amount, and what they receive, below it. */
import type { ReactNode } from 'react'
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

export const TheyReceive = ({ options, value, onChange }: { options: readonly string[]; value: string; onChange?: (symbol: string) => void }) => (
  <Select label="They receive" value={value} onChange={(s) => onChange?.(s)} options={options.map((s) => ({ value: s, label: s }))} />
)
