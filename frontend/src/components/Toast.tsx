/** Toast messages: `toast.success`, `toast.error`, `toast.undo` (a change that can be taken back), and ErrorToast for a page's error state. */
import { useEffect, useSyncExternalStore } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'
import { cx, ease } from './ui'
import { haptic } from '../lib/haptic'

type Tone = 'success' | 'error' | 'info'
interface Toast {
  id: number
  tone: Tone
  title: string
  body?: string
  undo?: () => void
}

let items: Toast[] = []
let seq = 0
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

function push(tone: Tone, title: string, body?: string, ms = tone === 'error' ? 7000 : 3800, undo?: () => void) {
  const id = ++seq
  items = [...items.filter((t) => t.title !== title), { id, tone, title, body, undo }].slice(-4)
  emit()
  setTimeout(() => dismiss(id), ms)
  return id
}
export function dismiss(id: number) {
  items = items.filter((t) => t.id !== id)
  emit()
}

export const toast = {
  success: (title: string, body?: string) => push('success', title, body),
  error: (title: string, body?: string) => (haptic('warn'), push('error', title, body)),
  info: (title: string, body?: string) => push('info', title, body),
  /** Something just changed and can be taken back for a few seconds: `onUndo` puts it back. */
  undo: (title: string, onUndo: () => void) => push('success', title, undefined, 6000, onUndo),
}

/**
 * Errors are toasts, never inline text. Shows `message` as an error toast when it appears or
 * changes (null clears nothing). `settle` waits that long first, so a check on a field being
 * typed into speaks once the typing stops, not on every key.
 */
export function useErrorToast(message: string | null | undefined | false, title = 'Check this', settle = 0) {
  useEffect(() => {
    if (!message) return
    const t = setTimeout(() => toast.error(title, message), settle)
    return () => clearTimeout(t)
  }, [message, title, settle])
}

const icons = { success: CheckCircle2, error: AlertTriangle, info: Info }

export function Toaster() {
  const list = useSyncExternalStore(
    (f) => {
      subs.add(f)
      return () => {
        subs.delete(f)
      }
    },
    () => items,
  )
  return (
    <div className="pointer-events-none fixed inset-x-3 top-3 z-[60] flex flex-col items-center gap-2 sm:inset-x-auto sm:top-auto sm:right-5 sm:bottom-5 sm:items-end" aria-live="polite">
      <AnimatePresence initial={false}>
        {list.map((t) => {
          const Icon = icons[t.tone]
          return (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -60, transition: { duration: 0.2 } }}
              // A tap or a swipe up sends it away. It follows the finger upward and springs back if let go early.
              drag="y"
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0.8, bottom: 0.05 }}
              onDragEnd={(_, i) => (i.offset.y < -30 || i.velocity.y < -300) && dismiss(t.id)}
              onTap={() => dismiss(t.id)}
              transition={{ duration: 0.35, ease }}
              role={t.tone === 'error' ? 'alert' : 'status'}
              className="glass glass-thick pointer-events-auto cursor-pointer touch-none select-none flex w-full max-w-sm rounded-[20px] items-start gap-3 p-4 pr-3"
            >
              <span
                className={cx(
                  'grid size-8 shrink-0 place-items-center rounded-full',
                  t.tone === 'success' && 'bg-mint/12 text-mint',
                  t.tone === 'error' && 'bg-bad/12 text-bad',
                  t.tone === 'info' && 'bg-acid/25 text-acid-ink',
                )}
              >
                <Icon className="size-[18px]" strokeWidth={1.8} />
              </span>
              <div className="min-w-0 flex-1 pt-1">
                <p className="text-sm font-semibold">{t.title}</p>
                {t.body && <p className="mt-0.5 text-sm leading-relaxed text-dim">{t.body}</p>}
              </div>
              {t.undo && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    dismiss(t.id)
                    t.undo!()
                  }}
                  onPointerDownCapture={(e) => e.stopPropagation()}
                  className="mt-0.5 shrink-0 rounded-full px-3 py-1.5 text-sm font-semibold text-acid-ink hover:bg-raise"
                >
                  Undo
                </button>
              )}
              <button onClick={() => dismiss(t.id)} className="grid size-7 shrink-0 place-items-center rounded-full text-faint hover:bg-raise hover:text-fg" aria-label="Dismiss">
                <X className="size-4" />
              </button>
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}

/** Drop-in for an inline error: renders nothing, says `message` as a toast instead. */
export function ErrorToast({ message, title, settle }: { message: string | null | undefined | false; title?: string; settle?: number }) {
  useErrorToast(message, title, settle)
  return null
}
