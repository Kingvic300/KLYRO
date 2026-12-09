/**
 * Which asset to use: a pill that opens a small menu of the assets, with what you hold of each.
 * Replaces the pill that silently swapped USDC and XLM on tap.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronDown } from 'lucide-react'
import { cx } from './ui'
import { useStellarState } from './StellarGate'

export type PickAsset = 'USDC' | 'XLM'
const NAMES: Record<string, string> = { USDC: 'USD Coin', XLM: 'Stellar Lumens', STRK: 'Starknet', ETH: 'Ether' }

/**
 * `assets` and `balances` override the defaults (USDC and XLM, with the Stellar balances): paying a
 * 0x… address offers what the wallet holds there instead.
 */
export function AssetPicker<T extends string = PickAsset>({ value, onChange, disabled, className, assets, balances: given }: { value: T; onChange: (a: T) => void; disabled?: boolean; className?: string; assets?: readonly T[]; balances?: Record<string, string | undefined> }) {
  const ASSETS = (assets ?? (['USDC', 'XLM'] as unknown as readonly T[])).map((id) => ({ id, name: NAMES[id] ?? id }))
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ top: number; left: number; up: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLUListElement>(null)
  const stellarBalances = useStellarState().state?.balances as Record<string, string | undefined> | undefined
  const balances = given ?? stellarBalances

  // Fixed to the viewport, so a panel's overflow never clips it; opens upward near the bottom.
  useLayoutEffect(() => {
    if (!open || !button.current) return
    const r = button.current.getBoundingClientRect()
    const up = window.innerHeight - r.bottom < 160
    setAt({ top: up ? r.top - 8 : r.bottom + 8, left: Math.min(r.left, window.innerWidth - 232), up })
  }, [open])

  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !button.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node) && setOpen(false)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
      }
    }
    const shut = () => setOpen(false)
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    window.addEventListener('resize', shut)
    window.addEventListener('scroll', shut, true)
    menu.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key)
      window.removeEventListener('resize', shut)
      window.removeEventListener('scroll', shut, true)
    }
  }, [open, at])

  const pick = (a: T) => {
    setOpen(false)
    if (a !== value) onChange(a)
    button.current?.focus()
  }
  const move = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = menu.current?.querySelectorAll<HTMLElement>('[role="option"]')
    items?.[(i + (e.key === 'ArrowDown' ? 1 : -1) + ASSETS.length) % ASSETS.length]?.focus()
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Asset: ${value}. Change asset`}
        onClick={() => setOpen((o) => !o)}
        className={cx('inline-flex items-center gap-1 rounded-full border border-line font-mono text-sm hover:bg-raise disabled:opacity-60 disabled:hover:bg-transparent', className)}
      >
        {value}
        {!disabled && <ChevronDown className={cx('size-3.5 text-dim transition-transform', open && 'rotate-180')} />}
      </button>
      {createPortal(
        <AnimatePresence>
          {open && at && (
            <motion.ul
              ref={menu}
              role="listbox"
              aria-label="Choose an asset"
              initial={{ opacity: 0, y: at.up ? 4 : -4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: at.up ? 4 : -4, scale: 0.98 }}
              transition={{ duration: 0.12 }}
              style={{ position: 'fixed', top: at.top, left: Math.max(8, at.left), transform: at.up ? 'translateY(-100%)' : undefined }}
              className="z-[90] w-56 overflow-hidden rounded-2xl border border-line bg-panel p-1 shadow-[var(--k-shadow)]"
            >
              {ASSETS.map((a, i) => (
                <li
                  key={a.id}
                  role="option"
                  tabIndex={-1}
                  aria-selected={a.id === value}
                  onClick={() => pick(a.id)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ' ? (e.preventDefault(), pick(a.id)) : move(e, i))}
                  className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 outline-none hover:bg-raise focus:bg-raise"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono text-sm text-fg">{a.id}</span>
                    <span className="block text-xs text-dim">{balances?.[a.id] !== undefined ? `${trim(balances[a.id]!)} available` : a.name}</span>
                  </span>
                  {a.id === value && <Check className="size-4 text-fg" />}
                </li>
              ))}
            </motion.ul>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  )
}

const trim = (s: string) => {
  const n = Number(s)
  return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 4 }) : s
}
