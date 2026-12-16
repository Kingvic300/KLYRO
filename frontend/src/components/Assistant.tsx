import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUp, MessageCircleQuestion, X } from 'lucide-react'
import { useFeatures } from '../lib/api'
import { askAssistant, type Turn } from '../lib/assistant'
import { cx } from './ui'
import { Spin } from './Spin'

const STARTERS = ['Which networks do you support?', 'What are the fees?', 'How do I cash out to my bank?', 'How do I recover my account?']

/**
 * Below the desktop breakpoint the sheet follows the visible viewport: the on-screen keyboard
 * covers the bottom of the page (iOS does not resize it), which would hide the question box.
 */
function useSheetFit(open: boolean) {
  const [fit, setFit] = useState<{ height: number; bottom: number }>()
  useEffect(() => {
    const vv = window.visualViewport
    if (!open || !vv || window.matchMedia('(min-width: 1024px)').matches) return
    const measure = () => {
      const bottom = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      const keyboard = window.innerHeight - vv.height > 120
      setFit({ height: Math.round(vv.height * (keyboard ? 1 : 0.85)), bottom })
    }
    measure()
    vv.addEventListener('resize', measure)
    vv.addEventListener('scroll', measure)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      vv.removeEventListener('resize', measure)
      vv.removeEventListener('scroll', measure)
      document.body.style.overflow = prev
      setFit(undefined)
    }
  }, [open])
  return fit
}

/**
 * Klyro's helper: a round button at the bottom right that opens a panel on the side (a sheet on
 * phones). It answers questions about Klyro from the server's assistant memory and live config.
 */
export function Assistant() {
  const [open, setOpen] = useState(false)
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const features = useFeatures()
  const fit = useSheetFit(open)

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' })
  }, [turns, busy, fit?.height])
  useEffect(() => {
    // Not on touch screens: focusing would raise the keyboard over the starter questions.
    if (open && window.matchMedia('(pointer: fine)').matches) input.current?.focus()
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [open])

  const send = async (q: string) => {
    const question = q.trim()
    if (!question || busy) return
    const next: Turn[] = [...turns, { role: 'user', content: question }]
    setTurns(next)
    setText('')
    setError(null)
    setBusy(true)
    try {
      const reply = await askAssistant(next)
      setTurns((t) => [...t, { role: 'assistant', content: reply }])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The assistant could not answer just now.')
    } finally {
      setBusy(false)
    }
  }

  // Hidden until the server says the helper is on, so nobody meets a button that only errors.
  if (!features?.assistant) return null
  return (
    <>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? 'Close help' : 'Ask Klyro'}
        aria-expanded={open}
        className={cx(
          'fixed right-4 bottom-[calc(env(safe-area-inset-bottom)+90px)] z-40 grid size-12 place-items-center rounded-full bg-acid text-on-acid shadow-[0_10px_28px_-10px_rgb(0_0_0/0.45)] transition-transform hover:scale-105 lg:right-6 lg:bottom-6',
          open && 'max-lg:hidden',
        )}
      >
        {open ? <X className="size-5" /> : <MessageCircleQuestion className="size-5" strokeWidth={2} />}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            key="backdrop"
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-50 bg-ink/50 lg:hidden"
          />
        )}
        {open && (
          <motion.section
            key="panel"
            style={fit}
            role="dialog"
            aria-label="Ask Klyro"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-x-0 bottom-0 z-50 mx-auto flex h-[85dvh] max-w-xl flex-col rounded-t-[28px] border border-line bg-panel shadow-[0_-12px_40px_-16px_rgb(0_0_0/0.3)] lg:inset-x-auto lg:mx-0 lg:right-6 lg:bottom-22 lg:h-[min(600px,calc(100dvh-8rem))] lg:w-[380px] lg:rounded-[24px]"
          >
            <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
              <span className="grid size-9 place-items-center rounded-full bg-acid/15 text-acid-ink">
                <MessageCircleQuestion className="size-[18px]" />
              </span>
              <div className="min-w-0 flex-1 leading-tight">
                <p className="font-semibold">Ask Klyro</p>
                <p className="text-xs text-dim">Questions about the app, networks and fees</p>
              </div>
              <button onClick={() => setOpen(false)} className="grid size-11 shrink-0 place-items-center rounded-full bg-raise lg:size-9" aria-label="Close">
                <X className="size-4" />
              </button>
            </header>

            <div ref={list} className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4" aria-live="polite">
              {turns.length === 0 && (
                <div className="space-y-3">
                  <p className="text-sm text-dim">Hi! Ask me what Klyro supports, how something works, or what it costs.</p>
                  <div className="flex flex-wrap gap-1.5">
                    {STARTERS.map((s) => (
                      <button key={s} onClick={() => send(s)} className="rounded-full bg-raise px-3 py-2.5 text-left text-[13px] lg:py-1.5 transition-colors hover:bg-line">
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {turns.map((t, i) => (
                <p
                  key={i}
                  className={cx(
                    'max-w-[88%] rounded-[18px] px-3.5 py-2.5 text-sm break-words whitespace-pre-wrap',
                    t.role === 'user' ? 'ml-auto rounded-br-md bg-acid text-on-acid' : 'rounded-bl-md bg-raise',
                  )}
                >
                  {t.content}
                </p>
              ))}
              {busy && (
                <p className="flex w-fit items-center gap-2 rounded-[18px] rounded-bl-md bg-raise px-3.5 py-2.5 text-sm text-dim">
                  <Spin className="size-4" /> Thinking
                </p>
              )}
              {error && <p className="text-sm text-bad">{error}</p>}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                void send(text)
              }}
              className="shrink-0 border-t border-line px-3 pt-3 pb-[calc(env(safe-area-inset-bottom)+12px)] lg:pb-3"
            >
              <div className="flex items-end gap-2 rounded-[20px] bg-raise p-1.5 pl-3.5">
                <textarea
                  ref={input}
                  value={text}
                  onChange={(e) => setText(e.target.value.slice(0, 1000))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      void send(text)
                    }
                  }}
                  rows={1}
                  placeholder="Ask a question"
                  aria-label="Your question"
                  className="max-h-28 min-h-11 min-w-0 flex-1 resize-none bg-transparent py-2.5 text-base lg:min-h-9 lg:py-2 lg:text-sm outline-none placeholder:text-faint"
                />
                <button type="submit" disabled={busy || !text.trim()} aria-label="Send" className="grid size-11 shrink-0 place-items-center rounded-full bg-acid text-on-acid lg:size-9 disabled:opacity-40">
                  <ArrowUp className="size-4" strokeWidth={2.2} />
                </button>
              </div>
              <p className="mt-2 px-1 text-xs text-faint">Answers are written by AI and can be wrong. Never share your PIN, NIN or codes here.</p>
            </form>
          </motion.section>
        )}
      </AnimatePresence>
    </>
  )
}
