import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, useDragControls } from 'motion/react'
import { AtSign, Bell, BellOff, CheckCheck, ReceiptText, ShieldCheck, TrendingUp, Wallet, type LucideIcon } from 'lucide-react'
import { ago, cx, ease } from './ui'
import { Avatar, haptic } from './Pro'
import { useNotifications, type Note, type NoteKind } from '../lib/notifications'

const ICONS: Record<NoteKind, LucideIcon> = { money: Wallet, request: ReceiptText, bill: ReceiptText, username: AtSign, security: ShieldCheck, rate: TrendingUp }
const TABS = [
  { id: 'all', label: 'All' },
  { id: 'money', label: 'Money' },
  { id: 'alerts', label: 'Reminders' },
  { id: 'security', label: 'Security' },
] as const
type Tab = (typeof TABS)[number]['id']
const inTab = (n: Note, t: Tab) => t === 'all' || (t === 'money' ? n.kind === 'money' || n.kind === 'request' : t === 'security' ? n.kind === 'security' : n.kind === 'bill' || n.kind === 'username' || n.kind === 'rate')

/** True below Tailwind's sm breakpoint, following resizes and rotation. */
function usePhone() {
  const q = '(max-width: 639.98px)'
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const f = () => setPhone(m.matches)
    m.addEventListener('change', f)
    return () => m.removeEventListener('change', f)
  }, [])
  return phone
}

/** The bell in the header: a dot for unread, and the inbox (a dropdown, or a bottom sheet on phones). */
export function NotificationBell() {
  const n = useNotifications()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('all')
  const nav = useNavigate()
  const { pathname } = useLocation()
  const phone = usePhone()
  const drag = useDragControls()
  // The header's backdrop blur makes it the containing block for `fixed` children, so on phones the
  // sheet would be pinned to the header, not the screen: render it on <body> instead.
  const layer = (x: ReactNode) => (phone ? createPortal(x, document.body) : x)
  useEffect(() => setOpen(false), [pathname])
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open])
  // The number counts only what came in since the list was last opened; older unread shows as a dot.
  const [seenAt, setSeenAt] = useState(() => Number(localStorage.getItem('klyro.bellSeen') ?? 0))
  useEffect(() => {
    if (!open) return
    const t = Date.now()
    localStorage.setItem('klyro.bellSeen', String(t))
    setSeenAt(t)
  }, [open])
  const fresh = n.items.filter((x) => n.isUnread(x) && x.at > seenAt).length
  const shown = n.items.filter((x) => inTab(x, tab))
  const go = (x: Note) => {
    n.markRead([x.id])
    setOpen(false)
    nav(x.to)
  }
  return (
    <div className="relative">
      <button
        onClick={() => (haptic(), setOpen(!open))}
        aria-label={n.unread ? `Notifications, ${n.unread} unread` : 'Notifications'}
        aria-expanded={open}
        className={cx('relative grid size-10 place-items-center rounded-full text-dim transition-colors hover:bg-raise hover:text-fg', open && 'bg-raise text-fg')}
      >
        <Bell className="size-[18px]" />
        {fresh > 0 ? (
          <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} className="absolute top-1.5 right-1.5 grid min-w-4 place-items-center rounded-full bg-bad px-1 text-xs leading-4 font-semibold text-white ring-2 ring-panel">
            {fresh > 9 ? '9+' : fresh}
          </motion.span>
        ) : (
          n.unread > 0 && <span aria-hidden className="absolute top-2 right-2 size-2 rounded-full bg-acid ring-2 ring-panel" />
        )}
      </button>
      {layer(
      <AnimatePresence>
        {open && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-40 bg-black/30 sm:bg-transparent" onClick={() => setOpen(false)} />
            <motion.div
              role="dialog"
              aria-label="Notifications"
              initial={phone ? { y: '100%' } : { opacity: 0, y: -8, scale: 0.97 }}
              animate={phone ? { y: 0 } : { opacity: 1, y: 0, scale: 1 }}
              exit={phone ? { y: '100%' } : { opacity: 0, y: -8, scale: 0.97 }}
              transition={{ duration: 0.25, ease }}
              drag={phone ? 'y' : false}
              dragListener={false}
              dragControls={drag}
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0, bottom: 0.6 }}
              onDragEnd={(_, i) => i.offset.y > 100 && setOpen(false)}
              style={{ transformOrigin: 'top right' }}
              className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-[26px] glass glass-thick fixed! text-fg sm:absolute! sm:inset-x-auto sm:top-12 sm:right-0 sm:bottom-auto sm:max-h-[min(640px,80dvh)] sm:w-[400px] sm:rounded-[22px]"
            >
              {/* Only the handle and title drag the sheet down, so the list underneath scrolls normally. */}
              <div aria-hidden onPointerDown={(e) => drag.start(e)} className="flex shrink-0 touch-none justify-center pt-2.5 pb-1 sm:hidden">
                <span className="h-1.5 w-10 rounded-full bg-line-strong" />
              </div>
              <div onPointerDown={(e) => phone && drag.start(e)} className="flex shrink-0 touch-none items-center justify-between px-5 pt-3 pb-3 sm:touch-auto sm:pt-4">
                <p className="font-display text-lg font-semibold">Notifications</p>
                {n.unread > 0 && (
                  <button onClick={() => n.markRead(n.items.map((x) => x.id))} className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs text-dim hover:bg-raise hover:text-fg">
                    <CheckCheck className="size-3.5" /> Mark all read
                  </button>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap gap-1 border-b border-line px-4">
                {TABS.map((t) => (
                  <button key={t.id} onClick={() => setTab(t.id)} className={cx('relative shrink-0 px-2.5 pb-2.5 text-sm font-medium whitespace-nowrap transition-colors', tab === t.id ? 'text-fg' : 'text-dim hover:text-fg')}>
                    {t.label}
                    {tab === t.id && <motion.span layoutId="bell-tab" className="absolute inset-x-1.5 -bottom-px h-[3px] rounded-full bg-acid" />}
                  </button>
                ))}
              </div>
              <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
                {!n.loaded && !shown.length ? (
                  [0, 1, 2].map((i) => (
                    <li key={i} className="flex items-center gap-3 px-5 py-3">
                      <span className="size-10 animate-pulse rounded-full bg-raise" />
                      <span className="flex-1 space-y-2">
                        <span className="block h-3 w-2/3 animate-pulse rounded bg-raise" />
                        <span className="block h-2.5 w-1/3 animate-pulse rounded bg-raise" />
                      </span>
                    </li>
                  ))
                ) : !shown.length ? (
                  <li className="flex flex-col items-center px-6 py-12 text-center">
                    <span className="grid size-12 place-items-center rounded-2xl bg-raise text-dim">
                      <BellOff className="size-5" />
                    </span>
                    <p className="mt-3 font-medium">You're all caught up</p>
                    <p className="mt-1 text-sm text-dim">Payments, reminders and security changes show up here.</p>
                  </li>
                ) : (
                  shown.map((x) => {
                    const Icon = ICONS[x.kind]
                    const unread = n.isUnread(x)
                    return (
                      <li key={x.id}>
                        <button onClick={() => go(x)} className="flex w-full items-start gap-3 px-5 py-3 text-left transition-colors hover:bg-raise">
                          {x.seed ? (
                            <Avatar seed={x.seed} name={x.title} size={40} />
                          ) : (
                            <span className={cx('grid size-10 shrink-0 place-items-center rounded-full', x.kind === 'security' ? 'bg-warn/15 text-warn' : 'bg-acid/20 text-acid-ink')}>
                              <Icon className="size-[18px]" />
                            </span>
                          )}
                          <span className="min-w-0 flex-1">
                            <span className={cx('block text-sm', unread ? 'font-semibold' : 'font-medium')}>{x.title}</span>
                            {x.body && <span className="block truncate text-xs text-dim">{x.body}</span>}
                            <span className="mt-0.5 block text-xs text-faint">{ago(x.at)}</span>
                          </span>
                          {unread && <span aria-label="Unread" className="mt-1.5 size-2 shrink-0 rounded-full bg-acid-ink" />}
                        </button>
                      </li>
                    )
                  })
                )}
              </ul>
            </motion.div>
          </>
        )}
      </AnimatePresence>,
      )}
    </div>
  )
}
