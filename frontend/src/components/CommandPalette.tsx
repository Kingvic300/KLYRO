import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { CornerDownLeft, Search, Send } from 'lucide-react'
import { cx, ease, useTheme } from './ui'
import { lock, setState } from '../lib/store'
import { parseQuickPay, payLink } from '../lib/payees'

export interface Command {
  id: string
  label: string
  group: string
  icon: typeof Search
  to?: string
  run?: () => void
  keywords?: string
}

/** Ctrl/⌘ + K palette: jump to any page or run a quick action. */
export function CommandPalette({ open, onClose, pages }: { open: boolean; onClose: () => void; pages: Command[] }) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const nav = useNavigate()
  const { toggle } = useTheme()
  const input = useRef<HTMLInputElement>(null)

  const actions: Command[] = useMemo(
    () => [
      ...pages,
      { id: 'a-theme', label: 'Switch light or dark', group: 'Actions', icon: Search, run: () => toggle(), keywords: 'theme dark light appearance' },
      { id: 'a-hide', label: 'Hide or show balances', group: 'Actions', icon: Search, run: () => setState((s) => ({ ...s, hideBalance: !s.hideBalance })), keywords: 'privacy eye balance' },
      { id: 'a-lock', label: 'Lock wallet', group: 'Actions', icon: Search, run: lock, keywords: 'lock sign out' },
    ],
    [pages, toggle],
  )
  // "send 20 to tolu" or "pay ₦5000 to Mum" becomes one action that opens Pay with everything filled in.
  const quick = parseQuickPay(q)
  const quickCmd: Command[] = quick
    ? [
        {
          id: 'quick-pay',
          group: 'Pay',
          icon: Send,
          label: `Pay ${quick.unit === 'NGN' ? `₦${Number(quick.amount).toLocaleString('en-NG')}` : `${quick.amount} ${quick.unit}`} to ${quick.name ?? quick.who}${quick.to ? '' : ' (not a saved contact)'}`,
          to: payLink({ to: quick.to ?? quick.who, amount: quick.amount, unit: quick.unit }),
        },
      ]
    : []
  const list = [...quickCmd, ...actions.filter((c) => (c.label + ' ' + (c.keywords ?? '') + ' ' + c.group).toLowerCase().includes(q.toLowerCase().trim()))]

  useEffect(() => {
    if (open) {
      setQ('')
      setI(0)
      setTimeout(() => input.current?.focus(), 30)
    }
  }, [open])
  useEffect(() => setI(0), [q])

  function go(c: Command | undefined) {
    if (!c) return
    onClose()
    if (c.to) nav(c.to)
    else c.run?.()
  }

  let last = ''
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 z-50 bg-ink/60 backdrop-blur-sm" />
          <motion.div
            role="dialog"
            aria-modal
            aria-label="Command palette"
            initial={{ opacity: 0, y: -12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.97 }}
            transition={{ duration: 0.2, ease }}
            className="card fixed top-[12vh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-[22px]"
          >
            <label className="flex items-center gap-3 border-b border-line px-5">
              <Search className="size-5 text-faint" />
              <input
                ref={input}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') (e.preventDefault(), setI((n) => Math.min(n + 1, list.length - 1)))
                  if (e.key === 'ArrowUp') (e.preventDefault(), setI((n) => Math.max(n - 1, 0)))
                  if (e.key === 'Enter') go(list[i])
                  if (e.key === 'Escape') onClose()
                }}
                placeholder="Go to a page, or type “send 20 to Tolu”"
                className="h-14 w-full bg-transparent text-[15px] focus:outline-none"
                aria-label="Search pages and actions"
              />
              <kbd className="rounded-md border border-line px-1.5 py-0.5 font-mono text-[11px] text-faint">Esc</kbd>
            </label>
            <ul className="max-h-[50vh] overflow-y-auto p-2">
              {list.length === 0 && <li className="px-3 py-6 text-center text-sm text-dim">Nothing matches “{q}”.</li>}
              {list.map((c, n) => {
                const head = c.group !== last
                last = c.group
                return (
                  <li key={c.id}>
                    {head && <p className="px-3 pt-3 pb-1 text-xs font-medium text-faint">{c.group}</p>}
                    <button
                      onMouseEnter={() => setI(n)}
                      onClick={() => go(c)}
                      className={cx('relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px]', n === i ? 'text-fg' : 'text-dim')}
                    >
                      {n === i && <motion.span layoutId="cmd-active" className="absolute inset-0 rounded-xl bg-raise" transition={{ type: 'spring', stiffness: 600, damping: 40 }} />}
                      <c.icon className="relative size-4" strokeWidth={1.8} />
                      <span className="relative flex-1">{c.label}</span>
                      {n === i && <CornerDownLeft className="relative size-4 text-faint" />}
                    </button>
                  </li>
                )
              })}
            </ul>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}
