/** The phone menu: a full page with two big actions, four small ones, a list, and the market. Everything not in the tab bar is here. */
import { useEffect } from 'react'
import { motion, useDragControls } from 'motion/react'
import { ChevronRight, LineChart, QrCode, SlidersHorizontal, X } from 'lucide-react'
import { haptic } from '../../components/Pro'
import { cx } from '../../components/ui'
import { lock } from '../../lib/store'
import { allItems, automations, bills, buy, cashOut, klyroId, payday, receive, recipients, security, settings, swap, tabs, type NavItem } from './nav'

const heroes = [
  { item: receive, icon: QrCode, note: 'Get paid', look: 'bg-acid text-on-acid' },
  { item: cashOut, icon: cashOut.icon, note: 'Withdraw money', look: 'bg-fg text-ink' },
]
const quick = [buy, swap, bills, payday]
const list: NavItem[] = [klyroId, recipients, automations, security, { ...settings, icon: SlidersHorizontal }]
const market = '/app/market'
/** Whatever has no place above, so a page added to the menu can never go missing on phones. */
const placed = new Set([...tabs, ...heroes.map((h) => h.item), ...quick, ...list].map((n) => n.to).concat(market))
const rest = allItems.filter((n) => !placed.has(n.to))

const row = 'flex w-full items-center gap-4 px-5 text-left text-[17px] transition-colors'

export function MenuSheet({ here, onGo, onClose }: { here?: NavItem; onGo: (to: string) => void; onClose: () => void }) {
  const drag = useDragControls()
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [onClose])
  const press = (to: string) => ({ onClick: () => (haptic(), onGo(to)), 'aria-current': here?.to === to ? ('page' as const) : undefined })
  const on = (to: string) => here?.to === to
  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      initial={{ y: '100%' }}
      animate={{ y: 0 }}
      exit={{ y: '100%' }}
      transition={{ type: 'spring', stiffness: 320, damping: 34 }}
      // Dragged by its title only, so a finger on the content scrolls it (iOS) instead of moving the page.
      drag="y"
      dragControls={drag}
      dragListener={false}
      dragConstraints={{ top: 0, bottom: 0 }}
      dragElastic={{ top: 0, bottom: 0.6 }}
      onDragEnd={(_, i) => i.offset.y > 100 && onClose()}
      className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-ink px-5 pb-[calc(env(safe-area-inset-bottom)+2rem)] lg:hidden"
    >
      <div className="mx-auto max-w-lg">
        <div onPointerDown={(e) => drag.start(e)} className="sticky top-0 z-10 -mx-5 flex touch-none items-center justify-between bg-ink px-5 pt-[calc(env(safe-area-inset-top)+1rem)] pb-4">
          <h2 className="font-display text-[30px] leading-none font-bold tracking-tight">Menu</h2>
          <button autoFocus onPointerDown={(e) => e.stopPropagation()} onClick={onClose} className="grid size-12 place-items-center rounded-full bg-raise active:bg-line" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {heroes.map(({ item, icon: Icon, note, look }) => (
            <button key={item.to} {...press(item.to)} className={cx('flex h-32 flex-col items-start justify-between rounded-hero p-4.5 text-left transition-transform motion-safe:active:scale-[0.97]', look)}>
              <Icon className="size-7" strokeWidth={1.9} />
              <span className="min-w-0">
                <span className="block text-xl leading-tight font-bold">{item.label}</span>
                <span className="block text-xs leading-snug whitespace-nowrap min-[360px]:text-sm">{note}</span>
              </span>
            </button>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-4 gap-2">
          {quick.map((n) => (
            <button key={n.to} {...press(n.to)} className="group flex flex-col items-center gap-2 text-[15px]">
              <span className={cx('grid size-16 place-items-center rounded-card text-acid-ink transition-colors group-active:bg-line', on(n.to) ? 'bg-acid/15 ring-1 ring-acid/30' : 'bg-raise')}>
                <n.icon className="size-6" strokeWidth={1.8} />
              </span>
              {n.label}
            </button>
          ))}
        </div>

        <div className="mt-6 overflow-hidden rounded-hero bg-panel py-1.5">
          {list.map((n) => (
            <button key={n.to} {...press(n.to)} className={cx(row, 'h-14', on(n.to) ? 'bg-acid/15 text-acid-ink' : 'active:bg-line')}>
              <n.icon className="size-[22px] shrink-0" strokeWidth={1.7} />
              <span className="flex-1 truncate">{n.label}</span>
              <ChevronRight className="size-4 shrink-0 text-dim" />
            </button>
          ))}
        </div>

        <button {...press(market)} className={cx(row, 'mt-5 h-15 rounded-card', on(market) ? 'bg-acid/15 text-acid-ink' : 'bg-raise active:bg-line')}>
          <LineChart className="size-[22px] shrink-0" strokeWidth={1.7} />
          <span className="flex-1 truncate">Explore the market</span>
          <ChevronRight className="size-4 shrink-0" />
        </button>

        <div className="mt-4 flex flex-wrap justify-center gap-x-5 text-[15px] text-dim">
          {rest.map((n) => (
            <button key={n.to} {...press(n.to)} className={cx('h-11 active:text-fg', on(n.to) && 'font-semibold text-acid-ink')}>
              {n.label}
            </button>
          ))}
          <button onClick={lock} className="h-11 active:text-fg">Lock</button>
        </div>
      </div>
    </motion.div>
  )
}
