/** Small pieces every developer console page shares: the API address, money, titles, setting rows and the question before anything that can't be undone. */
import { Busy } from '../../components/Spin'
import { useState, type ReactNode } from 'react'
import { AnimatePresence } from 'motion/react'
import { Modal } from '../../components/Modal'
import { toast } from '../../components/Toast'
import { Button, cx } from '../../components/ui'

export const API_BASE = 'https://api.klyro.usestakesync.xyz/v1/connect'
export const usd = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
export const percent = (bps: number) => `${bps / 100}%`
export const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

export function PageTitle({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        <h1 className="font-display text-4xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere] sm:text-5xl">{title}</h1>
        {children && <div className="mt-2 text-dim">{children}</div>}
      </div>
      {action}
    </header>
  )
}

/** One setting: what it is on the left, the control on the right. Stacks on phones. */
export function Setting({ title, text, children, id }: { title: string; text?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="grid gap-x-12 gap-y-4 border-t border-line py-8 first:border-t-0 first:pt-0 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <div>
        <h2 className="font-display text-lg font-semibold tracking-tight">{title}</h2>
        {text && <p className="mt-1 text-sm leading-relaxed text-dim">{text}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

export function Figure({ label, value, note, className }: { label: string; value: string; note?: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-sm text-dim">{label}</dt>
      <dd className="mt-1 font-display text-3xl font-semibold tracking-tight tabular-nums">{value}</dd>
      {note && <dd className="mt-1 text-sm text-dim">{note}</dd>}
    </div>
  )
}

interface Question {
  title: string
  body: string
  /** The button that goes ahead, named after what it does. */
  yes: string
  run: () => Promise<unknown>
}

/** Asks before something that can't be undone. `ask` opens the question; put `asking` on the page. */
export function useAsk() {
  const [q, setQ] = useState<Question | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    if (!q) return
    setBusy(true)
    try {
      await q.run()
      setQ(null)
    } catch (e) {
      toast.error('That did not work', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const asking = (
    <AnimatePresence>
      {q && (
        <Modal title={q.title} onClose={() => !busy && setQ(null)}>
          <div className="px-6 pb-5">
            <p className="text-dim">{q.body}</p>
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button onClick={() => setQ(null)} disabled={busy}>Keep it</Button>
              <Button variant="danger" onClick={go} disabled={busy}>{busy ? <Busy>Working…</Busy> : q.yes}</Button>
            </div>
          </div>
        </Modal>
      )}
    </AnimatePresence>
  )
  return { ask: setQ, asking }
}

/** The first letter of an app's name, in a tile. */
export function AppTile({ name, className }: { name: string; className?: string }) {
  return <span aria-hidden className={cx('grid shrink-0 place-items-center bg-fg font-display font-semibold text-ink uppercase', className ?? 'size-11 rounded-2xl text-lg')}>{[...name.trim()][0]}</span>
}

export function LoadError({ what, why, onRetry }: { what: string; why: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-hero border border-line p-6 sm:p-8">
      <p className="font-display text-xl font-semibold">We couldn't load {what}</p>
      <p className="mt-1 text-dim">{why}</p>
      <Button className="mt-5" onClick={onRetry}>Try again</Button>
    </div>
  )
}
