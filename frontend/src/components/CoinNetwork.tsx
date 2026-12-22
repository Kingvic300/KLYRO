/** Picking a coin, then the network it is sent on: two buttons that open lists. Used by Receive and by the public payment page. */
import { useCallback, useState, type ReactNode } from 'react'
import { AnimatePresence } from 'motion/react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { Modal } from './Modal'
import { NetworkLogo, TokenLogo } from './TokenLogo'
import { cx } from './ui'

export interface CoinRoute {
  id: string
  symbol: string
  network: string
  /** Lands as sent; otherwise it is converted to USDC on the way in. */
  direct: boolean
}

export function CoinNetwork({ routes, coin, chosen, onChange, directNote }: { routes: CoinRoute[]; coin: string; chosen?: CoinRoute; onChange: (coin: string, id: string) => void; directNote: string }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<'coin' | 'network' | null>(null)
  const close = useCallback(() => (setOpen(null), setQuery('')), [])
  // Coins in a steady order: dollars first, then by how many networks carry them.
  const count = (sym: string) => routes.filter((r) => r.symbol === sym).length
  const coins = [...new Set(routes.map((r) => r.symbol))].sort((x, y) => (x === 'USDC' ? -1 : y === 'USDC' ? 1 : count(y) - count(x) || x.localeCompare(y)))
  const onCoin = routes.filter((r) => r.symbol === coin)
  const has = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  const shownCoins = coins.filter(has)
  const nets = onCoin.filter((r) => has(r.network))
  const sections = [
    { title: 'Arrives as you sent it', rows: nets.filter((r) => r.direct) },
    { title: 'Turned into USDC on the way in', rows: nets.filter((r) => !r.direct) },
  ].filter((x) => x.rows.length)
  return (
    <>
      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        <PickButton label="Coin" value={coin} logo={<TokenLogo symbol={coin} className="size-9" />} onClick={() => setOpen('coin')} />
        <PickButton label="Network" value={chosen?.network ?? 'Pick one'} logo={chosen && <NetworkLogo network={chosen.network} className="size-9" />} onClick={() => setOpen('network')} />
      </div>
      <AnimatePresence>
        {open && (
          <Modal title={open === 'coin' ? 'Which coin is being sent?' : `Which network is the ${coin} on?`} sub={open === 'network' ? 'It must match what the sender picks, or the money can be lost.' : undefined} onClose={close}>
            {(open === 'coin' ? coins : onCoin).length > 8 && (
              <label className="mx-6 mt-2 flex h-11 items-center gap-2 rounded-2xl border border-line-strong px-4 focus-within:border-acid-ink">
                <Search className="size-4 shrink-0 text-dim" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label={open === 'coin' ? 'Find a coin' : 'Find a network'} className="w-full min-w-0 bg-transparent text-sm focus:outline-none" />
              </label>
            )}
            <div className="space-y-4 px-3 pt-3 pb-4">
              {open === 'coin'
                ? shownCoins.length > 0 && (
                    <div>
                      {shownCoins.map((c) => {
                        const on = routes.filter((r) => r.symbol === c)
                        return <PickRow key={c} on={c === coin} logo={<TokenLogo symbol={c} className="size-10" />} title={c} sub={on.length === 1 ? `On ${on[0]!.network}` : `On ${on.length} networks`} onClick={() => (onChange(c, on[0]!.id), close())} />
                      })}
                    </div>
                  )
                : sections.map((x) => (
                    <div key={x.title}>
                      <p className="px-3 pb-1 text-xs font-medium text-dim">{x.title}</p>
                      {x.rows.map((r) => (
                        <PickRow key={r.id} on={chosen?.id === r.id} logo={<NetworkLogo network={r.network} className="size-10" />} title={r.network} sub={r.direct ? directNote : 'A one-time address'} onClick={() => (onChange(coin, r.id), close())} />
                      ))}
                    </div>
                  ))}
              {!(open === 'coin' ? shownCoins : nets).length && <p className="px-3 py-4 text-sm text-dim">Nothing matches "{query}".</p>}
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </>
  )
}

/** What is chosen now, and the way to change it. */
function PickButton({ label, value, logo, onClick }: { label: string; value: string; logo: ReactNode; onClick: () => void }) {
  return (
    <button type="button" aria-haspopup="dialog" onClick={onClick} className="flex min-w-0 items-center gap-2.5 rounded-2xl border border-line bg-panel p-2.5 text-left transition-colors hover:border-line-strong sm:gap-3 sm:p-3">
      {logo}
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block text-xs text-dim">{label}</span>
        <span className="block truncate font-semibold">{value}</span>
      </span>
      <ChevronDown className="size-4 shrink-0 text-dim" />
    </button>
  )
}

function PickRow({ on, logo, title, sub, onClick }: { on: boolean; logo: ReactNode; title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cx('flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors', on ? 'bg-raise' : 'hover:bg-raise/60')}>
      {logo}
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate font-medium">{title}</span>
        <span className="block truncate text-sm text-dim">{sub}</span>
      </span>
      {on && <Check className="size-4 shrink-0 text-acid-ink" />}
    </button>
  )
}
