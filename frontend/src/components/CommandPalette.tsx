import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { CornerDownLeft, Search, Send } from 'lucide-react'
import { cx, ease, useTheme } from './ui'
import { lock, setState } from '../lib/store'
import { parseQuickPay, payLink } from '../lib/payees'
import { SHORTCUTS, keyFor } from '../lib/shortcuts'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** A key cap, for shortcut hints. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cx('inline-block min-w-[1.5rem] rounded-md border border-line border-b-2 bg-raise px-1.5 py-0.5 text-center font-mono text-[11px] leading-none text-dim', className)}>{children}</kbd>
}

export interface Command {
  id: string
  label: string
  group: string
  icon: typeof Search
  to?: string
  run?: () => void
  keywords?: string
  /** Shortcut shown as a hint on the right. Defaults to the page's single-key shortcut. */
  keys?: string
}

/** Ctrl/⌘ + K palette: jump to any page or run a quick action. */
export function CommandPalette({ open, onClose, pages, help = false }: { open: boolean; onClose: () => void; pages: Command[]; help?: boolean }) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const [showHelp, setShowHelp] = useState(help)
  const nav = useNavigate()
  const { toggle } = useTheme()
  const input = useRef<HTMLInputElement>(null)

  const actions: Command[] = useMemo(
    () => [
      ...pages,
      { id: 'a-theme', label: 'Switch light or dark', group: 'Actions', icon: Search, run: () => toggle(), keywords: 'theme dark light appearance' },
      { id: 'a-hide', label: 'Hide or show balances', group: 'Actions', icon: Search, keys: '.', run: () => setState((s) => ({ ...s, hideBalance: !s.hideBalance })), keywords: 'privacy eye balance' },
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
          group: 'Send',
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
      setShowHelp(help)
      setTimeout(() => input.current?.focus(), 30)
    }
  }, [open, help])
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
            className="glass glass-thick fixed! top-[12vh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-[22px]"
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
                  if (e.key === '?' && !q) (e.preventDefault(), setShowHelp((h) => !h))
                }}
                placeholder="Go to a page, or type “send 20 to Tolu”"
                className="h-14 w-full bg-transparent text-[15px] focus:outline-none"
                aria-label="Search pages and actions"
              />
              <Kbd>Esc</Kbd>
            </label>
            {showHelp && !q ? (
              <div className="p-4">
                <p className="px-1 pb-2 text-xs font-medium text-faint">Keyboard shortcuts</p>
                <ul className="grid gap-1 sm:grid-cols-2">
                  {SHORTCUTS.map((s) => (
                    <li key={s.key} className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm">
                      <span className="text-dim">{s.label}</span>
                      <Kbd>{s.key}</Kbd>
                    </li>
                  ))}
                  <li className="flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm">
                    <span className="text-dim">Open this palette</span>
                    <span className="flex gap-1">
                      <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>
                      <Kbd>K</Kbd>
                    </span>
                  </li>
                </ul>
              </div>
            ) : (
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
                      {(c.keys ?? (c.to && keyFor(c.to))) && <Kbd className="relative hidden sm:inline-block">{c.keys ?? keyFor(c.to!)}</Kbd>}
                      {n === i && <CornerDownLeft className="relative size-4 text-faint" />}
                    </button>
                  </li>
                )
              })}
            </ul>
            )}
            <p className="hidden items-center justify-between gap-3 border-t border-line px-5 py-2.5 text-xs text-faint sm:flex">
              <span className="flex items-center gap-1.5">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> to move · <Kbd>Enter</Kbd> to open
              </span>
              <span className="flex items-center gap-1.5">
                <Kbd>?</Kbd> shortcuts
              </span>
            </p>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}
